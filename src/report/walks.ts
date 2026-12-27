import type { Reading } from '../checks/check.js'
import type { MetricJudgement, WalkJudgement } from '../growth/judge.js'
import { METRICS, type Metric } from '../growth/settings.js'
import type { Window } from '../growth/window.js'
import type { CheckSummary } from '../results/files.js'

export interface ReportWalk {
  title: string
  about: string
  readings: Reading[]
  /** Missing when the check stopped before it could judge. */
  judgement: WalkJudgement | undefined
  /** Why there is nothing to show. */
  skipped: string | undefined
}

/** The walks a check made, or should have made. Empty for a check that took no readings. */
export function walksOf(check: CheckSummary): ReportWalk[] {
  const { walks } = check.details
  const readings = (walk: Reading['walk']) =>
    check.readings.filter((reading) => reading.walk === walk).sort((a, b) => a.round - b.round)
  const fresh = walks?.fresh
  const all: ReportWalk[] = [
    {
      title: 'Repeat walk',
      about: 'The same pages in every round.',
      readings: readings('repeat'),
      judgement: walks?.repeat,
      skipped: undefined,
    },
    {
      title: 'Fresh walk',
      about: 'New pages of the same types in every round.',
      readings: readings('fresh'),
      judgement: typeof fresh === 'object' ? fresh : undefined,
      skipped:
        fresh === 'not-measured'
          ? 'Not measured, because the config has too few pages for it.'
          : fresh === 'none'
            ? 'Skipped, because the config says the app has no such pages.'
            : undefined,
    },
  ]
  return all.filter((walk) => walk.readings.length > 0 || walk.judgement || walk.skipped)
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
