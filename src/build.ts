/** True in the single-file demo build (`npm run build:demo`): no file downloads, no calls to this site's functions. */
export const IS_DEMO_BUILD = import.meta.env.MODE === 'demo'

declare const __HOSTED__: boolean
/**
 * True only in a hosted build (VITE_BACKEND=hosted with the Supabase settings):
 * real sign-in and the shared database. A build-time constant, so a demo build
 * contains none of the hosted code.
 */
export const IS_HOSTED: boolean = __HOSTED__
