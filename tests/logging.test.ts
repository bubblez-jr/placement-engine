import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// D.1: what the server and the functions write to the platform's log. Every
// log call in server/ and api/ is found here and its fields checked against a
// short list of codes, counts and timings, so a new log line that would carry
// a name, an address, a case reference, a body or a token fails until it is
// looked at. (The database suite checks the lines a real request writes:
// tests/db/routes.test.ts "logs only the route…", tests/db/backup.test.ts.)

const FILES = [
  ...readdirSync('server')
    .filter(f => f.endsWith('.ts'))
    .map(f => join('server', f)),
  ...readdirSync('api')
    .filter(f => f.endsWith('.ts'))
    .map(f => join('api', f)),
  ...readdirSync('api/_lib')
    .filter(f => f.endsWith('.ts'))
    .map(f => join('api/_lib', f)),
]

/** Field names a log line may carry: outcome codes, counts, timings, a route name, an anchor line (ids and hashes). */
const ALLOWED_FIELDS = new Set(['op', 'status', 'code', 'ms', 'line', 'sent', 'failed', 'codes', 'limit', 'outcome', 'vendorStatus', 'vendorCode'])
/** Spread objects a log line may carry, each a set of counts. */
const ALLOWED_SPREADS = new Set(['counts'])

function logCalls(text: string): string[] {
  const out: string[] = []
  const re = /\.log\(\s*'[\w-]+',/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    let depth = 1
    let i = m.index + m[0].length
    const start = i
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === '(') depth++
      else if (text[i] === ')') depth--
    }
    out.push(text.slice(start, i - 1))
  }
  return out
}

describe('log lines carry codes and counts only', () => {
  it('every log call in the server and the functions uses only the listed fields', () => {
    let calls = 0
    for (const f of FILES) {
      for (const args of logCalls(readFileSync(f, 'utf8'))) {
        calls++
        const keys = [...args.matchAll(/(?<![.\w])(\w+)\s*:/g)].map(x => x[1])
        const spreads = [...args.matchAll(/\.\.\.(\w+)/g)].map(x => x[1])
        for (const k of keys) expect(ALLOWED_FIELDS.has(k), `${f}: log field "${k}" in ${args.trim()}`).toBe(true)
        for (const s of spreads) expect(ALLOWED_SPREADS.has(s), `${f}: spread "${s}"`).toBe(true)
      }
    }
    expect(calls).toBeGreaterThan(10)
  })

  it('nothing else writes to the console', () => {
    for (const f of FILES) {
      const lines = readFileSync(f, 'utf8')
        .split('\n')
        .filter(l => /console\.(log|error|warn|info|debug)/.test(l))
      for (const l of lines) expect(l.trim(), f).toMatch(/^log: \(event, fields\) => console\.log\(JSON\.stringify\(\{ event, \.\.\.fields \}\)\),$/)
    }
  })

  it('the counts spread into a log line are numbers and one set-up code', () => {
    const keys = ['councils', 'planned', 'claimed', 'emails', 'sent', 'failed', 'notSent', 'setupFault']
    const src = readFileSync('server/reminders.ts', 'utf8')
    const zero = /const zero = \(\): RunCounts => \(\{([^}]*)\}\)/.exec(src)![1]
    expect([...zero.matchAll(/(\w+):/g)].map(x => x[1])).toEqual(keys)
  })
})
