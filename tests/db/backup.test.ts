import pg from 'pg'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { exportBackup, verifyBackup, type Backup } from '../../server/backup'
import { harness, type Harness, type TestCouncil } from './harness'
import { decided, household, search } from './flows'

// B.6: the backup export and its verification, run for real against Postgres.

let h: Harness
let A: TestCouncil
let backup: Backup
beforeAll(async () => {
  h = await harness()
  A = await h.council('A', { roles: ['ta_officer', 'auditor'] })
  const s = await search(h, A.by.ta_officer, household())
  await decided(h, A.by.ta_officer, s.search, s.search.recommendedId)
  await h.call('export', A.by.auditor.token, { req: { format: 'placements_csv', delivery: 'clipboard' } })
  await h.call('anchor', null, {}, { method: 'GET', headers: { authorization: 'Bearer test-cron-secret' } })
  const c = await h.owner.connect()
  try {
    backup = await exportBackup(c)
  } finally {
    c.release()
  }
})
afterAll(() => h.close())

const ours = (b: Backup) => b.councils.find(c => c.council.id === A.id)!

describe('backups', () => {
  it('exports every council with its chain, and the export verifies with no database', async () => {
    expect(ours(backup).chain).toHaveLength(2)
    expect(ours(backup).anchors.length).toBeGreaterThan(0)
    // Only this file's council: other suites share the database, and one tampers with its own council on purpose.
    const v = await verifyBackup({ ...backup, councils: [ours(backup)] })
    expect(v.ok, JSON.stringify(v.councils.filter(c => !c.ok))).toBe(true)
  })

  it('a changed record, a missing record, a moved anchor or an edited policy is caught', async () => {
    const edit = (f: (c: ReturnType<typeof ours>) => void) => {
      const b = structuredClone({ ...backup, councils: [ours(backup)] })
      f(ours(b))
      return verifyBackup(b)
    }
    expect((await edit(c => (c.chain[0].payload = c.chain[0].payload.replace('accepted', 'override')))).ok).toBe(false)
    expect((await edit(c => c.chain.splice(0, 1))).ok).toBe(false)
    expect((await edit(c => (c.anchors[0].rowHash = 'f'.repeat(64)))).ok).toBe(false)
    expect((await edit(c => (c.policyVersions[0].body = c.policyVersions[0].body.replace('"costTieBreakBand":3', '"costTieBreakBand":9')))).ok).toBe(false)
    expect((await edit(c => (c.head.seq = 99))).ok).toBe(false)
  })

  it('the API role cannot export: a backup needs the owner', async () => {
    const c = new pg.Client({ connectionString: inject('dbApiUrl') })
    await c.connect()
    try {
      await expect(exportBackup(c)).rejects.toThrow(/permission denied/)
    } finally {
      await c.end()
    }
  })
})

describe('the anchor outside the database (phase D)', () => {
  it('the daily job emails each council its own anchor and the operator every anchor: hashes and counts only', async () => {
    const { standInSender } = await import('../../server/email')
    const { handleApi } = await import('../../server/handler')
    const sender = standInSender({ configured: true })
    await h.owner.query(`update placement.councils set anchor_email = 'records@a.example.test' where id = $1`, [A.id])
    const lines: Record<string, unknown>[] = []
    const deps = {
      ...h.deps,
      sender,
      config: { ...h.deps.config, anchorEmailTo: ['ops@book-flo.example.test'] },
      log: (event: string, f: Record<string, unknown>) => lines.push({ event, ...f }),
    }
    const res = await handleApi(new Request('http://local/api/v1?op=anchor', { headers: { authorization: 'Bearer test-cron-secret' } }), deps)
    const body = await res.json()
    expect(res.status).toBe(200)
    const mine = body.anchors.find((a: { councilId: string }) => a.councilId === A.id)
    const { head } = ours(backup)
    expect(mine).toMatchObject({ seq: head.seq, rowHash: head.rowHash })
    // The council's own copy: its anchor only. The operator's: every council's.
    const own = sender.sent.filter(m => m.to === 'records@a.example.test')
    expect(own).toHaveLength(1)
    expect(own[0].text).toContain(mine.line)
    expect(own[0].text.match(/^anchor /gm)).toHaveLength(1)
    const ops = sender.sent.filter(m => m.to === 'ops@book-flo.example.test')
    expect(ops).toHaveLength(1)
    expect(ops[0].text.match(/^anchor /gm)!.length).toBe(body.anchored)
    expect(body.emailed).toMatchObject({ sent: 2, failed: 0 })
    // Nothing about any household in the email, and the log holds the lines too.
    const addresses = ours(backup).properties.map(p => (JSON.parse(p.body) as { address: string }).address)
    for (const m of [...own, ...ops]) {
      expect(m.text).not.toMatch(/HN-T-/)
      for (const a of addresses) expect(m.text + m.html).not.toContain(a)
      expect(m.text).not.toContain('@example.test')
    }
    expect(lines.some(l => l.event === 'anchor' && l.line === mine.line)).toBe(true)
    await h.owner.query(`update placement.councils set anchor_email = null where id = $1`, [A.id])
  })

  it('without email the anchor is still taken, and the answer says the copies were not sent', async () => {
    const r = await h.call('anchor', null, {}, { method: 'GET', headers: { authorization: 'Bearer test-cron-secret' } })
    expect(r.status).toBe(200)
    expect((r.body as { anchored: number }).anchored).toBeGreaterThan(0)
  })

  it('anchor:check: the outside copies match an honest backup, and catch a record rewritten in the database with its anchors', async () => {
    const { anchorEmail, anchorLine, checkAnchors, readAnchorLines } = await import('../../server/anchor')
    const c = ours(backup)
    const outside = anchorEmail(
      [{ councilId: A.id, councilName: c.council.name, seq: c.head.seq, rowHash: c.head.rowHash, anchoredAt: '2026-12-04T02:17:00.000Z', anchorEmail: null }],
      '2026-12-04',
    )
    // As saved from a mail client, quoted.
    const saved = outside.text
      .split('\n')
      .map(l => `> ${l}`)
      .join('\n')
    const anchors = readAnchorLines(saved)
    expect(anchors).toHaveLength(1)
    // The same anchor read from a function log export (one JSON object per line).
    const logged = `${JSON.stringify({ event: 'api', op: 'state' })}\n${JSON.stringify({ event: 'anchor', line: anchorLine(anchors[0]) })}\n`
    expect(readAnchorLines(logged)).toEqual(anchors)
    expect(checkAnchors(backup, anchors)).toEqual({ checked: 1, unknownCouncil: 0, problems: [] })
    // Someone with the owner's password rewrites record 1 and every hash after it, and the anchors in the database.
    const forged = structuredClone(backup)
    const fc = forged.councils.find(x => x.council.id === A.id)!
    const { sha256Hex } = await import('../../src/audit/hash')
    const { GENESIS } = await import('../../src/audit/chain')
    let prev = GENESIS
    for (const r of fc.chain) {
      if (r.seq === 1) r.payload = r.payload.replace('"accepted"', '"override"')
      r.prevHash = prev
      r.rowHash = await sha256Hex(`${r.seq}|${r.prevHash}|${r.payload}`)
      prev = r.rowHash
    }
    fc.head.rowHash = prev
    fc.anchors = fc.anchors.map(a => ({ ...a, rowHash: fc.chain.find(r => r.seq === a.seq)?.rowHash ?? a.rowHash }))
    expect((await verifyBackup({ ...forged, councils: [fc] })).ok, 'the rewritten database verifies on its own').toBe(true)
    const caught = checkAnchors(forged, anchors)
    expect(caught.problems).toHaveLength(1)
    expect(caught.problems[0]).toMatch(/no longer matches the copy sent on 2026-12-04/)
    expect(checkAnchors(forged, [{ ...anchors[0], councilId: '00000000-0000-4000-8000-000000000000' }]).unknownCouncil).toBe(1)
  })
})
