/**
 * Says where the mouse would reach this element, or nothing when something else is in front of it. It
 * runs inside the page. Playwright sends it as text, so it can't use anything from outside its body.
 *
 * Playwright's own way to try a click moves the mouse, which already does things: a hint appears, or
 * a menu opens. For an element that is covered, each `attempt` scrolls it to another place, as
 * Playwright does, because a bar at the edge of the window can be what covers it.
 */
export function reachablePlace(node: unknown, attempt: number): string {
  interface PageElement {
    shadowRoot: Root | null
    parentElement: PageElement | null
    closest(css: string): PageElement | null
    matches(css: string): boolean
    getRootNode(): { host?: PageElement }
    getClientRects(): ArrayLike<{ x: number; y: number; width: number; height: number }>
    scrollIntoView(to: { block: string; inline: string; behavior: string }): void
  }
  interface Root {
    elementFromPoint(x: number, y: number): PageElement | null
  }
  const { document } = globalThis as unknown as { document: Root }
  const element = node as PageElement
  // Any part of a button will do for something inside it.
  const target =
    (!element.matches('input, textarea, select') &&
      element.closest('button, [role=button], a, [role=link]')) ||
    element

  const rect = Array.from(element.getClientRects()).find(
    ({ width, height }) => width > 0 && height > 0,
  )
  if (!rect) return ''
  const x = rect.x + rect.width / 2
  const y = rect.y + rect.height / 2
  let hit = document.elementFromPoint(x, y)
  for (let inner = hit; inner; ) {
    hit = inner
    const deeper: PageElement | null = inner.shadowRoot?.elementFromPoint(x, y) ?? null
    inner = deeper === inner ? null : deeper
  }
  for (let at = hit; at; at = at.parentElement ?? at.getRootNode().host ?? null) {
    if (at === target) return `${x} ${y}`
  }
  const block = ['center', 'end', 'start'][attempt % 3] ?? 'center'
  element.scrollIntoView({ block, inline: 'center', behavior: 'instant' })
  return ''
}
