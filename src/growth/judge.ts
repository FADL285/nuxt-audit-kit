import { type Result, worstResult } from '../results/result.js'
import { METRICS, type Metric, ROUNDS } from './settings.js'
import { measureWindow, type Window } from './window.js'

/** Every reading of a walk in order, warm-up included. A missing reading is `null`, never zero. */
export type Readings = Partial<Record<Metric, readonly (number | null)[]>>

export interface Judgement<R = Result> {
  result: R
  reason: string
}

/** A `null` result means it can't be decided until the confirmation window has run. */
export interface MetricJudgement extends Judgement<Result | null> {
  measured?: Window
  confirmation?: Window
}

export interface WalkJudgement extends Judgement<Result | null> {
  metrics: Partial<Record<Metric, MetricJudgement>>
}

/** `not-measured`: too few fresh pages. `none`: the config says the app has no fresh pages. */
export type SkipReason = 'not-measured' | 'none'

/** What came of one walk of a check. */
export type NamedWalk = {
  /** The same as `walk` in its readings. */
  name: string
  /** What people read. */
  title: string
} & (WalkJudgement | { skipped: SkipReason })

export type JudgedWalk = Exclude<NamedWalk, { skipped: SkipReason }>

export function isJudged(walk: NamedWalk): walk is JudgedWalk {
  return !('skipped' in walk)
}

/**
 * Judges one walk. Call it after the measured rounds. If the result is `null`, run the
 * confirmation rounds and call it again with all the readings, old and new.
 */
export function judgeWalk(readings: Readings): WalkJudgement {
  const taken = Object.entries(readings) as [Metric, readonly (number | null)[]][]
  if (taken.length === 0)
    return { result: 'invalid', reason: 'No readings were taken.', metrics: {} }

  // Metrics are read together, so one with fewer readings than the others has lost some.
  const rounds = Math.max(...taken.map(([, values]) => values.length))
  const judged = taken.map(
    ([metric, values]) => [metric, judgeMetric(metric, values, rounds)] as const,
  )
  const metrics = Object.fromEntries(judged)

  const result = worstMetric(judged.map(([, metric]) => metric))
  const reason = judged
    .filter(([, metric]) => metric.result === result)
    .map(([, metric]) => metric.reason)
    .join(' ')
  return { result, reason, metrics }
}

/** Combines the walks of a memory check. The worst one decides. */
export function judgeWalks(walks: readonly NamedWalk[]): Judgement {
  const finished = walks.map(finish)
  return {
    result: worstResult(finished.map((walk) => walk.result)),
    reason: finished.map((walk) => walk.reason).join(' '),
  }
}

function worstMetric(metrics: readonly MetricJudgement[]): Result | null {
  // A metric without a window lost readings, so the run is broken and nothing in it counts.
  if (metrics.some((metric) => !metric.measured)) return 'invalid'
  // Only growth in the first window can end as a fail, which is worse than any invalid metric.
  if (metrics.some((metric) => metric.result === null && metric.measured?.shape === 'grown')) {
    return null
  }
  const results = metrics.map((metric) => metric.result)
  if (results.includes(null) && !results.includes('invalid')) return null
  return worstResult(results.filter((result) => result !== null))
}

function judgeMetric(
  metric: Metric,
  values: readonly (number | null)[],
  rounds: number,
): MetricJudgement {
  const { label, floor, noiseCeiling } = METRICS[metric]
  const firstEnd = ROUNDS.warmUp + ROUNDS.measured
  const confirmationEnd = firstEnd + ROUNDS.confirmation

  // `every` skips rounds that were never written, so turn them into `undefined` first.
  const dense = Array.from(values)
  const complete = values.length === rounds && (rounds === firstEnd || rounds === confirmationEnd)
  if (!complete || !dense.every(isReading)) {
    return {
      result: 'invalid',
      reason: `${label}: some readings are missing or not valid numbers.`,
    }
  }

  const measured = measureWindow(dense.slice(ROUNDS.warmUp, firstEnd), floor)
  const windows: Pick<MetricJudgement, 'measured' | 'confirmation'> = { measured }
  if (rounds === confirmationEnd) {
    windows.confirmation = measureWindow(dense.slice(firstEnd), floor)
  }

  const { confirmation } = windows
  const noisy = Math.max(measured.noise, confirmation?.noise ?? 0) > noiseCeiling
  // Growth already beat a threshold that rises with the noise, so noise alone doesn't discard it.
  const mayBeLeak =
    measured.shape === 'grown' && (confirmation === undefined || confirmation.shape === 'grown')
  const { result, reason } =
    noisy && !mayBeLeak
      ? ({ result: 'invalid', reason: 'the readings were too noisy to judge.' } as const)
      : judgeShapes(measured.shape, confirmation?.shape)
  return { result, reason: `${label}: ${reason}`, ...windows }
}

function judgeShapes(
  first: Window['shape'],
  second: Window['shape'] | undefined,
): Judgement<Result | null> {
  if (first === 'flat') {
    // The confirmation window ran for another metric, so it doesn't change this result.
    return second === undefined || second === 'flat'
      ? { result: 'pass', reason: 'no growth.' }
      : {
          result: 'pass',
          reason:
            'no growth in the measured rounds. It rose in the confirmation rounds, which ran because of another metric.',
        }
  }
  if (second === undefined) {
    return { result: null, reason: 'possible growth, so confirmation rounds are needed.' }
  }
  if (second === 'flat') {
    return {
      result: 'pass',
      reason: 'it rose at first, then stopped, as a cache does when it fills.',
    }
  }
  if (first === 'grown' && second === 'grown') {
    return { result: 'fail', reason: 'it grew, and kept growing in the confirmation rounds.' }
  }
  return { result: 'warn', reason: 'it may be growing, but the readings are borderline.' }
}

function finish(walk: NamedWalk): Judgement {
  const { title } = walk
  if (!isJudged(walk)) {
    return walk.skipped === 'none'
      ? {
          result: 'pass',
          reason: `${title}: skipped, because the config says the app has no fresh pages.`,
        }
      : {
          result: 'warn',
          reason: `${title}: not measured, because there were too few fresh pages.`,
        }
  }
  return walk.result === null
    ? { result: 'invalid', reason: `${title}: stopped before the confirmation rounds.` }
    : { result: walk.result, reason: `${title}: ${walk.reason}` }
}

function isReading(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}
