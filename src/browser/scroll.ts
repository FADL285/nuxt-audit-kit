import type { Page } from 'playwright-core'

export interface Scrolled {
  screens: number
  /** Why it stopped. `stuck` means that the page didn't move, although it goes on. */
  stop: 'end' | 'limit' | 'stuck'
  /** True when the page was still making requests, so more may come. */
  isLoading: boolean
  /** Heights in pixels, before and after. A list that loads more makes the page higher. */
  from: number
  to: number
}

interface Position {
  top: number
  view: number
  height: number
}

/** Scrolls one screen at a time, and waits after each one for what it brings in. */
export async function scrollToEnd(
  page: Page,
  settle: () => Promise<boolean>,
  mostScreens: number,
): Promise<Scrolled> {
  let isQuiet = await settle()
  let now = await page.evaluate(scrollPage, 0)
  const from = now.height
  const isAtEnd = () => now.top + now.view >= now.height - 1
  for (let screens = 0; ; screens++) {
    const ended = isAtEnd() ? 'end' : screens === mostScreens ? 'limit' : undefined
    if (ended) return { screens, stop: ended, isLoading: !isQuiet, from, to: now.height }
    const { top } = now
    await page.evaluate(scrollPage, 1)
    isQuiet = await settle()
    now = await page.evaluate(scrollPage, 0)
    if (now.top <= top && !isAtEnd()) {
      return { screens, stop: 'stuck', isLoading: !isQuiet, from, to: now.height }
    }
  }
}

export async function scrollToTop(page: Page): Promise<void> {
  await page.evaluate(scrollPage, Number.NEGATIVE_INFINITY)
}

/** Runs inside the page: moves by a number of screens, and says where it is now. */
function scrollPage(screens: number): Position {
  interface Scroller {
    scrollTop: number
    clientWidth: number
    clientHeight: number
    scrollHeight: number
    scrollTo(to: { top: number; behavior: 'instant' }): void
  }
  const { document, getComputedStyle } = globalThis as unknown as {
    document: { scrollingElement: Scroller; querySelectorAll(css: string): ArrayLike<Scroller> }
    getComputedStyle(element: Scroller): { overflowY: string }
  }
  const root = document.scrollingElement
  const goesOn = ({ scrollHeight, clientHeight }: Scroller) => scrollHeight > clientHeight + 1
  const sizeOf = ({ clientWidth, clientHeight }: Scroller) => clientWidth * clientHeight
  // Some layouts keep the page still, and scroll its largest part instead.
  const [part] = goesOn(root)
    ? []
    : Array.from(document.querySelectorAll('body *'))
        .filter(
          (element) =>
            goesOn(element) &&
            sizeOf(element) * 2 > sizeOf(root) &&
            /auto|scroll/.test(getComputedStyle(element).overflowY),
        )
        .sort((a, b) => sizeOf(b) - sizeOf(a))
  const scroller = part ?? root
  if (screens !== 0) {
    const top = Math.max(0, scroller.scrollTop + screens * scroller.clientHeight)
    scroller.scrollTo({ top, behavior: 'instant' })
  }
  const { scrollTop: top, clientHeight: view, scrollHeight: height } = scroller
  return { top, view, height }
}
