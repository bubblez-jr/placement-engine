// Keyboard-only driving for the walkthroughs (phase D.2): Tab to a control,
// checking at every stop that focus is on something and can be seen, then
// press a key. No mouse and no direct focus() calls.

/** What has focus now, and whether a focus indicator is drawn (an outline, or the text box's ring). */
export function focusState(page) {
  return page.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body || el === document.documentElement) return { lost: true, visible: false, desc: 'body' }
    const s = getComputedStyle(el)
    const outline = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 1
    const ring = s.boxShadow && s.boxShadow !== 'none'
    const r = el.getBoundingClientRect()
    const desc = `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : ''} ${(el.textContent ?? '').trim().slice(0, 40)}`
    return { lost: false, visible: (outline || ring) && r.width > 0 && r.height > 0, desc }
  })
}

/**
 * Press Tab until the focused element matches `selector` (at most `max` presses).
 * Every stop on the way is recorded in `log.stops`; one with no visible focus in `log.invisible`.
 */
export async function tabTo(page, selector, log, { max = 400, back = false } = {}) {
  const seen = []
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab')
    const f = await focusState(page)
    seen.push(f.desc)
    log.stops++
    if (f.lost) log.lost.push(`Tab ${i + 1} towards ${selector}: focus on the page body`)
    else if (!f.visible) log.invisible.push(f.desc)
    if (await page.locator(selector).evaluateAll(els => els.includes(document.activeElement))) return true
  }
  throw new Error(`keyboard: ${selector} not reached in ${max} Tab presses; stops: ${[...new Set(seen)].slice(0, 60).join(' / ')}`)
}

/** After an action: focus must be somewhere (not dropped to the page body). */
export async function focusKept(page, log, after) {
  const f = await focusState(page)
  if (f.lost) log.lost.push(`after ${after}: focus dropped to the page body`)
  return !f.lost
}
