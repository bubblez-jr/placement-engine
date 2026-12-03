import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'

// Tiny in-page router. Only top-level views go in the URL hash (plain names,
// so links survive being shared); detail views keep their ids in memory.

export type Route =
  | { view: 'home' }
  | { view: 'new'; scenarioId?: string; fromSearchId?: string; transferFrom?: number; follows?: number }
  | { view: 'results'; searchId: string }
  | { view: 'property'; searchId: string; propertyId: string }
  | { view: 'compare'; searchId: string; ids: string[] }
  | { view: 'decide'; searchId: string; propertyId?: string }
  | { view: 'decision'; seq: number }
  | { view: 'report'; seq: number }
  | { view: 'audit' }
  | { view: 'rules' }
  | { view: 'properties' }
  | { view: 'tasks' }
  | { view: 'approvals' }
  /** Hosted mode: the council's staff (administrators) */
  | { view: 'staff' }

const TOP: Route['view'][] = ['home', 'new', 'tasks', 'approvals', 'audit', 'rules', 'properties', 'staff']

function fromHash(): Route {
  const h = window.location.hash.replace(/^#/, '')
  return (TOP as string[]).includes(h) ? ({ view: h } as Route) : { view: 'home' }
}

interface NavApi {
  route: Route
  go: (r: Route) => void
}

const Ctx = createContext<NavApi | null>(null)

/** `initial` and `onChange` are for hosted mode (returning to a page after an automatic sign-out); the demo passes neither. */
export function NavProvider({ children, initial, onChange }: { children: ReactNode; initial?: Route; onChange?: (r: Route) => void }) {
  const [route, setRoute] = useState<Route>(() => {
    if (initial) return initial
    try {
      return fromHash()
    } catch {
      return { view: 'home' }
    }
  })
  useEffect(() => {
    const on = () => {
      const r = fromHash()
      setRoute(cur => (TOP.includes(cur.view) || r.view !== 'home' ? r : cur))
    }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  useEffect(() => {
    onChange?.(route)
  }, [route, onChange])
  const go = useCallback((r: Route) => {
    setRoute(r)
    try {
      if (window.location.hash !== `#${r.view}`) history.replaceState(null, '', `#${r.view}`)
    } catch {
      /* sandboxed frames may refuse history changes */
    }
    window.scrollTo({ top: 0 })
  }, [])
  return <Ctx.Provider value={{ route, go }}>{children}</Ctx.Provider>
}

export function useNav(): NavApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('useNav outside NavProvider')
  return v
}
