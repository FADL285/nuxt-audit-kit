import type { Config } from '../config/load.js'
import {
  isJudged,
  judgeWalk,
  judgeWalks,
  type NamedWalk,
  type Readings,
  type SkipReason,
  type WalkJudgement,
} from '../growth/judge.js'
import { METRICS, type Metric, ROUNDS } from '../growth/settings.js'
import type { PagePlan } from '../pages/plan.js'
import type { CheckContext, Outcome, ReadingInput, WalkLabel } from './check.js'

const FIRST_ROUNDS = ROUNDS.warmUp + ROUNDS.measured

/** Every round a walk could need, for the `workload` of a memory check. */
export const MEMORY_ROUNDS = FIRST_ROUNDS + ROUNDS.confirmation

/** The measurement can't be trusted, so the check is `invalid`. */
export class BrokenWalk extends Error {}

type Rounds = readonly (readonly string[])[]

export interface PlannedWalk<Name extends string = string> {
  name: Name
  title: string
  /** The pages of each round, or why the walk isn't made. */
  rounds: Rounds | SkipReason
}

/** What a memory check brings: its walks, and how to make and measure them. */
export interface MemorySubject<Name extends string = string> {
  /** Made one after another, in this order. */
  walks: readonly PlannedWalk<Name>[]
  /** Sentences on what the walks leave out. They are added to the reasons, and cap at `warn`. */
  leftOut?: readonly string[]
  /** Makes a clean start for one walk. */
  open(name: Name): Promise<OpenWalk>
  /** Asked after all walks. True when pages were measured without all their content. */
  missedContent(): boolean
}

export interface OpenWalk {
  /** Opens the pages of one round. Throws when one of them didn't really open. */
  visit(pages: readonly string[]): Promise<void>
  /** Reads the memory at the end of a round. */
  read(): Promise<MemoryValues>
  /** Always called, also after an error. */
  close(): Promise<void> | void
}

export interface MemoryValues {
  /** Those in `METRICS` are judged, and any others are only saved. A lost one is `null`. */
  values: Record<string, number | null>
  /** Why the values can't be trusted. They are saved, and the walk ends. */
  problem?: string
}

type PageWalk = 'repeat' | 'fresh'

const PAGE_WALKS = [
  { name: 'repeat', title: 'Repeat walk', about: 'The same pages in every round.' },
  { name: 'fresh', title: 'Fresh walk', about: 'New pages of the same types in every round.' },
] as const satisfies readonly WalkLabel[]

/** For `walks` of a check that uses `planPageWalks`. */
export const pageWalkLabels = (): readonly WalkLabel[] => PAGE_WALKS

/** The two walks of a check that visits the pages in the config. No fresh rounds: none are planned. */
export function planPageWalks(
  { config, plan }: { config: Pick<Config, 'noFreshPages'>; plan: Pick<PagePlan, 'freshProblems'> },
  { repeat, fresh }: Record<PageWalk, Rounds>,
): Pick<MemorySubject<PageWalk>, 'walks' | 'leftOut'> {
  const rounds = {
    repeat,
    fresh: fresh.length > 0 ? fresh : config.noFreshPages ? 'none' : 'not-measured',
  } as const
  return {
    walks: PAGE_WALKS.map(({ name, title }) => ({ name, title, rounds: rounds[name] })),
    leftOut: plan.freshProblems,
  }
}

/**
 * Makes the walks, judges them, and turns that into the check's result. Rejects when a walk breaks,
 * unless an earlier walk had already confirmed a leak. That leak must stay found, so the broken walk
 * and the ones after it then count as invalid.
 */
export async function measureMemory<Name extends string>(
  { record }: Pick<CheckContext, 'record'>,
  { walks, leftOut = [], open, missedContent }: MemorySubject<Name>,
): Promise<Outcome> {
  const make = async (name: Name, rounds: Rounds): Promise<WalkJudgement> => {
    const readings: Partial<Record<Metric, (number | null)[]>> = {}
    const opened = await open(name)
    const run = async (from: number, to: number) => {
      for (let round = from; round <= to; round++) {
        await opened.visit(rounds[round - 1] ?? [])
        const { values, problem } = await opened.read()
        // Throws when the check has to end, which can also be why the reading has a problem.
        record({ walk: name, phase: phaseOf(round), round, values })
        if (problem !== undefined) throw new BrokenWalk(problem)
        for (const [metric, value] of Object.entries(values)) {
          if (!isMetric(metric)) continue
          readings[metric] ??= []
          readings[metric].push(value)
        }
      }
      return judgeWalk(readings satisfies Readings)
    }
    try {
      const first = await run(1, FIRST_ROUNDS)
      return first.result === null ? await run(FIRST_ROUNDS + 1, MEMORY_ROUNDS) : first
    } finally {
      await opened.close()
    }
  }

  const made: NamedWalk[] = []
  let isBroken = false
  for (const { name, title, rounds } of walks) {
    if (typeof rounds === 'string') {
      made.push({ name, title, skipped: rounds })
    } else if (isBroken) {
      const reason = 'Not measured, because a walk before it broke.'
      made.push({ name, title, result: 'invalid', reason, metrics: {} })
    } else {
      try {
        made.push({ name, title, ...(await make(name, rounds)) })
      } catch (error) {
        if (!made.some((walk) => isJudged(walk) && walk.result === 'fail')) throw error
        const reason = error instanceof Error ? error.message : String(error)
        made.push({ name, title, result: 'invalid', reason, metrics: {} })
        isBroken = true
      }
    }
  }

  const { result, reason } = judgeWalks(made)
  // What was left out may hide a leak, so the rest can't give a `pass` alone.
  const isIncomplete = leftOut.length > 0 || missedContent()
  return {
    result: result === 'pass' && isIncomplete ? 'warn' : result,
    reasons: [reason, ...leftOut],
    details: { walks: made },
  }
}

function phaseOf(round: number): ReadingInput['phase'] {
  if (round <= ROUNDS.warmUp) return 'warm-up'
  return round <= FIRST_ROUNDS ? 'measured' : 'confirmation'
}

function isMetric(name: string): name is Metric {
  return Object.hasOwn(METRICS, name)
}
