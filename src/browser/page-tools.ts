import type { Page } from 'playwright-core'
import { type GuardedTab, messageOf } from './guarded-page.js'

/** Everything in it is what the page says, and none of it is checked. */
export type PageTool = Awaited<ReturnType<Page['webmcp']['tools']>>[number]

export interface ToolCall {
  name: string
  input: object
}

export type ToolOutcome = { name: string } & (
  | { kind: 'missing' }
  /** `undefined` when the tool answered without a value. */
  | { kind: 'answered'; answer: unknown }
  | { kind: 'failed'; reason: string }
)

/** Only those of the page itself, not of embedded pages. Also empty when the page may not offer any. */
export async function listTools(page: Page): Promise<PageTool[]> {
  try {
    return await page.webmcp.tools()
  } catch (error) {
    // A page can turn WebMCP off for itself, and is then one without tools.
    if (String(error).includes('NotAllowedError')) return []
    throw error
  }
}

/**
 * Calls a tool and waits for what it started. The page may be another one afterwards. Throws when it
 * led out of the app, to its error page or to a page in `skip`.
 */
export async function callTool(tab: GuardedTab, call: ToolCall): Promise<ToolOutcome> {
  const { page } = tab
  const { name, input } = call
  const tools = await listTools(page)
  if (!tools.some((tool) => tool.name === name)) return { name, kind: 'missing' }
  const outcome = await page.webmcp.callTool(name, input).then(
    (answer) => ({ kind: 'answered' as const, answer: answer as unknown }),
    (error) => ({ kind: 'failed' as const, reason: messageOf(error) }),
  )
  await checkAfterTool(tab, name)
  return { name, ...outcome }
}

/**
 * Again after what follows the call, because a tool can also lead away a moment after its answer.
 * Returns true when there is a new document.
 */
export async function checkAfterTool(tab: GuardedTab, name: string): Promise<boolean> {
  await tab.settle()
  return tab.check('It').catch((error) => {
    throw new Error(`The tool ${name} was called. ${messageOf(error)}`)
  })
}
