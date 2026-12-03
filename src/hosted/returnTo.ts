import type { Route } from '../store/nav'

// After an automatic sign-out (inactivity, or the session ending), the same
// person signing in again in this tab goes back to the page they were on.
// Only the page is kept (view and record ids, no case details), in this tab's
// sessionStorage, and only for the person who was signed out. Unsaved typing
// on a form is deliberately not kept: the screen was left unattended.

export const RETURN_KEY = 'placement-engine/return-to'

export interface StorageLike {
  getItem(k: string): string | null
  setItem(k: string, v: string): void
  removeItem(k: string): void
}

export function rememberPage(storage: StorageLike, userId: string, route: Route): void {
  try {
    storage.setItem(RETURN_KEY, JSON.stringify({ userId, route }))
  } catch {
    /* storage blocked: they start from the overview */
  }
}

export function forgetPage(storage: StorageLike): void {
  try {
    storage.removeItem(RETURN_KEY)
  } catch {
    /* ignore */
  }
}

/** The page to return to, once, for this person only; anyone else starts afresh and the note is dropped. */
export function takePage(storage: StorageLike, userId: string): Route | undefined {
  let saved: { userId?: unknown; route?: unknown } | null = null
  try {
    saved = JSON.parse(storage.getItem(RETURN_KEY) ?? 'null')
  } catch {
    saved = null
  }
  forgetPage(storage)
  if (!saved || saved.userId !== userId || !saved.route || typeof (saved.route as Route).view !== 'string') return undefined
  return saved.route as Route
}
