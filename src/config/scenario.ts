import { z } from 'zod'
import type { Find } from '../browser/find.js'
import { pagePath, shortName } from './text.js'

/** More screens than a visitor scrolls. A list that still goes on is probably endless. */
export const MOST_SCREENS = 50
/** `Escape`, `a` or `Control+Shift+K`: a key that has a name starts with a capital letter. */
const KEY = /^((Control|ControlOrMeta|Shift|Alt|Meta)\+)*(\S|[A-Z][A-Za-z0-9]+)$/
const SCROLL = `must be 'end' or a number of screens from 1 to ${MOST_SCREENS}`

/** One thing that a visitor does, or an `expect`, which shows that the step before it worked. */
export type Step =
  | { click: Find }
  | { fill: Find; value: string }
  | { select: Find; option: string }
  | { press: string; on?: Find }
  | { hover: Find }
  | { scroll: 'end' | number }
  | { expect: Find; text?: string; hidden?: boolean }

const STEPS = ['click', 'fill', 'select', 'press', 'hover', 'scroll', 'expect'] as const
const WAYS = ['role', 'label', 'testId', 'css'] as const

const filled = z.string().min(1, 'must not be empty')

const find = z
  .strictObject({
    role: z
      .string()
      .regex(/^[a-z]+$/, 'must be an ARIA role in small letters, such as button')
      .optional()
      .describe('The ARIA role, such as button or link. It needs a name beside it.'),
    name: filled.optional().describe('The whole accessible name, which is usually what it shows.'),
    label: filled.optional().describe('The whole label of a form field.'),
    testId: filled.optional().describe('The value of its data-testid attribute.'),
    css: filled.optional().describe('A CSS selector, for when nothing else works.'),
  })
  .meta(rules(WAYS, { role: ['name'], name: ['role'] }))
  .superRefine((value, context) => {
    checkRules(value, context, WAYS, { role: ['name'], name: ['role'] })
  })
  .transform((value) => value as Find)

/** Which field needs which other one. */
const STEP_NEEDS = {
  fill: ['value'],
  value: ['fill'],
  select: ['option'],
  option: ['select'],
  on: ['press'],
  text: ['expect'],
  hidden: ['expect'],
}

const step = z
  .strictObject({
    click: find.optional().describe('The element to click.'),
    fill: find.optional().describe('The field to fill in with `value`. It replaces what is there.'),
    value: z
      .string()
      .optional()
      .describe('The text for `fill`. It is saved with the results: no passwords, no real people.'),
    select: find.optional().describe('The select box to choose `option` in.'),
    option: filled.optional().describe('The option for `select`, as a visitor sees it.'),
    press: z
      .string()
      .regex(KEY, "must be a key such as 'Enter', 'Escape', 'a' or 'Control+A'")
      .optional()
      .describe('A key to press, such as Enter, Escape or Control+A.'),
    on: find.optional().describe('Where to `press`. Without it, the key goes to what has focus.'),
    hover: find.optional().describe('The element to move the mouse to.'),
    scroll: z
      .union([z.literal('end'), z.int().min(1, SCROLL).max(MOST_SCREENS, SCROLL)], SCROLL)
      .optional()
      .describe("'end' for the end of the page, or a number of screens to move down."),
    expect: find
      .optional()
      .describe('What has to be seen after the step before it, and not be seen until then.'),
    text: filled.optional().describe('A part of the text that the element for `expect` shows.'),
    hidden: z
      .boolean()
      .optional()
      .describe(
        'Set to true when `expect` means that the element can no longer be seen. With `text`: no longer with that text.',
      ),
  })
  .meta(rules(STEPS, STEP_NEEDS))
  .superRefine((value, context) => checkRules(value, context, STEPS, STEP_NEEDS))
  .transform((value) => value as Step)

export const scenario = z
  .strictObject({
    name: shortName.describe('A name for the results, such as open-menu.'),
    page: pagePath
      .regex(/^[^[\]]*$/, 'must be one exact page, without a [name]')
      .describe('The page it starts on, such as /en/contact.'),
    steps: z
      .array(step)
      .min(1, 'must have at least one step')
      .meta({
        description:
          'What a visitor does, in order. At least one `expect` has to show that it worked.',
        // The same as the checks below, for editors.
        contains: { required: ['expect'] },
        allOf: [{ prefixItems: [{ not: { required: ['expect'] } }] }],
      }),
  })
  .superRefine(({ steps }, context) => {
    if (steps[0] && 'expect' in steps[0]) {
      const message = 'must come after the step that it is about'
      context.addIssue({ code: 'custom', path: ['steps', 0, 'expect'], message })
    }
    if (steps.length > 0 && !steps.some((step) => 'expect' in step)) {
      const message = "must have at least one 'expect', which shows that the steps did something"
      context.addIssue({ code: 'custom', path: ['steps'], message })
    }
  })

export type Scenario = z.output<typeof scenario>

export const scenarioList = z.array(scenario).superRefine((scenarios, context) => {
  const names = scenarios.map(({ name }) => name)
  for (const [index, name] of names.entries()) {
    const first = names.indexOf(name)
    if (first === index) continue
    const message = `is already the name of scenarios[${first}]`
    context.addIssue({ code: 'custom', path: [index, 'name'], message })
  }
})

type Needs = Readonly<Record<string, readonly string[]>>

/** What `checkRules` looks for, for editors. A union would say no more than "Invalid input". */
function rules(kinds: readonly string[], needs: Needs) {
  return { oneOf: kinds.map((kind) => ({ required: [kind] })), dependentRequired: needs }
}

/** Exactly one of `kinds`, and what it needs beside it. */
function checkRules(
  value: object,
  context: z.RefinementCtx,
  kinds: readonly string[],
  needs: Needs,
): void {
  const has = (key: string) => Object.hasOwn(value, key)
  const report = (path: string[], message: string) =>
    context.addIssue({ code: 'custom', path, message })

  const found = kinds.filter(has)
  if (found.length !== 1) {
    const but = found.length > 1 ? `, but has ${found.join(' and ')}` : ''
    report([], `must have exactly one of ${kinds.join(', ')}${but}`)
    return
  }
  for (const [key, others] of Object.entries(needs)) {
    for (const other of others) {
      if (!has(key) || has(other)) continue
      if (kinds.includes(other)) report([key], `only goes with '${other}'`)
      else report([other], `is required by '${key}'`)
    }
  }
}
