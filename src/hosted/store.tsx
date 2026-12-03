import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { verifyChain, type ChainCheck, type ChainRecord } from '../audit/chain'
import type { DecisionSnapshotV2, PlacementEvent } from '../audit/snapshot'
import { placementsFrom, tasksFrom } from '../audit/records'
import { ukDate } from '../engine/dates'
import { occupancyOf } from '../engine/occupancy'
import type { Action } from '../engine/permissions'
import type { StaffUser } from '../engine/types'
import { AppContext, type AppApi, type MyReminders } from '../store/app'
import { cmdImportHousehold, openCases } from '../store/commands'
import type { ImportPreview } from '../engine/referenceImport'
import { activeRulesetOf, type ReviewLog } from '../store/data'
import { SignedOutError, type ApiClient, type StaleFlag } from './api'
import { catchUp, cursorOf, cursorQuery, type CatchUpOptions, type FetchPage, type Held, type SyncPage } from './sync'

// The hosted store: the same AppApi as the demo store (src/store/app.tsx),
// with every change and every read going through the API. The browser keeps
// a copy of its council's state to draw screens from, refreshed on focus,
// every 15 seconds and after every command. Each answer carries only what
// this copy lacks, a page at a time (src/hosted/sync.ts); the copy on screen
// is replaced only once the new one is complete and links to it. Tasks,
// placements and occupancy are worked out from it by the same pure functions
// as the demo.

/** The browser's complete copy of its council's state. */
export type HostedState = Held

export const REFRESH_MS = 15_000

/** How far a load has got, for the loading state. */
export interface LoadProgress {
  records: number
  of: number
  searches: number
  pages: number
  /** Asked by the server to slow down: seconds until the next page */
  waiting?: number
}

/**
 * Pages of the council's state for a cursor. A "too many requests" answer is
 * waited out (Retry-After) and asked again, a few times: a long catch-up is
 * slowed by the request limits, never let round them.
 */
export function statePages(api: ApiClient, onWait?: (seconds: number) => void): FetchPage {
  return async cursor => {
    for (let tries = 0; ; tries++) {
      try {
        return (await api.call<{ ok: true; sync: SyncPage }>('state', { method: 'GET', query: cursorQuery(cursor) })).sync
      } catch (e) {
        const wait = (e as StaleFlag).retryAfter
        if (!wait || tries >= 10) throw e
        onWait?.(wait)
        await new Promise(resolve => setTimeout(resolve, wait * 1000))
      }
    }
  }
}

/** Load the council's whole state from nothing (sign-in), a page at a time. */
export function loadState(api: ApiClient, onProgress?: (p: LoadProgress) => void, onWait?: (seconds: number) => void): Promise<HostedState> {
  return catchUp(null, statePages(api, onWait), { onProgress })
}

type Send = <R>(op: string, input: unknown, permission: Action) => Promise<{ result: R; state: HostedState }>
const SendCtx = createContext<{ send: Send; api: ApiClient } | null>(null)
/** For hosted-only screens (staff): send a command through the same path, so the state on screen follows. */
export function useHosted(): { send: Send; api: ApiClient } {
  const v = useContext(SendCtx)
  if (!v) throw new Error('useHosted outside HostedAppProvider')
  return v
}

interface Reply<R = unknown> {
  ok: true
  result: R
  sync?: SyncPage
}

export function HostedAppProvider({
  api,
  user,
  initial,
  onSignedOut,
  emailReminders,
  children,
}: {
  api: ApiClient
  user: StaffUser
  initial: HostedState
  onSignedOut: (e: SignedOutError) => void
  /** Whether the server can email reminders (a key and a sending address are set) */
  emailReminders: boolean
  children: ReactNode
}) {
  const [state, setState] = useState<HostedState>(initial)
  const [now, setNow] = useState(() => new Date().toISOString())
  const reviews = useRef(new Map<string, ReviewLog>())
  const [, bump] = useState(0)
  const stateRef = useRef(state)
  stateRef.current = state
  const askedAbout = useRef(new Set<string>())

  // One exchange with the server at a time (a refresh, a command and its follow-up pages), so each starts from the copy
  // the last one left; a command never goes out while the copy is being completed.
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const exclusive = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.current.then(fn, fn)
    queue.current = run.catch(() => undefined)
    return run
  }, [])

  const accept = useCallback((next: HostedState | undefined) => {
    if (next && next.complete && next.revision >= stateRef.current.revision) {
      stateRef.current = next
      setState(next)
    }
    setNow(new Date().toISOString())
  }, [])

  /** Complete the copy from a first page, asking for more until there is none. */
  const follow = useCallback((first: SyncPage, opts: CatchUpOptions = {}) => catchUp(stateRef.current, statePages(api), { ...opts, first }), [api])

  const refresh = useCallback(
    () =>
      exclusive(async () => {
        try {
          const held = stateRef.current
          const r = await api.call<{ ok: true; unchanged?: boolean; sync?: SyncPage }>('state', {
            method: 'GET',
            query: { known: String(held.revision), ...cursorQuery(cursorOf(held)) },
          })
          if (r.sync) accept(await follow(r.sync))
          else setNow(new Date().toISOString())
        } catch (e) {
          if (e instanceof SignedOutError) onSignedOut(e)
          // Otherwise keep what is on screen; the next refresh tries again.
        }
      }),
    [api, accept, follow, exclusive, onSignedOut],
  )
  // Stay in step with other officers: on focus, when the tab becomes visible, and every 15 seconds.
  useEffect(() => {
    const id = window.setInterval(refresh, REFRESH_MS)
    const onVisible = () => document.visibilityState === 'visible' && void refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(id)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  /**
   * Send a command built on the state this screen shows, saying what this copy holds; the answer brings what it lacks
   * (its own new records included). A refusal because the facts moved on reloads the state too.
   */
  const send = useCallback(
    <R,>(op: string, input: unknown, permission: Action): Promise<{ result: R; state: HostedState }> =>
      exclusive(async () => {
        const held = stateRef.current
        let r: Reply<R>
        try {
          r = await api.call<Reply<R>>(op, { input, basis: held.revision, permission, have: cursorOf(held) })
        } catch (e) {
          if (e instanceof SignedOutError) onSignedOut(e)
          else if ((e as StaleFlag).stale) void refresh()
          throw e
        }
        if (!r.sync) return { result: r.result, state: held }
        let next: HostedState
        try {
          next = await follow(r.sync)
        } catch (e) {
          if (e instanceof SignedOutError) onSignedOut(e)
          void refresh()
          throw new Error('Your change was saved, but this screen could not load it. Reload the page to see it.')
        }
        accept(next)
        return { result: r.result, state: next }
      }),
    [api, accept, follow, exclusive, onSignedOut, refresh],
  )

  const data = state.data
  const derived = useMemo(() => {
    const placements = placementsFrom(data.chain, now)
    return { placements, occupancy: occupancyOf(placements, now), tasks: tasksFrom(data.chain, data.properties, activeRulesetOf(data), now) }
  }, [data, now])

  const api_: AppApi = useMemo(() => {
    const getReview = (id: string): ReviewLog => {
      let r = reviews.current.get(id)
      if (!r) {
        r = { resultsOpenedAt: new Date().toISOString(), propertiesOpened: [], comparisonOpened: false }
        reviews.current.set(id, r)
      }
      return r
    }
    const sealed = async (op: string, input: unknown, permission: Action): Promise<ChainRecord<PlacementEvent>> => {
      const { result, state: s } = await send<{ seq: number }>(op, input, permission)
      return s.data.chain.find(r => r.seq === result.seq) as ChainRecord<PlacementEvent>
    }
    const notHere = () => {
      throw new Error('Not available in the hosted service.')
    }
    return {
      data,
      ready: true,
      now,
      ...derived,
      activeRuleset: activeRulesetOf(data),
      openCases: openCases(data, now),
      async search(h, links) {
        const { result, state: s } = await send<{ searchId: string }>('search', { household: h, ...links }, 'run_search')
        return s.data.searches.find(x => x.id === result.searchId)!
      },
      getSearch: id => data.searches.find(s => s.id === id),
      review: getReview,
      noteReview(id, patch) {
        const r = getReview(id)
        if (patch.propertyOpened && !r.propertiesOpened.includes(patch.propertyOpened)) r.propertiesOpened.push(patch.propertyOpened)
        if (patch.comparisonOpened) r.comparisonOpened = true
        bump(x => x + 1)
      },
      async decide(searchId, input) {
        const { result, state: s } = await send<{ seq: number }>('decide', { searchId, input, review: getReview(searchId) }, 'record_decision')
        return s.data.chain.find(r => r.seq === result.seq) as ChainRecord<DecisionSnapshotV2>
      },
      updateConsent: (seq, input) => sealed('consent', { seq, input }, 'record_consent'),
      transition: (seq, input) => sealed('transition', { seq, input }, 'act_on_placement'),
      extendStay: (seq, input) => sealed('extend', { seq, input }, 'act_on_placement'),
      decideApproval: (seq, input) => sealed('approval', { seq, input }, 'approve_exception'),
      placeOutOfHours: (seq, input) => sealed('out-of-hours', { seq, input }, 'act_on_placement'),
      releaseNoticeAddress: (seq, input) => sealed('notice-address', { seq, input }, 'act_on_placement'),
      completeTask: (taskId, input) => sealed('task-complete', { taskId, input }, 'complete_task'),
      reassignTask: (taskId, input) => sealed('task-reassign', { taskId, input }, 'reassign_task'),
      cancelTask: (taskId, input) => sealed('task-cancel', { taskId, input }, 'cancel_task'),
      async publishRuleset(draft, equalityNote) {
        const { result, state: s } = await send<{ version: string }>('publish-policy', { draft, equalityNote }, 'publish_policy')
        return s.data.rulesets.find(r => r.version === result.version)!
      },
      async publishSubsidyTable(input) {
        const { result, state: s } = await send<{ version: string }>('publish-subsidy', { input }, 'publish_policy')
        return s.data.rulesets.find(r => r.version === result.version)!
      },
      // Reading a file changes nothing: done here, from the state on screen. The server stamps who imported it when the search runs.
      importHousehold: text => {
        const n = new Date().toISOString()
        return cmdImportHousehold(data, { user, now: n, today: ukDate(n) }, text)
      },
      async exportRecords(req) {
        const { result } = await send<{ content: string | null; fileName: string; seq: number }>('export', { req }, 'export_records')
        return result
      },
      async importProperties(input) {
        const { result } = await send<{ preview: ImportPreview }>('import-properties', input, 'edit_properties')
        const p = result.preview
        return { added: p.added.map(x => x.id), updated: p.changed.map(x => x.id), removed: p.removed.map(x => x.id), warnings: p.warnings }
      },
      async previewPropertyImport(input) {
        return (await send<ImportPreview>('import-preview', input, 'edit_properties')).result
      },
      async previewSupplierImport(input) {
        return (await send<ImportPreview>('supplier-preview', input, 'edit_properties')).result
      },
      async importSuppliers(input) {
        return (await send<{ preview: ImportPreview }>('import-suppliers', input, 'edit_properties')).result.preview
      },
      async confirmAvailability(propertyId) {
        await send('confirm-availability', { propertyId }, 'confirm_availability')
      },
      // Checked twice: the server hashes the stored text of every record; this browser re-hashes what it received.
      async verify(): Promise<ChainCheck> {
        let server: { ok: true; result: ChainCheck }
        try {
          server = await api.call<{ ok: true; result: ChainCheck }>('verify', { method: 'GET', permission: 'view_audit_log' })
        } catch (e) {
          if (e instanceof SignedOutError) onSignedOut(e)
          throw e
        }
        if (!server.result.ok) return server.result
        return verifyChain(stateRef.current.data.chain)
      },
      emailReminders: { configured: emailReminders },
      async myReminders() {
        try {
          const result = (await api.call<{ ok: true; result: MyReminders }>('my-reminders', { method: 'GET' })).result
          // A reminder about a task this screen has not heard of yet (another officer's command made it since the last
          // refresh): fetch the council's state now, so the list shows the task's title, not only its kind. Once per task.
          const known = new Set(derived.tasks.map(t => t.id))
          const unknown = result.reminders.map(r => r.taskId).filter(id => !known.has(id) && !askedAbout.current.has(id))
          if (unknown.length) {
            for (const id of unknown) askedAbout.current.add(id)
            await refresh()
          }
          return result
        } catch (e) {
          if (e instanceof SignedOutError) onSignedOut(e)
          throw e
        }
      },
      tamper: notHere,
      undoTamper: notHere,
      resetDemo: async () => notHere(),
    }
  }, [data, derived, now, send, api, user, onSignedOut, emailReminders, refresh])

  const hosted = useMemo(() => ({ send: send as Send, api }), [send, api])
  return (
    <SendCtx.Provider value={hosted}>
      <AppContext.Provider value={api_}>{children}</AppContext.Provider>
    </SendCtx.Provider>
  )
}
