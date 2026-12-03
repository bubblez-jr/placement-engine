// Sending email (hosted mode reminders). One small module for Resend's HTTP
// API, with the request shape isolated and typed, and a stand-in for tests and
// local runs. Every failure is a code the reminder log records; nothing here
// logs an address, a subject or a body.
//
// Written from Resend's public documentation without a key or network access:
// see docs/ARCHITECTURE.md ("What has not run against a real email service").

export const RESEND_URL = 'https://api.resend.com/emails'

/** What Resend's "send email" endpoint takes (the fields used here). */
export interface ResendRequest {
  from: string
  to: string[]
  subject: string
  text: string
  html: string
}

export interface OutgoingEmail {
  to: string
  subject: string
  text: string
  html: string
  /** Stable per reminder log row, so a retry after a timeout cannot send twice if the provider honours it */
  idempotencyKey: string
}

export type SendFailure =
  /** No key or no sending address on the server: recorded as not sent, retried once email is switched on */
  | 'not_configured'
  /** 401 or 403: the key is wrong or revoked */
  | 'rejected_key'
  /** 429: the provider's rate limit */
  | 'rate_limited'
  /** 422 or 400 about the recipient: an invalid address, or one the provider suppresses after a bounce. Not retried. */
  | 'address_refused'
  /** 5xx, or another 4xx */
  | 'provider_error'
  | 'timeout'
  | 'network'
  /** 2xx without an id */
  | 'bad_response'

export type SendResult = { ok: true; id: string } | { ok: false; code: SendFailure; status?: number }

/** Retried by the next run (up to the attempt limit); the others are final for that reminder. */
export const RETRYABLE: ReadonlySet<SendFailure> = new Set(['rejected_key', 'rate_limited', 'provider_error', 'timeout', 'network', 'bad_response'])

export const SEND_FAILURE_TEXT: Record<SendFailure, string> = {
  not_configured: 'not sent: email is not configured',
  rejected_key: 'not sent yet: the email service did not accept the key (will retry)',
  rate_limited: 'not sent yet: the email service asked us to slow down (will retry)',
  address_refused: 'not sent: the email service refused the address',
  provider_error: 'not sent yet: the email service had a problem (will retry)',
  timeout: 'not sent yet: the email service did not answer in time (will retry)',
  network: 'not sent yet: the email service could not be reached (will retry)',
  bad_response: 'not sent yet: the email service answered in an unexpected way (will retry)',
}

export interface EmailSender {
  /** True when a key and a sending address are set */
  readonly configured: boolean
  send(msg: OutgoingEmail): Promise<SendResult>
}

export interface ResendConfig {
  apiKey: string | null
  /** "Placement Engine <reminders@book-flo.com>": an address on a domain verified with Resend */
  from: string | null
  fetch?: typeof fetch
  timeoutMs?: number
  /** Local runs only (config.resendUrl): a stand-in on this machine */
  url?: string | null
}

/** The exact request for one email: kept apart so a test can check its shape. */
export function resendRequest(from: string, msg: OutgoingEmail): { url: string; init: RequestInit & { headers: Record<string, string> }; body: ResendRequest } {
  const body: ResendRequest = { from, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }
  return { url: RESEND_URL, body, init: { method: 'POST', headers: {}, body: JSON.stringify(body) } }
}

export function resendSender(cfg: ResendConfig): EmailSender {
  const key = (cfg.apiKey ?? '').trim()
  const from = (cfg.from ?? '').trim()
  const configured = !!key && !!from
  const f = cfg.fetch ?? ((...a) => globalThis.fetch(...a))
  return {
    configured,
    async send(msg) {
      if (!configured) return { ok: false, code: 'not_configured' }
      const req = resendRequest(from, msg)
      if (cfg.url) req.url = cfg.url
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs ?? 8_000)
      let res: Response
      try {
        res = await f(req.url, {
          ...req.init,
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Idempotency-Key': msg.idempotencyKey },
          signal: ctrl.signal,
        })
      } catch {
        return { ok: false, code: ctrl.signal.aborted ? 'timeout' : 'network' }
      } finally {
        clearTimeout(timer)
      }
      if (res.status === 401 || res.status === 403) return { ok: false, code: 'rejected_key', status: res.status }
      if (res.status === 429) return { ok: false, code: 'rate_limited', status: 429 }
      if (res.status === 422 || res.status === 400) return { ok: false, code: 'address_refused', status: res.status }
      if (res.status < 200 || res.status >= 300) return { ok: false, code: 'provider_error', status: res.status }
      let json: unknown = null
      try {
        json = await res.json()
      } catch {
        json = null
      }
      const id = json && typeof json === 'object' && typeof (json as { id?: unknown }).id === 'string' ? (json as { id: string }).id : null
      return id ? { ok: true, id: id.slice(0, 100) } : { ok: false, code: 'bad_response', status: res.status }
    },
  }
}

/**
 * A stand-in sender for tests and local runs: keeps every message in memory.
 * `fail` can make the next sends fail with a code, to test retries.
 */
export interface StandInSender extends EmailSender {
  sent: OutgoingEmail[]
  failNext(code: SendFailure, times?: number): void
  /** Forget any failures still queued: the service has recovered */
  recover(): void
}

export function standInSender(opts: { configured?: boolean } = {}): StandInSender {
  const queue: SendFailure[] = []
  let n = 0
  const sent: OutgoingEmail[] = []
  return {
    configured: opts.configured ?? true,
    sent,
    failNext(code, times = 1) {
      for (let i = 0; i < times; i++) queue.push(code)
    },
    recover() {
      queue.length = 0
    },
    async send(msg) {
      if (!this.configured) return { ok: false, code: 'not_configured' }
      const fail = queue.shift()
      if (fail) return { ok: false, code: fail }
      sent.push(msg)
      return { ok: true, id: `standin-${++n}` }
    },
  }
}
