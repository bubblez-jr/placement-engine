import type { Db } from './db'
import type { EmailSender, SendFailure } from './email'

// The daily anchor (phase B) and its copy outside the database (phase D).
//
// The scheduled job copies every council's latest record number and hash into
// chain_anchors, as placement_anchor (which can do nothing else), and gets
// the copies back. It then puts them where a database administrator cannot
// silently rewrite them: in its answer to the scheduler and the function log
// (one line per council: council id, record number, hash), and, where an
// address is set, in an email to the council's own mailbox and to the
// operator's. An anchor is a hash and a record count: nothing about anyone.
//
// `npm run anchor:check` compares those copies with a backup file (or the
// live database exported to one): a record changed after its anchor was sent
// no longer matches it.

export interface Anchor {
  councilId: string
  councilName: string
  seq: number
  rowHash: string
  anchoredAt: string
  /** The council's own address for its copy (set by the database owner), or null */
  anchorEmail: string | null
}

/** One anchor in a piece of text: on a line of its own (an email), quoted (a reply), or inside a JSON log line. */
export const ANCHOR_LINE = /(?:^|[^\w-])anchor (?<council>[0-9a-f-]{36}) (?<seq>\d+) (?<hash>[0-9a-f]{64}) (?<at>[0-9TZ:.+-]+)/

/** One anchor as a line of plain text: what the email carries, and what `anchor:check` reads back. */
export function anchorLine(a: Pick<Anchor, 'councilId' | 'seq' | 'rowHash' | 'anchoredAt'>): string {
  return `anchor ${a.councilId} ${a.seq} ${a.rowHash} ${a.anchoredAt}`
}

/** Every anchor in a piece of text (emails saved to a file, a function log export), in order. */
export function readAnchorLines(text: string): { councilId: string; seq: number; rowHash: string; anchoredAt: string }[] {
  const out: { councilId: string; seq: number; rowHash: string; anchoredAt: string }[] = []
  for (const raw of text.split(/\r?\n/)) {
    const m = ANCHOR_LINE.exec(raw)
    if (m?.groups) out.push({ councilId: m.groups.council, seq: Number(m.groups.seq), rowHash: m.groups.hash, anchoredAt: m.groups.at })
  }
  return out
}

/** Take the anchor: as placement_anchor, which may only run the anchor functions. */
export async function takeAnchors(db: Db): Promise<Anchor[]> {
  const client = await db.connect()
  try {
    await client.query('begin')
    await client.query('set local role placement_anchor')
    const r = await client.query<{
      council_id: string
      council_name: string
      seq: number
      row_hash: string
      anchored_at: Date
      anchor_email: string | null
    }>('select * from placement.anchor_now()')
    await client.query('commit')
    return r.rows.map(x => ({
      councilId: x.council_id,
      councilName: x.council_name,
      seq: x.seq,
      rowHash: x.row_hash,
      anchoredAt: new Date(x.anchored_at).toISOString(),
      anchorEmail: x.anchor_email,
    }))
  } catch (e) {
    await client.query('rollback').catch(() => undefined)
    throw e
  } finally {
    client.release()
  }
}

/** The email for one recipient: the anchors of the councils it covers, and how to use them. No personal data. */
export function anchorEmail(anchors: Anchor[], day: string): { subject: string; text: string; html: string } {
  const lines = anchors.map(anchorLine)
  const names = anchors.map(a => `${a.councilName}: ${a.seq} sealed record${a.seq === 1 ? '' : 's'}, latest fingerprint ${a.rowHash}`)
  const text = [
    `Placement Engine: the daily fingerprint of the sealed records, ${day}.`,
    '',
    ...names,
    '',
    'Keep this email. It is a copy, outside the system, of where the sealed records stood today. If anyone later changed',
    'a record in the database, it would no longer match this copy. To check, save these emails in a file and run',
    '`npm run anchor:check -- <backup file> <saved emails>` against a backup (docs/BACKUPS.md).',
    '',
    'It contains no household details: only record counts and fingerprints (SHA-256).',
    '',
    ...lines,
  ].join('\n')
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const html = `<p>Placement Engine: the daily fingerprint of the sealed records, ${esc(day)}.</p><ul>${names.map(n => `<li>${esc(n)}</li>`).join('')}</ul><p>Keep this email. It is a copy, outside the system, of where the sealed records stood today. If anyone later changed a record in the database, it would no longer match this copy (docs/BACKUPS.md).</p><p>It contains no household details: only record counts and fingerprints (SHA-256).</p><pre>${lines.map(esc).join('\n')}</pre>`
  return { subject: `Placement Engine: daily record fingerprint, ${day}`, text, html }
}

export interface AnchorMailResult {
  sent: number
  failed: number
  /** Failure codes, one per failed email (no addresses) */
  codes: SendFailure[]
}

/**
 * Email each council's anchor to its own address, and every anchor to the
 * operator's addresses. A failure is reported in the job's answer and log; the
 * anchor itself is already taken and stays in the database either way.
 */
export async function mailAnchors(anchors: Anchor[], operatorTo: string[], sender: EmailSender, day: string): Promise<AnchorMailResult> {
  const out: AnchorMailResult = { sent: 0, failed: 0, codes: [] }
  const batches: { to: string; anchors: Anchor[]; key: string }[] = []
  for (const a of anchors) if (a.anchorEmail) batches.push({ to: a.anchorEmail, anchors: [a], key: `anchor-${day}-${a.councilId}` })
  operatorTo.forEach((to, i) => anchors.length && batches.push({ to, anchors, key: `anchor-${day}-operator-${i}` }))
  if (!sender.configured) {
    out.failed = batches.length
    out.codes = batches.map(() => 'not_configured')
    return out
  }
  for (const b of batches) {
    const r = await sender.send({ to: b.to, ...anchorEmail(b.anchors, day), idempotencyKey: b.key })
    if (r.ok) out.sent++
    else {
      out.failed++
      out.codes.push(r.code)
    }
  }
  return out
}

export interface AnchorCheck {
  /** Anchors checked against a council in the backup */
  checked: number
  /** Anchors naming a council the backup does not hold */
  unknownCouncil: number
  problems: string[]
}

/**
 * Compare anchors kept outside the database (from the emails, the scheduler's
 * answers or the log) with a backup file: each must name a record that is in
 * that council's chain with the same hash. A record changed, removed or
 * re-sealed after its anchor left the database fails here, even if whoever
 * changed it also changed the anchors in the database. Run verifyBackup too:
 * this checks the outside copies, that checks the chain itself.
 */
export function checkAnchors(
  b: { councils: { council: { id: string; name: string }; chain: { seq: number; rowHash: string }[] }[] },
  anchors: { councilId: string; seq: number; rowHash: string; anchoredAt: string }[],
): AnchorCheck {
  const out: AnchorCheck = { checked: 0, unknownCouncil: 0, problems: [] }
  const byCouncil = new Map(b.councils.map(c => [c.council.id, c]))
  for (const a of anchors) {
    const c = byCouncil.get(a.councilId)
    if (!c) {
      out.unknownCouncil++
      continue
    }
    out.checked++
    if (a.seq === 0) continue
    const r = c.chain.find(x => x.seq === a.seq)
    if (!r) out.problems.push(`${c.council.name}: record ${a.seq}, anchored ${a.anchoredAt}, is missing from the backup.`)
    else if (r.rowHash !== a.rowHash)
      out.problems.push(`${c.council.name}: record ${a.seq} no longer matches the copy sent on ${a.anchoredAt}: records were changed after it was anchored.`)
  }
  return out
}
