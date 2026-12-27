import type { Locator, Page } from 'playwright-core'

/** How a step finds one element. This is also how `try` prints it. */
export type Find =
  { role: string; name: string } | { label: string } | { testId: string } | { css: string }

/** Texts have to match whole, so that a step can't act on another element with a longer name. */
export function locate(page: Page, find: Find): Locator {
  if ('role' in find) {
    const role = find.role as Parameters<Page['getByRole']>[0]
    return page.getByRole(role, { name: find.name, exact: true })
  }
  if ('label' in find) return page.getByLabel(find.label, { exact: true })
  if ('testId' in find) return page.getByTestId(find.testId)
  return page.locator(find.css)
}
