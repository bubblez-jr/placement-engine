import { useEffect, useRef, type ReactNode } from 'react'
import { useSession, useUser } from './auth/session'
import { check, ROLE_LABEL } from './engine/permissions'
import { countsText, isMine, taskCounts } from './engine/tasks'
import { approvalPending } from './engine/placement'
import { useApp } from './store/app'
import { useNav, type Route } from './store/nav'
import { Icon, Logo } from './ui/icons'
import { useScrollRegions } from './ui/scrollRegions'
import { Home } from './ui/screens/Home'
import { NewPlacement } from './ui/screens/NewPlacement'
import { Results } from './ui/screens/Results'
import { PropertyDetail } from './ui/screens/PropertyDetail'
import { Compare } from './ui/screens/Compare'
import { Decide } from './ui/screens/Decide'
import { DecisionRecord } from './ui/screens/DecisionRecord'
import { AuditReport } from './ui/screens/AuditReport'
import { AuditLog } from './ui/screens/AuditLog'
import { Rules } from './ui/screens/Rules'
import { Properties } from './ui/screens/Properties'
import { Tasks } from './ui/screens/Tasks'
import { Approvals, useApprovalQueue } from './ui/screens/Approvals'

const NAV: { view: Route['view']; label: string; icon: Parameters<typeof Icon>[0]['name']; match: Route['view'][] }[] = [
  { view: 'home', label: 'Overview', icon: 'home', match: ['home', 'decision', 'report'] },
  { view: 'new', label: 'New placement', icon: 'plus', match: ['new', 'results', 'property', 'compare', 'decide'] },
  { view: 'tasks', label: 'Tasks', icon: 'tasks', match: ['tasks'] },
  { view: 'approvals', label: 'Approvals', icon: 'stamp', match: ['approvals'] },
  { view: 'properties', label: 'Properties', icon: 'building', match: ['properties'] },
  { view: 'rules', label: 'Placement policy', icon: 'sliders', match: ['rules'] },
  { view: 'audit', label: 'Audit log', icon: 'shield', match: ['audit'] },
  // Hosted mode, administrators only
  { view: 'staff', label: 'Staff', icon: 'users', match: ['staff'] },
]

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0]?.toUpperCase())
    .join('')
}

function UserBadge({ compact = false }: { compact?: boolean }) {
  const user = useUser()
  const { signOut, auth } = useSession()
  const demo = auth.kind === 'demo'
  const avatar = (
    <span
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[0.75rem] font-semibold"
      style={{ background: 'var(--rail-active)', color: 'var(--rail-accent)' }}
      aria-hidden="true"
    >
      {initials(user.name)}
    </span>
  )
  const who = (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[0.82rem] font-medium" style={{ color: 'var(--rail-ink)' }}>
        {user.name}
      </span>
      <span className={`block text-xs ${compact ? 'truncate' : ''}`} style={{ color: 'var(--rail-muted)' }}>
        {ROLE_LABEL[user.role]}
      </span>
    </span>
  )
  // Both end this demo session; "Switch user" is how a demo shows the officer and manager views.
  const buttons = demo ? (
    <>
      <button
        id={compact ? 'switch-user-phone' : 'switch-user'}
        className="rail-link shrink-0 rounded-md px-2 py-1 text-xs font-semibold"
        onClick={signOut}
        title="Choose another demo user"
      >
        Switch user
      </button>
      {!compact && (
        <button id="sign-out" className="rail-link shrink-0 rounded-md px-2 py-1 text-xs font-semibold" onClick={signOut}>
          Sign out
        </button>
      )}
    </>
  ) : (
    <button id={compact ? 'sign-out-phone' : 'sign-out'} className="rail-link shrink-0 rounded-md px-2 py-1 text-xs font-semibold" onClick={signOut}>
      Sign out
    </button>
  )
  if (compact)
    return (
      <div className="flex items-center gap-2.5 py-2" aria-label="Signed in">
        {avatar}
        {who}
        {buttons}
      </div>
    )
  return (
    <div className="grid gap-1.5 px-1" aria-label="Signed in">
      <div className="flex items-start gap-2.5">
        {avatar}
        {who}
      </div>
      <div className="flex gap-1 pl-[2.6rem]">{buttons}</div>
    </div>
  )
}

/** A count beside a menu item. Red when something is overdue; the number is also in the accessible name. */
function Count({ n, alert }: { n: number; alert?: boolean }) {
  if (n === 0) return null
  return (
    <span
      className="num ml-auto min-w-[1.4rem] rounded-full px-1.5 text-center text-[0.72rem] leading-[1.35rem] font-semibold"
      style={alert ? { background: 'var(--bad)', color: 'var(--surface)' } : { background: 'var(--rail-active)', color: 'var(--rail-ink)' }}
      aria-hidden="true"
    >
      {n}
    </span>
  )
}

/** What a hosted build adds to the shell: the staff screen for administrators. Absent in the demo. */
export interface ShellExtras {
  staffScreen?: () => ReactNode
}

export function Shell({ extras = {} }: { extras?: ShellExtras }) {
  const { route, go } = useNav()
  useScrollRegions()
  // A new screen: unless the screen itself put focus somewhere in it (an error summary, say), focus moves to its heading,
  // so a keyboard or screen-reader user starts at the top of what changed instead of at the top of the page.
  const mainRef = useRef<HTMLElement>(null)
  const routeKey = JSON.stringify(route)
  const firstScreen = useRef(true)
  useEffect(() => {
    // Each screen names the browser tab (WCAG 2.4.2), from its heading.
    const heading = mainRef.current?.querySelector('h1')?.textContent?.trim()
    document.title = heading ? `${heading} · Placement Engine` : 'Placement Engine'
    if (firstScreen.current) {
      firstScreen.current = false
      return
    }
    const main = mainRef.current
    const active = document.activeElement
    if (!main || (active && active !== document.body && main.contains(active))) return
    const h1 = main.querySelector<HTMLElement>('h1')
    if (!h1) return
    h1.tabIndex = -1
    h1.focus({ preventScroll: true })
  }, [routeKey])
  const { activeRuleset, tasks } = useApp()
  const user = useUser()
  const { auth } = useSession()
  const demo = auth.kind === 'demo'
  const synthetic = demo || (auth.council?.synthetic ?? true)
  const canManageStaff = !!extras.staffScreen && check(user, 'manage_staff').ok
  const approvals = useApprovalQueue().filter(x => approvalPending(x.a, x.p))
  const mine = taskCounts(tasks.filter(t => isMine(t, user)))
  const canApprove = check(user, 'approve_exception').ok
  const counts: Partial<Record<Route['view'], { n: number; alert: boolean; label: string }>> = {
    tasks: { n: mine.open, alert: mine.overdue > 0, label: countsText(mine) },
    approvals: { n: approvals.length, alert: approvals.some(x => x.a.status === 'out_of_hours'), label: `${approvals.length} waiting` },
  }
  const nav = (
    <ul className="flex gap-1 overflow-x-auto lg:flex-col lg:overflow-visible">
      {NAV.filter(n => (n.view !== 'approvals' || canApprove) && (n.view !== 'staff' || canManageStaff)).map(n => {
        const active = n.match.includes(route.view)
        const c = counts[n.view]
        return (
          <li key={n.view} className="shrink-0">
            <button
              id={`nav-${n.view}`}
              onClick={() => go({ view: n.view } as Route)}
              aria-current={active ? 'page' : undefined}
              aria-label={c && c.n > 0 ? `${n.label}, ${c.label}` : undefined}
              className="rail-link flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[0.9rem] font-medium transition-colors"
            >
              <Icon name={n.icon} size={17} />
              {n.label}
              {c && <Count n={c.n} alert={c.alert} />}
            </button>
          </li>
        )
      })}
    </ul>
  )
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[248px_minmax(0,1fr)]">
      {/* The first Tab stop: past the menu to the screen itself (2.4.1). A button, because the address bar's # is the menu's. */}
      <button
        type="button"
        id="skip-to-main"
        className="btn btn-primary sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50"
        onClick={() => {
          const h1 = mainRef.current?.querySelector<HTMLElement>('h1')
          const target = h1 ?? mainRef.current
          if (!target) return
          target.tabIndex = -1
          target.focus()
        }}
      >
        Skip to the page
      </button>
      <div style={{ background: 'var(--rail)' }}>
        <aside
          className="rail-area lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col"
          style={{
            color: 'var(--rail-ink)',
            paddingLeft: 'max(16px, env(safe-area-inset-left, 0px))',
            paddingRight: '16px',
          }}
        >
          <div className="flex items-center justify-between gap-3 py-4 lg:py-5">
            <button className="flex min-w-0 items-center gap-3 text-left" onClick={() => go({ view: 'home' })}>
              <Logo />
              <span className="min-w-0">
                <span className="block text-[0.98rem] leading-tight font-semibold tracking-tight">Placement Engine</span>
                <span className="block truncate text-xs" style={{ color: 'var(--rail-muted)' }}>
                  {activeRuleset.councilName}
                </span>
              </span>
            </button>
            {synthetic && <span className="chip chip-warn lg:hidden">{demo ? 'Demo data' : 'Synthetic data'}</span>}
          </div>
          <nav aria-label="Main" className="pb-1 lg:flex-1 lg:pb-0">
            {nav}
          </nav>
          <div className="border-t lg:hidden" style={{ borderColor: 'var(--rail-active)' }}>
            <UserBadge compact />
          </div>
          <div className="hidden gap-3 border-t py-4 text-xs lg:grid lg:grid-cols-1" style={{ borderColor: 'var(--rail-active)', color: 'var(--rail-muted)' }}>
            {demo ? (
              <div className="rounded-lg px-3 py-2" style={{ background: 'var(--rail-hover)' }}>
                <div className="font-semibold" style={{ color: 'var(--rail-warn)' }}>
                  Synthetic demo data
                </div>
                <div>Invented households, properties and staff. Demo sign-in, no password.</div>
              </div>
            ) : (
              <div className="rounded-lg px-3 py-2" style={{ background: 'var(--rail-hover)' }}>
                <div className="font-semibold" style={{ color: synthetic ? 'var(--rail-warn)' : 'var(--rail-ink)' }}>
                  {synthetic ? 'Pilot: synthetic data only' : 'Pilot'}
                </div>
                <div>{synthetic ? 'Shared with your council’s staff. No real household details yet.' : 'Shared with your council’s staff.'}</div>
              </div>
            )}
            <div className="px-1">
              Policy v{activeRuleset.version} · <span className="hash">{activeRuleset.hash.slice(0, 10)}</span>
            </div>
            <UserBadge />
          </div>
        </aside>
      </div>
      <div className="min-w-0" style={{ paddingLeft: 'max(16px, env(safe-area-inset-left, 0px))', paddingRight: 'max(16px, env(safe-area-inset-right, 0px))' }}>
        <main ref={mainRef} className="mx-auto max-w-[1200px] py-6 lg:px-4 lg:py-8">
          <Screen route={route} extras={extras} />
        </main>
        <footer className="mx-auto flex max-w-[1200px] flex-wrap justify-between gap-2 border-t border-rule py-4 text-xs text-faint lg:px-4">
          <span>Decision support only: the officer makes every placement decision.</span>
          <span>
            {demo ? 'Demo with invented data · legal references to be confirmed before any pilot' : 'Pilot · legal references to be confirmed by a solicitor'}
          </span>
        </footer>
      </div>
    </div>
  )
}

function Screen({ route, extras }: { route: Route; extras: ShellExtras }) {
  switch (route.view) {
    case 'staff':
      return extras.staffScreen?.() ?? <Home />
    case 'home':
      return <Home />
    case 'new':
      return <NewPlacement scenarioId={route.scenarioId} fromSearchId={route.fromSearchId} transferFrom={route.transferFrom} follows={route.follows} />
    case 'results':
      return <Results searchId={route.searchId} />
    case 'property':
      return <PropertyDetail searchId={route.searchId} propertyId={route.propertyId} />
    case 'compare':
      return <Compare searchId={route.searchId} ids={route.ids} />
    case 'decide':
      return <Decide searchId={route.searchId} propertyId={route.propertyId} />
    case 'decision':
      return <DecisionRecord seq={route.seq} />
    case 'report':
      return <AuditReport seq={route.seq} />
    case 'audit':
      return <AuditLog />
    case 'rules':
      return <Rules />
    case 'properties':
      return <Properties />
    case 'tasks':
      return <Tasks />
    case 'approvals':
      return <Approvals />
  }
}
