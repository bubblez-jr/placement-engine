import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { SessionContext, type SessionApi } from '../auth/session'
import type { AuthProvider } from '../auth/provider'
import type { StaffUser } from '../engine/types'
import { NavProvider, type Route } from '../store/nav'
import { forgetPage, rememberPage, takePage } from './returnTo'
import { Shell } from '../Shell'
import { Icon, Logo } from '../ui/icons'
import { apiClient, SignedOutError } from './api'
import { accessToken, ARRIVED_BY, auth, stageOf, type Stage } from './auth'
import { HostedAppProvider, loadState, type HostedState, type LoadProgress } from './store'
import { StaffAdmin } from './StaffAdmin'

// Hosted mode's root: sign-in with email and password, then a code from an
// authenticator app (set up on first sign-in), then the same app as the demo,
// drawn from the council's shared data. Signs out after a period without
// activity. Loaded only in a hosted build.

const PASSWORD_MIN = 12

function Frame({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-screen px-4 py-8 sm:py-14">
      <main className="mx-auto grid max-w-[520px] gap-6">
        <div className="flex items-center gap-3">
          <Logo size={36} />
          <div>
            <div className="text-lg leading-tight font-semibold tracking-tight">Placement Engine</div>
            <div className="text-sm text-muted">Temporary accommodation placements</div>
          </div>
        </div>
        <div>
          <h1 className="display text-[1.7rem] leading-tight">{title}</h1>
          {intro && <p className="mt-1.5 text-muted">{intro}</p>}
        </div>
        {children}
      </main>
    </div>
  )
}

function Problem({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} role="alert" className="flex gap-2 rounded-md border border-bad bg-bad-soft px-3 py-2 text-sm text-bad">
      <Icon name="alert" size={17} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </p>
  )
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="rounded-md border border-rule bg-[var(--hover)] px-3 py-2 text-sm">
      {children}
    </p>
  )
}

function CodeField({ value, onChange, invalid }: { value: string; onChange: (v: string) => void; invalid: boolean }) {
  return (
    <div className="field">
      <label htmlFor="mfa-code" className="text-[0.8rem] font-semibold text-muted">
        6-digit code from your authenticator app
      </label>
      <input
        id="mfa-code"
        className="input max-w-[12rem] text-lg tracking-[0.3em]"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        value={value}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? 'mfa-error' : undefined}
        // No maxLength: a pasted "123 456" keeps all six digits (the space is dropped here, not the last digit).
        onChange={e => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
      />
    </div>
  )
}

function SignInForm({ notice, onDone }: { notice?: string; onDone: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [reset, setReset] = useState<'off' | 'asking' | 'sent'>('off')
  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!email.trim() || !password) return setError('Enter your email address and password.')
    setBusy(true)
    const r = await auth.signInWithPassword({ email: email.trim(), password })
    setBusy(false)
    if (r.error) return setError('That email address and password do not match an account here. Check them and try again.')
    onDone()
  }
  async function sendReset(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Enter your email address, then ask for the link.')
    setBusy(true)
    await auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin })
    setBusy(false)
    setReset('sent')
  }
  return (
    <Frame title="Sign in" intro="Use the email address your council’s administrator invited. You will also need the authenticator app on your phone.">
      {notice && <Notice>{notice}</Notice>}
      <form className="panel grid gap-4 p-4 sm:p-5" onSubmit={reset === 'off' ? submit : sendReset} noValidate>
        <div className="field">
          <label htmlFor="signin-email" className="text-[0.8rem] font-semibold text-muted">
            Email address
          </label>
          <input id="signin-email" className="input" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} />
        </div>
        {reset === 'off' && (
          <div className="field">
            <label htmlFor="signin-password" className="text-[0.8rem] font-semibold text-muted">
              Password
            </label>
            <input
              id="signin-password"
              className="input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={e => setPassword(e.target.value)}
            />
          </div>
        )}
        {error && <Problem id="signin-error">{error}</Problem>}
        {reset === 'sent' && <Notice>If that address has an account here, an email with a link to set a new password is on its way.</Notice>}
        <div className="flex flex-wrap items-center gap-3">
          <button id="signin-submit" type="submit" className="btn btn-primary" disabled={busy}>
            {reset === 'off' ? (busy ? 'Signing in…' : 'Sign in') : busy ? 'Sending…' : 'Email me a link'}
          </button>
          <button type="button" className="link text-sm" onClick={() => setReset(reset === 'off' ? 'asking' : 'off')}>
            {reset === 'off' ? 'Forgotten your password?' : 'Back to sign in'}
          </button>
        </div>
      </form>
      <p className="text-xs text-faint">Signing in records your name and role on everything you do. Access is set by your council’s administrator.</p>
    </Frame>
  )
}

function SetPasswordForm({ reason, onDone }: { reason: 'invite' | 'recovery'; onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (password.length < PASSWORD_MIN) return setError(`Choose a password of at least ${PASSWORD_MIN} characters.`)
    if (password !== again) return setError('The two passwords are different. Type the same password twice.')
    setBusy(true)
    const r = await auth.updateUser({ password })
    setBusy(false)
    if (r.error) return setError('The password could not be saved. The link may have expired: ask your administrator for a new invitation.')
    try {
      history.replaceState(null, '', window.location.pathname)
    } catch {
      /* ignore */
    }
    onDone()
  }
  return (
    <Frame
      title={reason === 'invite' ? 'Choose your password' : 'Choose a new password'}
      intro={reason === 'invite' ? 'You have been invited to Placement Engine. Choose a password, then set up the authenticator app.' : undefined}
    >
      <form className="panel grid gap-4 p-4 sm:p-5" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="new-password" className="text-[0.8rem] font-semibold text-muted">
            New password
          </label>
          <input
            id="new-password"
            className="input"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            aria-describedby="new-password-hint"
          />
          <span id="new-password-hint" className="text-xs text-faint">
            At least {PASSWORD_MIN} characters. A few unrelated words is easier to remember than symbols.
          </span>
        </div>
        <div className="field">
          <label htmlFor="new-password-again" className="text-[0.8rem] font-semibold text-muted">
            The same password again
          </label>
          <input id="new-password-again" className="input" type="password" autoComplete="new-password" value={again} onChange={e => setAgain(e.target.value)} />
        </div>
        {error && <Problem id="password-error">{error}</Problem>}
        <div>
          <button id="password-submit" type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save password'}
          </button>
        </div>
      </form>
    </Frame>
  )
}

/** The QR code as an image address. Supabase returns SVG markup (the client library prefixes it as a data URL); escape it so characters like # survive. */
function qrSrc(qr: string): string {
  const prefix = 'data:image/svg+xml;utf-8,'
  const svg = qr.startsWith(prefix) ? qr.slice(prefix.length) : qr
  return svg.trim().startsWith('<') ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : qr
}

function EnrolForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [factor, setFactor] = useState<{ id: string; qr: string; secret: string } | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    ;(async () => {
      const r = await auth.mfa.enroll({ factorType: 'totp', friendlyName: `Placement Engine ${new Date().toISOString().slice(0, 16)}` })
      if (r.error || !r.data || r.data.type !== 'totp') return setError('The authenticator set-up could not start. Sign out and sign in again.')
      setFactor({ id: r.data.id, qr: qrSrc(r.data.totp.qr_code), secret: r.data.totp.secret })
    })()
  }, [])
  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!factor) return
    if (code.length !== 6) return setError('Enter the 6-digit code your authenticator app shows now.')
    setBusy(true)
    const r = await auth.mfa.challengeAndVerify({ factorId: factor.id, code })
    setBusy(false)
    if (r.error) return setError('That code did not match. Codes change every 30 seconds: enter the one showing now.')
    onDone()
  }
  return (
    <Frame
      title="Set up two-step verification"
      intro="Every sign-in needs a code from an authenticator app as well as your password. This is a one-off set-up."
    >
      <form className="panel grid gap-4 p-4 sm:p-5" onSubmit={submit} noValidate>
        <ol className="grid list-decimal gap-2 pl-5 text-sm">
          <li>Open an authenticator app on your phone (for example Microsoft Authenticator or Google Authenticator).</li>
          <li>Add an account and scan this code, or type in the key below it.</li>
          <li>Enter the 6-digit code the app shows.</li>
        </ol>
        {factor ? (
          <div className="grid justify-items-start gap-2">
            <img
              src={factor.qr}
              alt="QR code to add Placement Engine to your authenticator app"
              width={180}
              height={180}
              className="rounded-md p-2"
              style={{ background: 'var(--qr-bg)' }}
            />
            <div className="text-sm">
              Key: <span className="hash break-all select-all">{factor.secret}</span>
            </div>
          </div>
        ) : (
          !error && <p className="text-sm text-muted">Preparing your code…</p>
        )}
        <CodeField value={code} onChange={setCode} invalid={!!error} />
        {error && <Problem id="mfa-error">{error}</Problem>}
        <div className="flex flex-wrap gap-3">
          <button id="mfa-submit" type="submit" className="btn btn-primary" disabled={busy || !factor}>
            {busy ? 'Checking…' : 'Confirm and continue'}
          </button>
          <button type="button" className="btn" onClick={onCancel}>
            Sign out
          </button>
        </div>
      </form>
    </Frame>
  )
}

function ChallengeForm({ factorId, onDone, onCancel }: { factorId: string; onDone: () => void; onCancel: () => void }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (code.length !== 6) return setError('Enter the 6-digit code your authenticator app shows now.')
    setBusy(true)
    const r = await auth.mfa.challengeAndVerify({ factorId, code })
    setBusy(false)
    if (r.error) return setError('That code did not match. Codes change every 30 seconds: enter the one showing now.')
    onDone()
  }
  return (
    <Frame title="Enter your code" intro="Open your authenticator app and enter the code it shows for Placement Engine.">
      <form className="panel grid gap-4 p-4 sm:p-5" onSubmit={submit} noValidate>
        <CodeField value={code} onChange={setCode} invalid={!!error} />
        {error && <Problem id="mfa-error">{error}</Problem>}
        <div className="flex flex-wrap gap-3">
          <button id="mfa-submit" type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Checking…' : 'Continue'}
          </button>
          <button type="button" className="btn" onClick={onCancel}>
            Sign out
          </button>
        </div>
      </form>
    </Frame>
  )
}

interface Signed {
  user: StaffUser
  email: string
  council: HostedState['council']
  idleMinutes: number
  emailReminders: boolean
  state: HostedState
}

/** Signed in with both steps: load who this is and the council's state from the API, then show the app. */
function SignedIn({ onSignOut: endSession }: { onSignOut: (notice?: string) => void }) {
  const api = useMemo(() => apiClient(accessToken), [])
  const [me, setMe] = useState<Signed | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<LoadProgress | null>(null)
  const [startAt, setStartAt] = useState<Route | undefined>()
  const page = useRef<Route | null>(null)
  const userId = useRef<string | null>(null)
  const onRoute = useCallback((r: Route) => (page.current = r), [])
  // Signed out by the system (inactivity, the session ending): remember the page, so signing in again returns to it.
  const onSignOut = useCallback(
    (notice?: string) => {
      if (notice && userId.current && page.current) rememberPage(window.sessionStorage, userId.current, page.current)
      else forgetPage(window.sessionStorage)
      endSession(notice)
    },
    [endSession],
  )
  const signedOut = useCallback((e: SignedOutError) => onSignOut(e.message), [onSignOut])
  const load = useCallback(async () => {
    setError(null)
    setProgress(null)
    try {
      const s = await api.call<{
        user: StaffUser
        email: string
        council: HostedState['council']
        idleMinutes: number
        emailReminders?: { configured: boolean }
      }>('session', { method: 'GET' })
      // A council with a long history arrives in several parts; nothing is shown, and nothing can be done, until all of it is here.
      const state = await loadState(api, setProgress, waiting => setProgress(p => ({ records: 0, of: 0, searches: 0, pages: 0, ...p, waiting })))
      userId.current = s.user.id
      setStartAt(takePage(window.sessionStorage, s.user.id))
      setMe({ user: s.user, email: s.email, council: s.council, idleMinutes: s.idleMinutes, emailReminders: !!s.emailReminders?.configured, state })
    } catch (e) {
      if (e instanceof SignedOutError) signedOut(e)
      else setError((e as Error).message)
    }
  }, [api, signedOut])
  useEffect(() => {
    void load()
  }, [load])

  // Sign out after a period without activity, with a warning two minutes before (WCAG 2.2.1: the officer can stay signed in).
  const last = useRef(Date.now())
  const [signOutAt, setSignOutAt] = useState<number | null>(null)
  useEffect(() => {
    if (!me) return
    const limit = me.idleMinutes * 60_000
    const touch = () => {
      last.current = Date.now()
      setSignOutAt(null)
    }
    const events = ['pointerdown', 'keydown', 'scroll', 'touchstart'] as const
    for (const ev of events) window.addEventListener(ev, touch, { passive: true })
    const id = window.setInterval(() => {
      const idle = Date.now() - last.current
      if (idle > limit)
        onSignOut(
          `You were signed out after ${me.idleMinutes} minutes without activity. Sign in again to go back to the page you were on. Everything you had saved is kept; anything typed but not saved is not.`,
        )
      else if (idle > limit - IDLE_WARNING_MS) setSignOutAt(last.current + limit)
    }, 5_000)
    return () => {
      for (const ev of events) window.removeEventListener(ev, touch)
      window.clearInterval(id)
    }
  }, [me, onSignOut])

  const session: SessionApi | null = useMemo(() => {
    if (!me) return null
    const provider: AuthProvider = {
      kind: 'hosted',
      council: { name: me.council.name, synthetic: me.council.synthetic },
      disclaimer: 'Signed in with your password and an authenticator code.',
      directory: () => me.state.data.staff ?? [],
      currentUser: () => me.user,
      signIn: () => {
        throw new Error('Sign in from the sign-in screen.')
      },
      signOut: () => onSignOut(),
    }
    return { user: me.user, auth: provider, signIn: () => undefined, signOut: () => onSignOut() }
  }, [me, onSignOut])

  if (error)
    return (
      <Frame title="Could not load your council’s data">
        <Problem id="load-error">{error}</Problem>
        <div className="flex gap-3">
          <button className="btn btn-primary" onClick={() => void load()}>
            Try again
          </button>
          <button className="btn" onClick={() => onSignOut()}>
            Sign out
          </button>
        </div>
      </Frame>
    )
  if (!me || !session) return <Loading progress={progress} />
  return (
    <SessionContext.Provider value={session}>
      {signOutAt !== null && <IdleWarning at={signOutAt} onStay={() => ((last.current = Date.now()), setSignOutAt(null))} />}
      <HostedAppProvider api={api} user={me.user} initial={me.state} onSignedOut={signedOut} emailReminders={me.emailReminders}>
        <NavProvider initial={startAt} onChange={onRoute}>
          <Shell extras={{ staffScreen: () => <StaffAdmin /> }} />
        </NavProvider>
      </HostedAppProvider>
    </SessionContext.Provider>
  )
}

/** While the council's records arrive: how many so far, honestly; nothing can be done until all of them are here. */
function Loading({ progress }: { progress: LoadProgress | null }) {
  const of = progress?.of ?? 0
  const records = Math.min(progress?.records ?? 0, of)
  const share = of > 0 ? Math.round((records / of) * 100) : 0
  const label =
    progress?.waiting !== undefined
      ? `The service asked for a short pause. Carrying on in ${progress.waiting} seconds.`
      : !progress
        ? 'Connecting…'
        : records < of
          ? `${records.toLocaleString('en-GB')} of ${of.toLocaleString('en-GB')} sealed records loaded`
          : of === 0
            ? 'Loading recent searches…'
            : `All ${of.toLocaleString('en-GB')} sealed records loaded. Loading recent searches…`
  return (
    <Frame
      title="Loading your council’s records"
      intro="Your council’s sealed records arrive in parts. You can start work once all of them are here, so that every screen shows the full picture."
    >
      <div id="loading-state" className="panel grid gap-3 p-4 sm:p-5">
        <div
          role="progressbar"
          aria-labelledby="loading-label"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={share}
          className="h-2.5 overflow-hidden rounded-full border border-rule bg-sunken"
        >
          <div className="h-full bg-accent transition-[width]" style={{ width: `${share}%` }} />
        </div>
        <p id="loading-label" role="status" aria-live="polite" className="text-sm">
          {label}
        </p>
      </div>
    </Frame>
  )
}

const IDLE_WARNING_MS = 2 * 60_000

/** Shown two minutes before the automatic sign-out. Any key, click or scroll also counts as activity and closes it. */
function IdleWarning({ at, onStay }: { at: number; onStay: () => void }) {
  const time = new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return (
    <div
      role="alert"
      id="idle-warning"
      className="callout border-warn bg-warn-soft fixed inset-x-4 top-4 z-50 mx-auto flex max-w-xl flex-wrap items-center gap-3"
    >
      <p className="flex-1 text-sm">You will be signed out at {time} because nothing has happened for a while. Anything typed but not saved would be lost.</p>
      <button className="btn btn-primary" id="idle-stay" onClick={onStay}>
        Stay signed in
      </button>
    </div>
  )
}

export default function HostedApp() {
  const [stage, setStage] = useState<Stage | { kind: 'loading' }>({ kind: 'loading' })
  const [arrived, setArrived] = useState(ARRIVED_BY)
  const [notice, setNotice] = useState<string | undefined>()
  const refresh = useCallback(async (by = arrived) => setStage(await stageOf(by)), [arrived])
  useEffect(() => {
    const sub = auth.onAuthStateChange(event => {
      if (event === 'PASSWORD_RECOVERY') setArrived('recovery')
    })
    void refresh()
    return () => sub.data.subscription.unsubscribe()
  }, [refresh])
  const signOut = useCallback(async (message?: string) => {
    await auth.signOut({ scope: 'local' }).catch(() => undefined)
    setNotice(message)
    setStage({ kind: 'signed_out' })
  }, [])
  const cancel = () => void signOut()
  switch (stage.kind) {
    case 'loading':
      return <div className="p-8 text-muted">Loading…</div>
    case 'signed_out':
      return (
        <SignInForm
          notice={notice ?? stage.notice}
          onDone={() => {
            setNotice(undefined)
            void refresh()
          }}
        />
      )
    case 'set_password':
      return (
        <SetPasswordForm
          reason={stage.reason}
          onDone={() => {
            setArrived(null)
            void refresh(null)
          }}
        />
      )
    case 'enrol':
      return <EnrolForm onDone={() => void refresh()} onCancel={cancel} />
    case 'challenge':
      return <ChallengeForm factorId={stage.factorId} onDone={() => void refresh()} onCancel={cancel} />
    case 'ready':
      return <SignedIn key={stage.session.user.id} onSignOut={msg => void signOut(msg)} />
  }
}
