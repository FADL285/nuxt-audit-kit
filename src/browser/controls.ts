import type { Page } from 'playwright-core'
import { cleanPath } from '../runner/hide-env-values.js'
import { collectControls, type FoundControl, type FoundForm } from './collect-controls.js'
import { type Find, locate } from './find.js'

/** Each one takes a few milliseconds, and a page can hold thousands. */
const MOST_CONTROLS = 200
const MOST_NAME_LENGTH = 100
const STATES = ['disabled', 'required', 'checked', 'pressed', 'selected', 'invalid'] as const

export interface Control {
  find: Find
  /** What a visitor sees on something that only looks clickable. */
  text?: string
  /** Such as `disabled`, `collapsed` or the kind of an input. */
  notes: string[]
  /** Where a link leads, without its query. */
  to?: string
  /** The options of a select. */
  choices?: string[]
  /** The place of its form in `forms`. */
  form?: number
}

export interface PageControls {
  title: string
  forms: FoundForm[]
  controls: Control[]
  /** Those that a visitor can't see now. */
  hidden: number
  /** Those that weren't looked at, because there are too many. */
  left: number
  /** Embedded pages, whose controls aren't listed. */
  frames: number
}

interface Snapshot {
  role: string
  name?: string
  text?: string
  [state: string]: unknown
}

/** `secrets` are the names of the variables whose values are hidden in the addresses. */
export async function listControls(page: Page, secrets: readonly string[]): Promise<PageControls> {
  const { found, forms, title, frames } = await page.evaluate(collectControls)
  const { origin } = new URL(page.url())
  const shown = (address: string) => cleanPath(address, origin, secrets)
  // Links are the least useful ones here, so they are the first to be left out.
  const ordered = [...found.filter(({ to }) => !to), ...found.filter(({ to }) => to)]
  const controls: Control[] = []
  let hidden = 0
  for (const control of ordered.slice(0, MOST_CONTROLS)) {
    const described = await describe(page, control)
    if (described) {
      const { to } = described
      controls.push({ ...described, ...(to !== undefined && { to: shown(to) }) })
    } else hidden++
  }
  const shownForms = forms.map(({ css, sends }) => ({
    css,
    ...(sends && { sends: { ...sends, to: shown(sends.to) } }),
  }))
  return {
    title,
    frames,
    forms: shownForms,
    controls,
    hidden,
    left: Math.max(0, ordered.length - MOST_CONTROLS),
  }
}

/** Returns nothing for a control that can't be seen, or that has gone in the meantime. */
async function describe(page: Page, found: FoundControl): Promise<Control | undefined> {
  const { css, testId, kind, form, to, choices, isExpanded, onlyLooksClickable } = found
  const element = page.locator(css)
  if ((await element.count()) !== 1 || !(await element.isVisible())) return undefined
  // Playwright's own reading of the role and the name, so that a step finds the same element.
  const [snapshot] = (await element.ariaSnapshotJSON({ depth: 1 }).catch(() => [])) as unknown as (
    | Snapshot
    | undefined
  )[]

  const { role = 'text', name = '', text } = snapshot ?? {}
  const byName: Find[] = role !== 'text' && isUsable(name) ? [{ role, name }] : []
  const ways: Find[] = [...byName, ...(testId && isUsable(testId) ? [{ testId }] : [])]
  let find: Find = { css }
  for (const way of ways) {
    if ((await locate(page, way).count()) !== 1) continue
    find = way
    break
  }

  const notes: string[] = STATES.filter((state) => snapshot?.[state])
  if (kind) notes.unshift(kind)
  if (isExpanded !== undefined) notes.push(isExpanded ? 'expanded' : 'collapsed')
  if (!name && !onlyLooksClickable) notes.push('has no name')
  if (onlyLooksClickable) notes.push('looks clickable, but is not a button or a link')
  const shown = 'role' in find ? undefined : name || (onlyLooksClickable ? text : undefined)
  return {
    find,
    notes,
    ...(shown && { text: shown }),
    ...(to !== undefined && { to }),
    ...(choices && { choices }),
    ...(form !== undefined && { form }),
  }
}

/** Characters that can't be seen could hide or reorder what `try` prints. */
function isUsable(text: string): boolean {
  return text !== '' && text.length <= MOST_NAME_LENGTH && !/\p{C}/u.test(text)
}
