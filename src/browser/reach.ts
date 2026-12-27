/**
 * Says where this element is if the mouse would reach it, or nothing when something else is in front of it. It
 * runs inside the page. Playwright sends it as text, so it can't use anything from outside its body.
 *
 * Playwright's own way to try a click moves the mouse, which already does things: a hint appears, or
 * a menu opens. For an element that is covered, each `attempt` scrolls it to another place, as
 * Playwright does, because a bar at the edge of the window can be what covers it.
 *
 * Nothing doesn't prove that it can't be used: Playwright's own click or hover decides that.
 */
export function reachablePlace(node: unknown, attempt: number): string {
  type Rects = ArrayLike<{ x: number; y: number; width: number; height: number }>
  interface PageElement {
    shadowRoot: Root | null
    assignedSlot: PageElement | null
    parentElement: PageElement | null
    closest(css: string): PageElement | null
    matches(css: string): boolean
    getRootNode(): Root
    getClientRects(): Rects
    scrollIntoView(to: { block: string; inline: string; behavior: string }): void
  }
  interface Root {
    host?: PageElement
    elementFromPoint(x: number, y: number): PageElement | null
    elementsFromPoint(x: number, y: number): PageElement[]
  }
  interface PageRange {
    selectNodeContents(node: PageElement): void
    getClientRects(): Rects
  }
  const { document, innerWidth, innerHeight } = globalThis as unknown as {
    document: Root & { createRange(): PageRange }
    innerWidth: number
    innerHeight: number
  }
  const element = node as PageElement
  // Any part of a button will do for something inside it.
  const target =
    (!element.matches('input, textarea, select') &&
      element.closest('button, [role=button], a, [role=link]')) ||
    element

  // With `display: contents` it has no place of its own, but what is in it has.
  const content = document.createRange()
  content.selectNodeContents(element)
  const rect = [element, content]
    .flatMap((part) => Array.from(part.getClientRects()))
    .find(({ width, height }) => width > 0 && height > 0)
  if (!rect) return ''
  // The middle of the part that is in the window. Outside of it, nothing is ever hit.
  const x = (Math.max(rect.x, 0) + Math.min(rect.x + rect.width, innerWidth)) / 2
  const y = (Math.max(rect.y, 0) + Math.min(rect.y + rect.height, innerHeight)) / 2
  let hit = document.elementFromPoint(x, y)
  for (let inner = hit; inner; ) {
    hit = inner
    const component: PageElement = inner
    const root = component.shadowRoot
    inner = root?.elementFromPoint(x, y) ?? null
    // For text in a slot it is the component again, though the list also has what holds the slot.
    if (inner === component) {
      inner = root?.elementsFromPoint(x, y).find((at) => at !== component) ?? null
    }
    if (inner?.getRootNode() !== root) inner = null
  }
  const parentOf = (at: PageElement) =>
    at.assignedSlot ?? at.parentElement ?? at.getRootNode().host ?? null
  for (let at = hit; at; at = parentOf(at)) {
    if (at === target) return `${rect.x} ${rect.y}`
  }
  const block = ['center', 'end', 'start'][attempt % 3] ?? 'center'
  element.scrollIntoView({ block, inline: 'center', behavior: 'instant' })
  return ''
}
