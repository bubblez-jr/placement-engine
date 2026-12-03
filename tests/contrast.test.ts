import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// D.2: the contrast of every text and state colour token against every
// background it is used on, in the light theme, the dark theme chosen by the
// system and the dark theme chosen in the app (WCAG 2.2 AA: 4.5:1 for text,
// 3:1 for the parts of a control and the focus ring). Computed from
// src/styles.css itself, so a token change that breaks one fails here.

const css = readFileSync('src/styles.css', 'utf8')

function block(start: string): Record<string, string> {
  const i = css.indexOf(start)
  expect(i, start).toBeGreaterThanOrEqual(0)
  const body = css.slice(i, css.indexOf('}', i))
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map(m => [m[1], m[2].toLowerCase()]))
}

const light = block(':root {')
const darkSystem = { ...light, ...block(":root:not([data-theme='light']) {") }
const darkChosen = { ...light, ...block(":root[data-theme='dark'] {") }

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const PAGE = ['bg', 'surface', 'sunken', 'hover']
/** [foreground tokens, background tokens, minimum ratio, what it is] */
const PAIRS: [string[], string[], number, string][] = [
  [['ink', 'muted', 'faint'], PAGE, 4.5, 'body, secondary and small print text on every page surface'],
  [['accent', 'good', 'warn', 'bad'], ['bg', 'surface', 'sunken'], 4.5, 'state and link text on the page'],
  [['accent'], ['accent-soft'], 4.5, 'accent chips and highlighted rows'],
  [['good'], ['good-soft'], 4.5, 'good chips'],
  [['warn'], ['warn-soft'], 4.5, 'warning chips and callouts'],
  [['bad'], ['bad-soft'], 4.5, 'error chips and callouts'],
  [['ink', 'muted', 'faint'], ['accent-soft', 'good-soft', 'warn-soft', 'bad-soft'], 4.5, 'text inside tinted callouts'],
  [['accent-ink'], ['accent'], 4.5, 'primary buttons'],
  [['surface'], ['bad'], 4.5, 'the count of overdue tasks in the rail'],
  [['rail-ink', 'rail-muted', 'rail-accent', 'rail-warn'], ['rail', 'rail-hover', 'rail-active'], 4.5, 'the navigation rail'],
  [['field-line'], ['surface', 'bg', 'sunken'], 3, 'the edge of a text box, select or checkbox (1.4.11)'],
  [['focus'], ['bg', 'surface', 'sunken'], 3, 'the focus ring (1.4.11)'],
  [['rail-accent'], ['rail', 'rail-hover', 'rail-active'], 3, 'the focus ring in the rail (.rail-area)'],
]

describe.each([
  ['light', light],
  ['dark (system)', darkSystem],
  ['dark (chosen)', darkChosen],
])('colour contrast, %s theme', (_, tokens) => {
  it.each(PAIRS)('%j on %j at least %d:1 (%s)', (fgs, bgs, min) => {
    const fails: string[] = []
    for (const f of fgs)
      for (const b of bgs) {
        expect(tokens[f], f).toMatch(/^#/)
        expect(tokens[b], b).toMatch(/^#/)
        const r = contrast(tokens[f], tokens[b])
        if (r < min) fails.push(`${f} ${tokens[f]} on ${b} ${tokens[b]}: ${r.toFixed(2)}`)
      }
    expect(fails).toEqual([])
  })
})

describe('the two dark themes are the same', () => {
  it('system and chosen dark set the same colours', () => expect(darkChosen).toEqual(darkSystem))
})
