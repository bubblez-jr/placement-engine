import { describe, expect, it } from 'vitest'
import { forgetPage, rememberPage, RETURN_KEY, takePage, type StorageLike } from '../src/hosted/returnTo'

// Hosted mode: after an automatic sign-out, the same person signing in again
// in this tab goes back to the page they were on; nobody else does.

const memory = (): StorageLike & { map: Map<string, string> } => {
  const map = new Map<string, string>()
  return { map, getItem: k => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: k => void map.delete(k) }
}

describe('returning to the page after an automatic sign-out', () => {
  it('returns the same person to the same page, once', () => {
    const s = memory()
    rememberPage(s, 'u-1', { view: 'results', searchId: 'S-ABC' })
    expect(takePage(s, 'u-1')).toEqual({ view: 'results', searchId: 'S-ABC' })
    expect(takePage(s, 'u-1')).toBeUndefined()
  })
  it('never takes someone else to the page, and drops the note', () => {
    const s = memory()
    rememberPage(s, 'u-1', { view: 'decision', seq: 4 })
    expect(takePage(s, 'u-2')).toBeUndefined()
    expect(s.map.has(RETURN_KEY)).toBe(false)
  })
  it('keeps only the page: no case details', () => {
    const s = memory()
    rememberPage(s, 'u-1', { view: 'property', searchId: 'S-1', propertyId: 'P05' })
    expect(JSON.parse(s.map.get(RETURN_KEY)!)).toEqual({ userId: 'u-1', route: { view: 'property', searchId: 'S-1', propertyId: 'P05' } })
  })
  it('a deliberate sign-out forgets it; damaged or blocked storage starts from the overview', () => {
    const s = memory()
    rememberPage(s, 'u-1', { view: 'tasks' })
    forgetPage(s)
    expect(takePage(s, 'u-1')).toBeUndefined()
    s.setItem(RETURN_KEY, '{not json')
    expect(takePage(s, 'u-1')).toBeUndefined()
    const blocked: StorageLike = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    }
    expect(() => rememberPage(blocked, 'u-1', { view: 'tasks' })).not.toThrow()
    expect(takePage(blocked, 'u-1')).toBeUndefined()
  })
})
