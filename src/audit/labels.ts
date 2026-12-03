import type { ChainRecord } from './chain'

// What a record, its PDF and its case note say about the data and the sign-in
// behind it. They follow the mode and the record, never a fixed sentence:
// a demo record says it is synthetic demo data from a demo sign-in; a hosted
// record from a council still trying the service with invented data says it is
// synthetic trial data; a hosted record of real data says neither.

export type RecordMode = 'demo' | 'hosted'

/** The notes a command seals. The demo's wording is unchanged since the MVP. */
export const SYNTHETIC_NOTE = { demo: 'SYNTHETIC DEMO DATA. Not a real household.', hosted: 'SYNTHETIC TRIAL DATA. Not a real household.' } as const
export const SYNTHETIC_DECISION_NOTE = {
  demo: 'SYNTHETIC DEMO DATA. Not a real household or property.',
  hosted: 'SYNTHETIC TRIAL DATA. Not a real household or property.',
} as const

/** Whether a record was sealed as synthetic (demo or trial). */
export function isSyntheticRecord(r: ChainRecord): boolean {
  return r.snapshot.notes.some(n => n.startsWith('SYNTHETIC'))
}

/** The one-line data label for a record's audit pack, PDF and case note; null for a record of real data. */
export function dataLabel(r: ChainRecord): string | null {
  if (!isSyntheticRecord(r)) return null
  return r.snapshot.notes.some(n => n.startsWith('SYNTHETIC TRIAL'))
    ? 'SYNTHETIC TRIAL DATA: an invented household and property, entered while the council tries the service. Not a real case.'
    : 'SYNTHETIC DEMO DATA: an invented household and property. Not a real case.'
}

/** How the person named on a record signed in, for the audit pack and the PDF. */
export function signInLabel(mode: RecordMode): string {
  return mode === 'hosted'
    ? 'From the signed-in session (password and two-step verification; council and role from the staff list).'
    : 'From the signed-in session (demo sign-in, no password).'
}

export const DECISION_SUPPORT = 'Decision support only: the officer named below made the decision.'
