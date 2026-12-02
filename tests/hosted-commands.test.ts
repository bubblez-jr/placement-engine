import { describe, expect, it } from 'vitest'
import { verifyChain } from '../src/audit/chain'
import { describeEvent, recordKind } from '../src/audit/records'
import { SCENARIOS } from '../src/data/households'
import { STAFF } from '../src/data/staff'
import { PermissionError } from '../src/engine/permissions'
import type { StaffUser } from '../src/engine/types'
import { cmdDecide, cmdRecordStaffChange, cmdSearch, placementOwners, taskOwnerChoices, type CommandCtx } from '../src/store/commands'
import { seed, staffOf } from '../src/store/data'
import { estimateProvider } from '../src/travel/estimate'
import { NOW, TODAY } from './fixtures'

// The small changes the shared commands needed for hosted mode: the staff
// directory comes from the data (the council's members), a council with real
// data does not label records synthetic, and staff changes are sealed.

const as = (id: string, extra: Partial<CommandCtx> = {}): CommandCtx => ({ user: STAFF.find(s => s.id === id)!, now: NOW, today: TODAY, ...extra })

describe('staff directory', () => {
  it('is the synthetic directory in the demo, and the council members when the data carries them', async () => {
    const d = await seed(NOW, TODAY)
    expect(staffOf(d)).toBe(STAFF)
    const members: StaffUser[] = [
      { id: '7b1c9a52-0000-4000-8000-000000000001', name: 'A Officer', role: 'ta_officer', team: 'Placements' },
      { id: '7b1c9a52-0000-4000-8000-000000000002', name: 'An Auditor', role: 'auditor', team: 'Audit' },
    ]
    const hosted = { ...d, staff: members }
    expect(placementOwners(hosted).map(u => u.name)).toEqual(['A Officer'])
    expect(taskOwnerChoices(hosted)).toEqual([
      { kind: 'user', userId: members[0].id, name: 'A Officer', role: 'ta_officer' },
      { kind: 'role', role: 'ta_officer' },
    ])
  })
})

describe('synthetic labels', () => {
  it('every record says it is synthetic unless the council holds live data', async () => {
    const h = SCENARIOS.find(s => s.id === 'dialysis')!.household(TODAY)
    for (const liveData of [undefined, true]) {
      const ctx = as('u-ta-1', { liveData })
      const s = await cmdSearch(await seed(NOW, TODAY), ctx, h, { id: 'S-1', travel: estimateProvider })
      const dec = await cmdDecide(
        s.data,
        ctx,
        'S-1',
        { outcome: 'accepted', chosenPropertyId: s.result.recommendedId, reasonText: '', startDate: TODAY, confirmedFullListReviewed: true },
        { resultsOpenedAt: NOW, propertiesOpened: [], comparisonOpened: false },
      )
      const synthetic = dec.record.snapshot.notes.some(n => n.startsWith('SYNTHETIC'))
      expect(synthetic).toBe(!liveData)
    }
  })
})

describe('staff changes', () => {
  const member = { userId: '7b1c9a52-0000-4000-8000-000000000003', name: 'New Officer', role: 'ta_officer' as const, team: 'Placements' }
  it('only an administrator records them, and they are sealed in the chain', async () => {
    const d = await seed(NOW, TODAY)
    await expect(cmdRecordStaffChange(d, as('u-mgr-1'), { change: 'invited', member })).rejects.toBeInstanceOf(PermissionError)
    const r = await cmdRecordStaffChange(d, as('u-adm-1'), { change: 'role_changed', member: { ...member, role: 'team_manager' }, previousRole: 'ta_officer' })
    expect(r.record.snapshot.event).toEqual({
      type: 'staff_changed',
      change: 'role_changed',
      member: { ...member, role: 'team_manager' },
      previousRole: 'ta_officer',
    })
    expect(recordKind(r.record)).toBe('Staff access changed')
    expect(describeEvent(r.record.snapshot)).toBe('Changed the role of New Officer from temporary accommodation officer to team manager.')
    expect((await verifyChain(r.data.chain)).ok).toBe(true)
  })
})
