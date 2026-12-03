import { useEffect } from 'react'

// Wide tables scroll sideways inside `.scroll-x` (on a phone, or at 200% zoom).
// A keyboard user can only scroll one that can take focus (WCAG 2.1.1), and a
// screen reader needs to know what it is. While a box actually overflows it
// becomes a named, focusable region ("…: scrolls sideways"); when it fits again
// it goes back to being a plain box, so it adds no tab stop on a wide screen.

const MADE = 'data-scroll-region'

function nameFor(el: HTMLElement): string {
  const own = el.dataset.label ?? el.querySelector('caption')?.textContent ?? el.closest('section')?.querySelector('h2, h3')?.textContent
  return `${(own ?? 'Table').trim()}: scrolls sideways`
}

export function updateScrollRegions(root: ParentNode = document): void {
  for (const el of root.querySelectorAll<HTMLElement>('.scroll-x')) {
    const over = el.scrollWidth > el.clientWidth + 1
    if (over && !el.hasAttribute('tabindex')) {
      el.setAttribute('tabindex', '0')
      el.setAttribute('role', 'region')
      el.setAttribute('aria-label', nameFor(el))
      el.setAttribute(MADE, '')
    } else if (!over && el.hasAttribute(MADE)) {
      for (const a of ['tabindex', 'role', 'aria-label', MADE]) el.removeAttribute(a)
    }
  }
}

/** Keep every `.scroll-x` on the page in step, as the page changes and the window resizes. */
export function useScrollRegions(): void {
  useEffect(() => {
    let frame = 0
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          updateScrollRegions()
        })
    }
    schedule()
    const mo = new MutationObserver(schedule)
    mo.observe(document.body, { childList: true, subtree: true })
    window.addEventListener('resize', schedule)
    return () => {
      mo.disconnect()
      window.removeEventListener('resize', schedule)
      cancelAnimationFrame(frame)
    }
  }, [])
}
