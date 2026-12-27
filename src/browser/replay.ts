import { setTimeout as sleep } from 'node:timers/promises'
import type { Locator, Page } from 'playwright-core'
import { MOST_SCREENS, type Scenario, type Step } from '../config/scenario.js'
import { type Find, locate } from './find.js'
import { ACTION_TIMEOUT_MS, type GuardedTab, isMoving, messageOf } from './guarded-page.js'
import { reachablePlace } from './reach.js'
import { type Scrolled, scrollToEnd } from './scroll.js'

type Expected = Extract<Step, { expect: Find }>
type Action = Exclude<Step, Expected>

const POLL_MS = 100
const UNUSABLE = "It can be seen, but it couldn't be used. Something may be in front of it."

export interface StepResult {
  step: Step
  /** Why it failed. The steps after it aren't tried. */
  problem?: string
  scrolled?: Scrolled
}

/**
 * Does the steps of a scenario once, on the page that is open now. It stops at the first one that
 * fails, and tells `onStep` about each one that it tried. Returns whether all of them worked.
 *
 * It holds no elements of the page, because those would stay in memory.
 */
export async function replay(
  tab: GuardedTab,
  { steps }: Pick<Scenario, 'steps'>,
  onStep?: (result: StepResult, index: number) => void,
): Promise<boolean> {
  for (const [index, step] of steps.entries()) {
    const tell = (result: Omit<StepResult, 'step'>, at = index) => {
      onStep?.({ step: steps[at] ?? step, ...result }, at)
      return result.problem === undefined
    }
    let scrolled: Scrolled | undefined
    try {
      if ('expect' in step) {
        await waitFor(tab.page, step)
        // The answer to a request that is still open can lead away. The next `expect` can't wait for
        // that, because what it looks for may show only for a moment.
        const next = steps[index + 1]
        if (!next || !('expect' in next)) {
          await tab.settle()
          await tab.check('It')
        }
      } else {
        // In a new document, the element has to be waited for again.
        do await waitUntilUsable(tab, step)
        while (await tab.check('Something before this step'))
        // Not earlier, because what is expected can come by itself during that wait.
        const early = await findEarly(tab.page, steps, index)
        if (early) return tell({ problem: early.problem }, early.index)
        scrolled = await act(tab, step)
        await tab.settle()
        await tab.check('It')
      }
    } catch (error) {
      return tell({ ...(scrolled && { scrolled }), problem: messageOf(error) })
    }
    tell(scrolled ? { scrolled } : {})
  }
  return true
}

/** Looks at each `expect` that is about this step, and returns the first that already holds. */
async function findEarly(page: Page, steps: readonly Step[], action: number) {
  for (let index = action + 1; index < steps.length; index++) {
    const step = steps[index]
    if (!step || !('expect' in step)) return undefined
    const holds = await isAsExpected(page, step).catch(messageOf)
    if (typeof holds === 'string') return { index, problem: holds }
    if (holds) {
      const state = step.hidden ? "couldn't be seen" : 'could already be seen'
      const problem = `It ${state} before step ${action + 1}, so it can't show that this step did anything. Step ${action + 1} wasn't tried.`
      return { index, problem }
    }
  }
  return undefined
}

async function isAsExpected(page: Page, { expect, text, hidden }: Expected): Promise<boolean> {
  const texts = await visibleTexts(page, expect)
  const wanted = text === undefined ? '' : normalized(text)
  return texts.some((shown) => normalized(shown).includes(wanted)) !== (hidden === true)
}

/** The text of each match that can be seen, without the parts of it that can't. */
function visibleTexts(page: Page, find: Find): Promise<string[]> {
  return (
    locate(page, find)
      .filter({ visible: true })
      // Only HTML elements know which text is visible, so not the ones in an SVG.
      .evaluateAll((elements) =>
        (elements as unknown as { innerText?: string; textContent: string }[]).map(
          // biome-ignore lint/performance/useDomNodeTextContent: `textContent` has the hidden text too.
          ({ innerText, textContent }) => innerText ?? textContent,
        ),
      )
  )
}

/** Case doesn't count, because a style can change it. */
const normalized = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase()

/** Throws when it still doesn't hold after the time that a step gets. */
async function waitFor(page: Page, step: Expected): Promise<void> {
  if (await until(() => isAsExpected(page, step))) return
  if (step.hidden) throw new Error('It can still be seen.')
  const isThere = step.text !== undefined && (await visibleTexts(page, step.expect)).length > 0
  throw new Error(isThere ? "It can be seen, but it doesn't show this text." : "It can't be seen.")
}

/** Waits for all that the step needs, without doing it yet. */
async function waitUntilUsable(tab: GuardedTab, step: Action): Promise<void> {
  const { page } = tab
  const field = async (find: Find, isUsable: (element: Locator) => Promise<boolean>) => {
    await use(page, find, async (element) => {
      await element.waitFor()
      if (!(await until(() => isUsable(element)))) throw new Error('It is disabled.')
    })
  }
  if ('scroll' in step) await tab.settle()
  else if ('click' in step) {
    await field(step.click, (element) => element.isEnabled())
    // Scrolling to it can disable it for a moment.
    await use(page, step.click, (element) => waitUntilReachable(element, () => element.isEnabled()))
  } else if ('hover' in step) await use(page, step.hover, waitUntilReachable)
  else if ('fill' in step) await field(step.fill, (element) => element.isEditable())
  else if ('select' in step) {
    await field(step.select, (element) => element.isEnabled())
    const options = locate(page, step.select).locator('option')
    let isThere = false
    const isUsable = async () => {
      const all = await options.evaluateAll((elements) =>
        (elements as unknown as { label: string; matches(css: string): boolean }[]).map(
          // This is also true when its group or the whole select box is disabled.
          (option) => ({
            label: option.label,
            isDisabled: option.matches(':disabled, select:disabled *'),
          }),
        ),
      )
      const found = all.filter(({ label }) => label.replace(/\s+/g, ' ').trim() === step.option)
      isThere = found.length > 0
      // Playwright takes the first, and waits for that one.
      return found[0]?.isDisabled === false
    }
    if (!(await until(isUsable))) {
      throw new Error(isThere ? 'This option is disabled.' : 'It has no option with this text.')
    }
  } else if (step.on) await field(step.on, (element) => element.isEnabled())
}

/**
 * Waits until the mouse can reach it and it doesn't move any more. When that can't be seen in time,
 * the step is still tried, because Playwright can use some elements that this doesn't understand.
 * One that is still disabled is not: it could work later, after what is expected came by itself.
 */
async function waitUntilReachable(element: Locator, isUsable = async () => true): Promise<void> {
  await element.waitFor()
  await element.scrollIntoViewIfNeeded()
  let attempt = 0
  let last = ''
  const isStill = async () => {
    const place = await element.evaluate(reachablePlace, attempt++)
    const same = place !== '' && place === last
    last = place
    return same && (await isUsable())
  }
  if (!(await until(isStill)) && !(await isUsable())) throw new Error('It is disabled.')
}

async function act(tab: GuardedTab, step: Action): Promise<Scrolled | undefined> {
  const { page } = tab
  if ('scroll' in step) return scroll(tab, step.scroll)
  if ('click' in step) await use(page, step.click, (element) => element.click())
  else if ('hover' in step) await use(page, step.hover, (element) => element.hover())
  else if ('fill' in step) {
    await use(page, step.fill, (element) => element.fill(step.value))
  } else if ('select' in step) {
    const option = { label: step.option }
    await use(page, step.select, (element) => element.selectOption(option))
  } else {
    if (step.on) await use(page, step.on, focus)
    await page.keyboard.press(step.press)
  }
  return undefined
}

/** Without the focus, a key would go to another element. */
async function focus(element: Locator): Promise<void> {
  await element.focus()
  const hasFocus = await element.evaluate((node) => {
    interface Root {
      activeElement: unknown
    }
    return (node as unknown as { getRootNode(): Root }).getRootNode().activeElement === node
  })
  if (!hasFocus) throw new Error("It can't take the focus, so the key would go somewhere else.")
}

async function scroll(tab: GuardedTab, distance: 'end' | number): Promise<Scrolled> {
  // It waits before it starts, but `waitUntilUsable` has just done that.
  let isFirst = true
  const settle = async () => {
    if (!isFirst) return tab.settle()
    isFirst = false
    return true
  }
  const mostScreens = distance === 'end' ? MOST_SCREENS : distance
  const scrolled = await scrollToEnd(tab.page, settle, mostScreens)
  if (scrolled.stop === 'stuck') throw new Error("The page goes on, but it didn't move.")
  if (scrolled.stop === 'limit' && distance === 'end') {
    const reason = `The page still went on after ${MOST_SCREENS} screens.`
    throw new Error(`${reason} Give a number of screens instead of 'end'.`)
  }
  return scrolled
}

/** Playwright waits until the element can be used. This says what it was waiting for. */
async function use(
  page: Page,
  find: Find,
  action: (element: Locator) => Promise<unknown>,
): Promise<void> {
  const element = locate(page, find)
  try {
    await action(element)
  } catch (error) {
    const count = await element.count()
    if (count === 0) throw new Error('Nothing on the page matches it.')
    if (count > 1) throw new Error(`${count} elements match it, and a step needs exactly one.`)
    if (!isTimeout(error)) throw error
    if (!(await element.isVisible())) throw new Error("It is on the page, but it can't be seen.")
    if (!(await element.isEnabled())) throw new Error('It is disabled.')
    throw new Error(UNUSABLE)
  }
}

/** Returns false when it still doesn't hold after the time that a step gets. */
async function until(holds: () => Promise<boolean>): Promise<boolean> {
  const deadline = Date.now() + ACTION_TIMEOUT_MS
  for (;;) {
    const now = await holds().catch((error) => {
      if (isMoving(error)) return false
      throw error
    })
    if (now || Date.now() > deadline) return now
    await sleep(POLL_MS)
  }
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError'
}
