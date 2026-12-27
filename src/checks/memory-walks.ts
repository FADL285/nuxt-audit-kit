import {
  type FreshWalk,
  judgeWalk,
  judgeWalks,
  type Readings,
  type WalkJudgement,
} from '../growth/judge.js'
import { METRICS, type Metric, ROUNDS } from '../growth/settings.js'
import type { CheckContext, Outcome, ReadingInput } from './check.js'

const FIRST_ROUNDS = ROUNDS.warmUp + ROUNDS.measured

/** Every round a walk could need, for the `workload` of a memory check. */
export const MEMORY_ROUNDS = FIRST_ROUNDS + ROUNDS.confirmation

type WalkName = ReadingInput['walk']

/** The measurement can't be trusted, so the check is `invalid`. */
export class BrokenWalk extends Error {}

/** What a memory check brings: the pages of its walks, and how to walk and measure them. */
export interface MemorySubject {
  /** The pages of each round. No fresh rounds means that the fresh walk can't be made. */
  rounds: Record<WalkName, readonly (readonly string[])[]>
  /** Makes a clean start for one walk. */
  open(name: WalkName): Promise<OpenWalk>
  /** Asked after both walks. True when pages were measured without all their content. */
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

/**
 * Makes both walks, judges them, and turns that into the check's result. Rejects when a walk breaks,
 * unless the repeat walk had already confirmed a leak.
 */
export async function measureMemory(
  { config, plan, record }: Pick<CheckContext, 'config' | 'plan' | 'record'>,
  { rounds, open, missedContent }: MemorySubject,
): Promise<Outcome> {
  const walk = async (name: WalkName): Promise<WalkJudgement> => {
    const readings: Partial<Record<Metric, (number | null)[]>> = {}
    const opened = await open(name)
    const run = async (from: number, to: number) => {
      for (let round = from; round <= to; round++) {
        await opened.visit(rounds[name][round - 1] ?? [])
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

  const repeat = await walk('repeat')
  const fresh: FreshWalk =
    rounds.fresh.length > 0
      ? await freshAfter(repeat, () => walk('fresh'))
      : config.noFreshPages
        ? 'none'
        : 'not-measured'
  const { result, reason } = judgeWalks(repeat, fresh)
  // What was left out may hide a leak, so the rest can't give a `pass` alone.
  const isIncomplete = plan.freshProblems.length > 0 || missedContent()
  return {
    result: result === 'pass' && isIncomplete ? 'warn' : result,
    reasons: [reason, ...plan.freshProblems],
    details: { walks: { repeat, fresh } },
  }
}

/**
 * Takes the fresh walk after the repeat walk. When it breaks, a leak that the repeat walk already
 * confirmed must stay found, so it then counts as an invalid walk. Otherwise the error goes on.
 */
async function freshAfter(
  repeat: WalkJudgement,
  takeFresh: () => Promise<WalkJudgement>,
): Promise<WalkJudgement> {
  try {
    return await takeFresh()
  } catch (error) {
    if (repeat.result !== 'fail') throw error
    const reason = error instanceof Error ? error.message : String(error)
    return { result: 'invalid', reason, metrics: {} }
  }
}

function phaseOf(round: number): ReadingInput['phase'] {
  if (round <= ROUNDS.warmUp) return 'warm-up'
  return round <= FIRST_ROUNDS ? 'measured' : 'confirmation'
}

function isMetric(name: string): name is Metric {
  return Object.hasOwn(METRICS, name)
}
