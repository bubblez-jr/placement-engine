import { lazy, Suspense } from 'react'
import { SessionProvider, useSession } from './auth/session'
import { IS_HOSTED } from './build'
import { SignIn } from './ui/screens/SignIn'
import { AppProvider } from './store/app'
import { NavProvider } from './store/nav'
import { Shell } from './Shell'

/**
 * Hosted mode's root (real sign-in, the shared database). Only a hosted build
 * has it: IS_HOSTED is a build-time constant, so in the demo builds this
 * dynamic import is removed and none of src/hosted/ is bundled.
 */
const HostedApp = IS_HOSTED ? lazy(() => import('./hosted/HostedApp')) : null

/** Nothing in the app is usable until someone is signed in. */
function Gate() {
  const { user } = useSession()
  if (!user) return <SignIn />
  return (
    <AppProvider key={user.id}>
      <NavProvider>
        <Shell />
      </NavProvider>
    </AppProvider>
  )
}

export default function App() {
  if (HostedApp)
    return (
      <Suspense fallback={<div className="p-8 text-muted">Loading…</div>}>
        <HostedApp />
      </Suspense>
    )
  return (
    <SessionProvider>
      <Gate />
    </SessionProvider>
  )
}
