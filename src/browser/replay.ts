import type { Locator, Page } from 'playwright-core'
import { MOST_SCREENS, type Scenario, type Step } from '../config/scenario.js'
import { pageKey } from '../pages/plan.js'
import { type Find, locate } from './find.js'
import { type GuardedTab, messageOf } from './guarded-page.js'
import { type Scrolled, scrollToEnd } from './scroll.js'

type Expected = Extract<Step, { expect: Find }>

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
  options: { skip: readonly string[]; onStep?: (result: StepResult, index: number) => void },
): Promise<boolean> {
  const skipped = new Set(options.skip.map(pageKey))
  for (const [index, step] of steps.entries()) {
    const tell = (result: Omit<StepResult, 'step'>, at = index) => {
      options.onStep?.({ step: steps[at] ?? step, ...result }, at)
      return result.problem === undefined
    }
    if ('expect' in step) {
      const problem = await waitFor(tab.page, step)
      if (!tell(problem === undefined ? {} : { problem })) return false
      continue
    }

    // Otherwise it would hold afterwards too, whether or not the step did anything.
    const early = await findEarly(tab.page, steps, index)
    if (early) return tell({ problem: early.problem }, early.index)
    let scrolled: Scrolled | undefined
    let problem: string | undefined
    try {
      scrolled = await act(tab, step)
      const { pathname, search } = await tab.afterStep()
      if (skipped.has(pageKey(pathname)) || skipped.has(pageKey(pathname + search))) {
        problem = `It leads to ${pathname}, which is in the skip list.`
      }
    } catch (error) {
      problem = messageOf(error)
    }
    if (!tell({ ...(scrolled && { scrolled }), ...(problem !== undefined && { problem }) })) {
      return false
    }
  }
  return true
}

/** Looks at each `expect` that is about this step, and returns the first that already holds. */
async function findEarly(page: Page, steps: readonly Step[], action: number) {
  for (let index = action + 1; index < steps.length; index++) {
    const step = steps[index]
    if (!step || !('expect' in step)) return undefined
    const isSeen = await seen(page, step)
      .count()
      .then((count) => count > 0)
      .catch((error) => messageOf(error))
    if (typeof isSeen === 'string') return { index, problem: isSeen }
    if (isSeen !== (step.hidden === true)) {
      const state = step.hidden ? "couldn't be seen" : 'could already be seen'
      const problem = `It ${state} before step ${action + 1}, so it can't show that this step did anything. Step ${action + 1} wasn't tried.`
      return { index, problem }
    }
  }
  return undefined
}

function seen(page: Page, { expect, text }: Expected): Locator {
  const element = locate(page, expect).filter({ visible: true })
  return text === undefined ? element : element.filter({ hasText: text })
}

/** Returns why it still doesn't hold after the time that a step gets. */
async function waitFor(page: Page, step: Expected): Promise<string | undefined> {
  try {
    await seen(page, step)
      .first()
      .waitFor({ state: step.hidden ? 'hidden' : 'visible' })
    return undefined
  } catch (error) {
    if (!isTimeout(error)) return messageOf(error)
  }
  if (step.hidden) return 'It can still be seen.'
  const isThere = step.text !== undefined && (await seen(page, { expect: step.expect }).count()) > 0
  return isThere ? "It can be seen, but it doesn't show this text." : "It can't be seen."
}

async function act(tab: GuardedTab, step: Exclude<Step, Expected>): Promise<Scrolled | undefined> {
  const { page } = tab
  if ('scroll' in step) {
    const { scroll } = step
    const settle = () => tab.settle()
    const scrolled = await scrollToEnd(page, settle, scroll === 'end' ? MOST_SCREENS : scroll)
    if (scrolled.stop === 'stuck') throw new Error("The page goes on, but it didn't move.")
    if (scrolled.stop === 'limit' && scroll === 'end') {
      const reason = `The page still went on after ${MOST_SCREENS} screens.`
      throw new Error(`${reason} Give a number of screens instead of 'end'.`)
    }
    return scrolled
  }
  if ('click' in step) await use(page, step.click, (element) => element.click())
  else if ('hover' in step) await use(page, step.hover, (element) => element.hover())
  else if ('fill' in step) await use(page, step.fill, (element) => element.fill(step.value))
  else if ('select' in step) await use(page, step.select, (element) => choose(element, step.option))
  else if (step.on) await use(page, step.on, (element) => element.press(step.press))
  else await page.keyboard.press(step.press)
  return undefined
}

async function choose(element: Locator, option: string): Promise<void> {
  await element.selectOption({ label: option }).catch(async (error) => {
    const texts = await element.locator('option').allTextContents()
    const has = texts.some((text) => text.replace(/\s+/g, ' ').trim() === option)
    if (!isTimeout(error) || texts.length === 0 || has) throw error
    throw new Error('It has no option with this text.')
  })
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
    throw new Error("It can be seen, but it couldn't be used. Something may be in front of it.")
  }
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError'
}
