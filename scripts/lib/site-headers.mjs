// The response headers vercel.json gives the deployed site, for the local
// servers the walkthroughs use, so the app is driven under the same
// Content-Security-Policy and security headers as on Vercel. Only the subset
// of Vercel's `source` syntax that vercel.json uses here ("/(.*)", "/api/(.*)").
// That Vercel itself sends these headers is not checked here: see docs/SECURITY.md.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const config = JSON.parse(readFileSync(resolve('vercel.json'), 'utf8'))
const rules = (config.headers ?? []).map(r => ({ re: new RegExp(`^${r.source.replace(/\(\.\*\)/g, '.*')}$`), headers: r.headers }))

/**
 * Headers for a path, as Vercel would add them (later rules win for the same key).
 * `rewrite` adjusts a value for a local stand-in (for example the Supabase origin in connect-src).
 */
export function siteHeaders(path, rewrite = (_key, value) => value) {
  const out = {}
  for (const r of rules) if (r.re.test(path)) for (const h of r.headers) out[h.key] = rewrite(h.key, h.value)
  return out
}

/** Collects Content-Security-Policy violations in a page, for a walkthrough's summary. Call before navigating. */
export async function watchCsp(page, into, label) {
  await page.exposeFunction('__cspViolation', v => into.push(`[${label}] ${v}`)).catch(() => undefined)
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', e =>
      window.__cspViolation?.(`${e.violatedDirective} blocked ${e.blockedURI || 'inline'}${e.sourceFile ? ` (${e.sourceFile}:${e.lineNumber})` : ''}`),
    )
  })
}
