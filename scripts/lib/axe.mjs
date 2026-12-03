// Automated accessibility checks (phase D.2): axe-core, run in the page at
// every screen and state a walkthrough takes a full-page screenshot of. The
// script is evaluated through the browser's debugging protocol, so the page's
// content security policy does not have to allow it. WCAG 2.0, 2.1 and 2.2,
// levels A and AA. Serious and critical issues fail the walkthrough; moderate
// and minor ones are listed for a person to look at.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const source = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

/** Run axe on the page as it is now; add each issue to `into` as { label, id, impact, help, targets }. Returns the number of serious or critical issues. */
export async function axeCheck(page, label, into) {
  if (!(await page.evaluate(() => typeof window.axe !== 'undefined'))) await page.evaluate(`${source}\n;0`)
  const violations = await page.evaluate(
    tags =>
      window.axe
        .run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'], preload: false })
        .then(r => r.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, targets: v.nodes.slice(0, 5).map(n => n.target.join(' ')) }))),
    TAGS,
  )
  let bad = 0
  for (const v of violations) {
    into.push({ label, ...v })
    if (v.impact === 'serious' || v.impact === 'critical') bad++
  }
  return bad
}

/** The serious and critical issues, and a count of the rest, for the walkthrough's summary. */
export function axeSummary(found) {
  const serious = found.filter(v => v.impact === 'serious' || v.impact === 'critical')
  const other = {}
  for (const v of found) if (!serious.includes(v)) other[v.id] = (other[v.id] ?? 0) + 1
  return { checked: found.checked ?? 0, serious, other }
}
