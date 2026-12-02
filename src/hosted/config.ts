// The browser's hosted configuration, fixed at build time (vite.config.ts
// refuses a hosted build without it). Both values are public by design: the
// project URL and its anon (publishable) key. No secret is ever built in.
export const SUPABASE_URL = String(import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/+$/, '')
export const SUPABASE_ANON_KEY = String(import.meta.env.VITE_SUPABASE_ANON_KEY ?? '')
/** Where the API lives; '' for this site. */
export const API_BASE = String(import.meta.env.VITE_API_BASE ?? '')
