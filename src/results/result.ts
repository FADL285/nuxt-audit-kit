/** From best to worst. `fail` outranks `invalid`: a leak that was found stays found. */
const RESULTS = ['pass', 'warn', 'invalid', 'fail'] as const

export type Result = (typeof RESULTS)[number]

/** TypeScript can't stop a check written in plain JavaScript from returning something else. */
export function isResult(value: unknown): value is Result {
  return RESULTS.includes(value as Result)
}

const EXIT_CODES: Record<Result, number> = { pass: 0, warn: 0, fail: 1, invalid: 2 }

/** For a mistake in the config or in how the command was called. */
export const USAGE_EXIT_CODE = 3

export function worstResult(results: readonly Result[]): Result {
  if (results.length === 0) throw new Error('There are no results to compare')
  return results.reduce((a, b) => (RESULTS.indexOf(b) > RESULTS.indexOf(a) ? b : a))
}

export function exitCodeFor(result: Result): number {
  return EXIT_CODES[result]
}
