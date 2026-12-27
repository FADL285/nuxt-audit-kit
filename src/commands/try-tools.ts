import type { PageTool, ToolOutcome } from '../browser/page-tools.js'
import { cleanAddress, cleanMessage, hideEnvValues } from '../runner/hide-env-values.js'

/** A page with more of these is not one that an agent can use either. */
const MOST_TOOLS = 50
const LONGEST_DATA = 4000

/** Lists what a page's tools say about themselves. */
export function describeTools(tools: PageTool[], secrets: readonly string[]): string[] {
  if (tools.length === 0) return []
  const lines = ['', 'Tools that the page offers through WebMCP. Call one with --tool:']
  for (const { name, description, inputSchema, annotations } of tools.slice(0, MOST_TOOLS)) {
    const claims = [
      annotations?.readOnly && 'says that it only reads',
      annotations?.consequential && 'says that it does something with consequences',
      annotations?.untrustedContent && 'says that its answer can hold text from others',
    ].filter(Boolean)
    lines.push(`  ${quoteData(name, secrets)}${claims.length > 0 ? `  ${claims.join(', ')}` : ''}`)
    if (description) lines.push(`    ${quoteData(description, secrets)}`)
    if (inputSchema !== undefined) lines.push(`    input: ${quoteData(inputSchema, secrets)}`)
  }
  const left = tools.length - MOST_TOOLS
  if (left > 0) lines.push(`  ${left} more were left out, because the page has so many.`)
  return lines
}

export function describeOutcome(
  outcome: ToolOutcome,
  movedTo: string | undefined,
  secrets: readonly string[],
): string {
  const name = quoteData(outcome.name, secrets)
  if (outcome.kind === 'missing') return `The page has no tool ${name}, so none was called.`
  const address = movedTo && cleanAddress(movedTo, secrets)
  const moved = address ? ` It led to ${quoteData(address, secrets)}.` : ''
  const after = `${moved} What follows is the page after that.`
  if (outcome.kind === 'failed') {
    const { reason } = outcome
    const hint = reason.startsWith('Timeout')
      ? ' It may be waiting for a visitor to send a form.'
      : ''
    return `Called the tool ${name}, which didn't work: ${quoteData(cleanMessage(reason, secrets), secrets)}.${hint}${after}`
  }
  const { answer } = outcome
  const said =
    answer === undefined
      ? 'finished without an answer.'
      : `answered: ${quoteData(answer, secrets)}.`
  return `Called the tool ${name}, which ${said}${after}`
}

/**
 * Writes data from the page as one line of JSON, so that all of its text stays in quotes. Characters
 * that can't be seen are escaped, because they could hide or reorder text.
 */
function quoteData(data: unknown, secrets: readonly string[]): string {
  // A number can be a secret too. Its name then takes its place as text, so that this stays JSON.
  const text = JSON.stringify(data, (_, value) => {
    const hidden = typeof value === 'number' ? hideEnvValues(String(value), secrets) : ''
    return typeof value === 'number' && hidden !== String(value) ? hidden : value
  })
  // Again at the end, for object keys that are plain words.
  const hidden = hideEnvValues(JSON.stringify(hideEnvValues(JSON.parse(text), secrets)), secrets)
  const cut = hidden.length > LONGEST_DATA ? `${hidden.slice(0, LONGEST_DATA)}…` : hidden
  const shown = isJson(cut) ? cut : JSON.stringify(cut)
  return shown.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (character) =>
    character
      .split('')
      .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
      .join(''),
  )
}

/** Text that was cut is not, nor one where a hidden value took a part of an escape with it. */
function isJson(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}
