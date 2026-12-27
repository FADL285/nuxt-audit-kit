import type { Reading } from '../checks/check.js'
import {
  isJudged,
  type MetricJudgement,
  type SkipReason,
  type WalkJudgement,
} from '../growth/judge.js'
import { METRICS, type Metric } from '../growth/settings.js'
import type { Window } from '../growth/window.js'
import type { CheckSummary } from '../results/files.js'

export interface ReportWalk {
  title: string
  /** Empty for a walk that the check didn't introduce. */
  about: string
  readings: Reading[]
  /** Missing when the check stopped before it could judge. */
  judgement: WalkJudgement | undefined
  /** Why there is nothing to show. */
  skipped: string | undefined
}

const SKIPPED: Record<SkipReason, string> = {
  'not-measured': 'Not measured, because the config has too few pages for it.',
  none: 'Skipped, because the config says the app has no such pages.',
}

/** The walks a check made, or should have made. Empty for a check that took no readings. */
export function walksOf({ walks, readings, details }: CheckSummary): ReportWalk[] {
  const labels = new Map(walks.map((label) => [label.name, label]))
  const others = [
    ...(details.walks ?? []),
    ...readings.map(({ walk }) => ({ name: walk, title: walk })),
  ]
  for (const { name, title } of others) {
    if (!labels.has(name)) labels.set(name, { name, title, about: '' })
  }
  return [...labels.values()].flatMap(({ name, title, about }) => {
    const own = readings.filter(({ walk }) => walk === name).sort((a, b) => a.round - b.round)
    const made = details.walks?.find((walk) => walk.name === name)
    if (own.length === 0 && !made) return []
    const isMade = made !== undefined && isJudged(made)
    return {
      title,
      about,
      readings: own,
      judgement: isMade ? made : undefined,
      skipped: made && !isMade ? SKIPPED[made.skipped] : undefined,
    }
  })
}

/** A leak can be plain although its readings are noisy, because the threshold rises with the noise. */
export function isNoisyLeak(metric: string, judged: MetricJudgement): boolean {
  const ceiling = Object.hasOwn(METRICS, metric) ? METRICS[metric as Metric].noiseCeiling : Infinity
  const noise = Math.max(judged.measured?.noise ?? 0, judged.confirmation?.noise ?? 0)
  return judged.result === 'fail' && noise > ceiling
}

export function windowsOf(judgement: WalkJudgement | undefined) {
  return Object.entries(judgement?.metrics ?? {}).flatMap(([metric, judged]) =>
    (['measured', 'confirmation'] as const).flatMap((phase) => {
      const window: Window | undefined = judged[phase]
      return window ? [{ metric, phase, window }] : []
    }),
  )
}
