import { describe, expect, it } from 'vitest'
import { planReminders, reminderEmail, sendableNow, type Recipient } from '../src/engine/reminders'
import type { Task } from '../src/engine/tasks'
import { classifyRefusal, CONFIG_FAULTS, resendRequest, resendSender, RETRYABLE, SEND_FAILURE_TEXT, standInSender } from '../server/email'
import { readConfig } from '../server/config'

// C.1, the pure parts: who is due which reminder, what the email says, and the
// Resend request and its failures (with a stand-in fetch: no network here).

const members: Recipient[] = [
  { userId: 'u-off', name: 'Officer One', role: 'ta_officer', email: 'off@example.test' },
  { userId: 'u-off2', name: 'Officer Two', role: 'ta_officer', email: 'off2@example.test' },
  { userId: 'u-mgr', name: 'Manager', role: 'team_manager', email: 'mgr@example.test' },
  { userId: 'u-hos', name: 'Head', role: 'head_of_service', email: 'hos@example.test' },
]
const task = (over: Partial<Task>): Task => ({
  id: 't:1',
  kind: 'bnb_review',
  title: 'Week 1 move-on review: Zanzibar Court, Flat 9',
  detail: 'The household said: “we are frightened”',
  basis: 'x',
  seq: 1,
  caseRef: 'HN-1',
  owner: { kind: 'user', userId: 'u-off', name: 'Officer One', role: 'ta_officer' },
  due: '2026-12-07T17:00:00.000Z',
  urgent: false,
  status: 'open',
  escalation: 'none',
  reassignments: [],
  ...over,
})

describe('who is due which reminder', () => {
  it('nothing before the due-soon window; due soon to the owner; overdue supersedes; escalated adds the next role up', () => {
    expect(planReminders([task({})], members)).toEqual([])
    expect(planReminders([task({ escalation: 'due_soon' })], members).map(p => [p.recipient, p.step])).toEqual([['u-off', 'due_soon']])
    expect(planReminders([task({ escalation: 'overdue' })], members).map(p => [p.recipient, p.step])).toEqual([['u-off', 'overdue']])
    expect(planReminders([task({ escalation: 'escalated', escalatedTo: 'team_manager' })], members).map(p => [p.recipient, p.step])).toEqual([
      ['u-mgr', 'escalated'],
      ['u-off', 'overdue'],
    ])
  })
  it('a role queue goes to everyone holding the role; an urgent task as soon as it opens', () => {
    const q = task({ owner: { kind: 'role', role: 'ta_officer' }, urgent: true })
    expect(planReminders([q], members).map(p => [p.recipient, p.step, p.urgent])).toEqual([
      ['u-off', 'due_soon', true],
      ['u-off2', 'due_soon', true],
    ])
  })
  it('nothing for done, cancelled or closed-with-the-placement tasks, or for someone not on the (active) list', () => {
    expect(planReminders([task({ status: 'done', escalation: 'overdue' }), task({ status: 'cancelled', urgent: true })], members)).toEqual([])
    expect(planReminders([task({ escalation: 'overdue', closedWithPlacement: true })], members)).toEqual([])
    expect(planReminders([task({ escalation: 'overdue', owner: { kind: 'user', userId: 'u-gone', name: 'Gone', role: 'ta_officer' } })], members)).toEqual([])
  })
  it('non-urgent reminders wait for working hours (09:00 to 17:00 UK, Monday to Friday); urgent ones never wait', () => {
    const planned = planReminders([task({ escalation: 'overdue' }), task({ id: 't:2', urgent: true })], members)
    expect(sendableNow(planned, '2026-12-07T10:00:00.000Z').length).toBe(2) // Monday 10:00
    expect(sendableNow(planned, '2026-12-07T21:00:00.000Z').map(p => p.taskId)).toEqual(['t:2']) // Monday 21:00
    expect(sendableNow(planned, '2026-12-05T10:00:00.000Z').map(p => p.taskId)).toEqual(['t:2']) // Saturday
    expect(sendableNow(planned, '2026-12-07T10:00:00.000Z', { urgentOnly: true }).map(p => p.taskId)).toEqual(['t:2'])
  })
})

describe('the email', () => {
  const items = planReminders(
    [task({ escalation: 'overdue' }), task({ id: 't:2', kind: 'hold', urgent: true, caseRef: 'HN-2', due: '2026-12-07T21:30:00.000Z' })],
    members,
  )
  const e = reminderEmail(items, { councilName: 'Example Borough Council', appUrl: 'https://pilot.example/' })
  it('says what, when, which case, why, and links back; one email for all of a person’s reminders', () => {
    expect(e.subject).toBe('Placement Engine: 2 tasks need you, 1 overdue')
    expect(e.text).toContain('- Move-on review, case HN-1: was due 17:00 on 7 Dec (UK time).')
    expect(e.text).toContain('- URGENT: Hold ending, case HN-2: due 21:30 on 7 Dec (UK time).')
    expect(e.text).toContain('Overdue. This is your task.')
    expect(e.text).toContain('Open your tasks: https://pilot.example/#tasks')
    expect(e.html).toContain('href="https://pilot.example/#tasks"')
  })
  it('never carries the task’s own title or detail: they can name where the family lives or quote them', () => {
    for (const bad of ['Zanzibar', 'Flat 9', 'frightened', 'Officer One']) {
      expect(e.text).not.toContain(bad)
      expect(e.html).not.toContain(bad)
      expect(e.subject).not.toContain(bad)
    }
  })
  it('escapes what goes into the HTML', () => {
    const x = reminderEmail(items, { councilName: '<script>x</script>', appUrl: 'https://pilot.example' })
    expect(x.html).not.toContain('<script>')
  })
})

describe('the Resend sender', () => {
  const msg = { to: 'off@example.test', subject: 's', text: 't', html: '<p>h</p>', idempotencyKey: 'reminder-1' }
  it('sends exactly this request: the key only in the header, from the configured address', async () => {
    const seen: { url: string; init: RequestInit }[] = []
    const s = resendSender({
      apiKey: 're_test_key',
      from: 'Placement Engine <reminders@book-flo.com>',
      fetch: (async (url: string, init: RequestInit) => (
        seen.push({ url, init }),
        new Response(JSON.stringify({ id: 'em_1' }), { status: 200 })
      )) as typeof fetch,
    })
    expect(await s.send(msg)).toEqual({ ok: true, id: 'em_1' })
    expect(seen[0].url).toBe('https://api.resend.com/emails')
    expect(seen[0].init.headers).toMatchObject({ Authorization: 'Bearer re_test_key', 'Content-Type': 'application/json', 'Idempotency-Key': 'reminder-1' })
    expect(JSON.parse(String(seen[0].init.body))).toEqual({
      from: 'Placement Engine <reminders@book-flo.com>',
      to: ['off@example.test'],
      subject: 's',
      text: 't',
      html: '<p>h</p>',
    })
    expect(resendRequest('a@b.c', msg).body).not.toHaveProperty('apiKey')
  })
  it('maps each failure to a code, and says which are retried', async () => {
    const at = (status: number, body: unknown = {}) =>
      resendSender({ apiKey: 'k', from: 'a@b.c', fetch: (async () => new Response(JSON.stringify(body), { status })) as typeof fetch }).send(msg)
    expect(await at(401)).toMatchObject({ ok: false, code: 'rejected_key' })
    expect(await at(403)).toMatchObject({ ok: false, code: 'rejected_key' })
    expect(await at(429)).toMatchObject({ ok: false, code: 'rate_limited' })
    // A 400 or 422 is the recipient's only when the answer says so; otherwise it is retried, never taken as final.
    expect(await at(422)).toMatchObject({ ok: false, code: 'request_refused' })
    expect(
      await at(422, { name: 'validation_error', message: 'Invalid `to` field. The email address needs to follow the `email@example.com` format.' }),
    ).toMatchObject({
      ok: false,
      code: 'address_refused',
    })
    expect(await at(500)).toMatchObject({ ok: false, code: 'provider_error' })
    expect(await at(200, { nope: 1 })).toMatchObject({ ok: false, code: 'bad_response' })
    const net = resendSender({ apiKey: 'k', from: 'a@b.c', fetch: (async () => Promise.reject(new Error('down'))) as typeof fetch })
    expect(await net.send(msg)).toEqual({ ok: false, code: 'network' })
    const slow = resendSender({
      apiKey: 'k',
      from: 'a@b.c',
      timeoutMs: 20,
      fetch: ((_: string, i: RequestInit) => new Promise((_r, rej) => i.signal!.addEventListener('abort', () => rej(new Error('aborted'))))) as typeof fetch,
    })
    expect(await slow.send(msg)).toEqual({ ok: false, code: 'timeout' })
    expect(RETRYABLE.has('address_refused')).toBe(false)
    expect(RETRYABLE.has('request_refused')).toBe(true)
    expect(RETRYABLE.has('not_configured')).toBe(false)
    expect(RETRYABLE.has('rate_limited')).toBe(true)
  })
  it('without a key or a sending address: not configured, and nothing is called', async () => {
    let called = false
    const f = (async () => ((called = true), new Response('{}'))) as unknown as typeof fetch
    for (const cfg of [
      { apiKey: null, from: 'a@b.c' },
      { apiKey: 'k', from: null },
      { apiKey: ' ', from: ' ' },
    ]) {
      const s = resendSender({ ...cfg, fetch: f })
      expect(s.configured).toBe(false)
      expect(await s.send(msg)).toEqual({ ok: false, code: 'not_configured' })
    }
    expect(called).toBe(false)
    expect(await standInSender({ configured: false }).send(msg)).toEqual({ ok: false, code: 'not_configured' })
  })
  it('a local stand-in address is honoured only off Vercel, and only on this machine', () => {
    const base = { DATABASE_URL: 'postgres://x', SUPABASE_URL: 'https://x.supabase.co', RESEND_API_URL: 'http://127.0.0.1:9999/resend/emails' }
    const local = readConfig(base)
    expect(local.ok && local.config.resendUrl).toBe('http://127.0.0.1:9999/resend/emails')
    const prod = readConfig({ ...base, VERCEL_ENV: 'production' })
    expect(prod.ok && prod.config.resendUrl).toBeNull()
    const elsewhere = readConfig({ ...base, RESEND_API_URL: 'https://evil.example/emails' })
    expect(elsewhere.ok && elsewhere.config.resendUrl).toBeNull()
  })
})

describe('an email set-up fault is not the recipient’s (phase D)', () => {
  const msg = { to: 'off@example.test', subject: 's', text: 't', html: '<p>h</p>', idempotencyKey: 'reminder-1' }
  const at = (status: number, body: unknown) =>
    resendSender({ apiKey: 'k', from: 'a@b.c', fetch: (async () => new Response(JSON.stringify(body), { status })) as typeof fetch }).send(msg)
  it('reads the provider’s answer: our sending address or domain, the key, or the recipient', async () => {
    // Wording from Resend's documentation of its errors; unverified against the live service.
    expect(await at(422, { name: 'invalid_from_address', message: 'Invalid `from` field.' })).toMatchObject({ code: 'sender_refused' })
    expect(await at(403, { name: 'validation_error', message: 'The book-flo.com domain is not verified. Please, add and verify your domain.' })).toMatchObject({
      code: 'sender_refused',
    })
    expect(await at(403, { name: 'validation_error', message: 'You can only send testing emails to your own email address.' })).toMatchObject({
      code: 'sender_refused',
    })
    expect(await at(403, { name: 'invalid_api_key', message: 'API key is invalid' })).toMatchObject({ code: 'rejected_key' })
    expect(await at(401, { name: 'missing_api_key', message: 'Missing API key in the authorization header.' })).toMatchObject({ code: 'rejected_key' })
    expect(await at(422, { name: 'validation_error', message: 'Invalid `to` field.' })).toMatchObject({ code: 'address_refused' })
    // A message about the recipient is never read as a set-up fault, even if it also mentions a domain.
    expect(await at(422, { name: 'validation_error', message: 'Invalid `to` field: the recipient domain does not exist.' })).toMatchObject({
      code: 'address_refused',
    })
    expect(await at(400, 'not json')).toMatchObject({ code: 'request_refused' })
    expect(classifyRefusal(422, null)).toBe('request_refused')
  })
  it('set-up faults are retried and stop a run from sending more; the provider’s words are not kept', () => {
    for (const c of ['rejected_key', 'sender_refused'] as const) {
      expect(CONFIG_FAULTS.has(c)).toBe(true)
      expect(RETRYABLE.has(c)).toBe(true)
      expect(SEND_FAILURE_TEXT[c]).toMatch(/administrator must check the email settings/)
    }
    expect(CONFIG_FAULTS.has('address_refused')).toBe(false)
  })
})
