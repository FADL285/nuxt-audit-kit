import type { Config } from '../config/load.js'
import type { NamedWalk } from '../growth/judge.js'
import type { PagePlan, PlanSettings } from '../pages/plan.js'
import type { Result } from '../results/result.js'
import type { RunningTarget, StartOptions } from '../target/start.js'
import type { Tool } from '../tools/tool.js'

/**
 * What a check has to provide. The runner owns the rest: config, results, exit codes, Ctrl+C and
 * noticing that the machine slept. To add a check, give it a folder here and add it to `index.ts`.
 */
export interface Check {
  /** Also the name of its command. */
  readonly name: string
  /** One line for the help. */
  readonly summary: string
  /** Tools from `src/tools`. The runner tries them first, and a missing one makes it `invalid`. */
  readonly tools: readonly Tool[]
  /** True when it can't work with the address of an app that is already running. */
  readonly needsBuiltOutput: boolean
  /** What a `pass` can't promise, in plain sentences for the report. */
  readonly limits: readonly string[]
  /** Which list of `allowedHosts` in the config the app's server gets during this check. */
  readonly allowedHosts: keyof Config['allowedHosts']
  readonly workload: Workload
  /**
   * The walks it makes, in order. The report needs them also when the check doesn't finish. A walk
   * that isn't listed is shown under its name.
   */
  walks?(config: Config): readonly WalkLabel[]
  /** Throwing, or rejecting, makes the check `invalid` with the error's message as the reason. */
  measure(context: CheckContext): Promise<Outcome>
}

/** How the report introduces a walk. */
export interface WalkLabel {
  /** Unique in its check. Its readings carry it. */
  name: string
  title: string
  /** One sentence on what its rounds do. */
  about: string
}

/** How much a check asks of the app. The runner plans the pages from it and tells the developer. */
export interface Workload extends PlanSettings {
  /** How many requests are open at the same time. */
  readonly concurrency: number
}

export interface CheckContext {
  readonly config: Config
  readonly plan: PagePlan
  /**
   * Comes back when the app answers. Each call starts a new server process, except when the target
   * is an address. The runner stops them all when the check ends, and makes the check `invalid` if
   * one ends early or tries to reach a host that isn't allowed. None of that is possible for an
   * app at an address: it is only asked once whether it answers.
   */
  startTarget(options?: StartOptions): Promise<RunningTarget>
  /** Aborts when the run must end early. Clean up and return soon: the runner waits 5 seconds. */
  readonly signal: AbortSignal
  /**
   * Saves one reading. Readings are kept even when the check doesn't finish. Throws when the run has
   * to end, so that a walk with a problem is never judged.
   */
  record(reading: ReadingInput): void
}

export interface Outcome {
  result: Result
  /** Plain sentences for the developer, most important first. */
  reasons: string[]
  details?: CheckDetails
}

/** The numbers behind the result. Must be JSON. The report shows the parts named here. */
export interface CheckDetails {
  /** From the growth rule, for a check that judges memory. In the order they were made. */
  walks?: NamedWalk[]
  /** Hosts the browser tried to reach and couldn't, as `host:port`. The runner adds the server's. */
  blockedHosts?: string[]
  /** Remote hosts the browser did reach, as `host:port`. The runner adds the server's. */
  remoteHosts?: string[]
  /** Anything else is saved for agents, in the check's own shape. */
  [name: string]: unknown
}

interface ReadingPosition {
  /** The name of the walk. */
  walk: string
  phase: 'warm-up' | 'measured' | 'confirmation'
  /** Counts from 1 across the whole walk. */
  round: number
}

export interface ReadingInput extends ReadingPosition {
  /** By metric name. Pass `undefined` or `null` for a value that couldn't be read. */
  values: Record<string, number | null | undefined>
}

export interface Reading extends ReadingPosition {
  /** `null` means the value is missing. It is never replaced by zero. */
  values: Record<string, number | null>
}
