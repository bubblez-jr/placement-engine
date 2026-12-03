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
