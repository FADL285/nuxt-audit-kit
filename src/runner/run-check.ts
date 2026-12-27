import type { Check, Outcome, Reading } from '../checks/check.js'
import type { Config } from '../config/load.js'
import { isJudged, judgeWalks } from '../growth/judge.js'
import type { PagePlan } from '../pages/plan.js'
import type { CheckSummary } from '../results/files.js'
import { isResult } from '../results/result.js'
import { type RemoteHosts, TargetStarter } from '../target/start.js'
import { watchClock } from './clock.js'
import { hideEnvValues, secretNames } from './hide-env-values.js'

const GRACE_MS = 5000

/** Runs one check, and always comes back with a result. */
export async function runCheck(
  check: Check,
  plan: PagePlan,
  config: Config,
  interrupted: AbortSignal,
): Promise<{ summary: CheckSummary; abandoned: boolean }> {
  const startedAt = new Date()
  const start = performance.now()
  const readings: Reading[] = []

  // The first reason to stop is the one reported.
  const stopper = new AbortController()
  const { signal } = stopper
  let stopReason: string | undefined
  const stop = (reason: string) => {
    stopReason ??= reason
    stopper.abort(reason)
  }
  let targetProblem: string | undefined
  /** The walk in which an app ended, when Node heard of it only after the last reading there. */
  let endedIn: string | undefined
  const onTargetProblem = (reason: string) => {
    targetProblem ??= reason
    stopper.abort(reason)
  }
  const onInterrupt = () => stop('The run was stopped before this check finished.')
  // An error thrown from an event or a timer doesn't reach the check's promise.
  const onCrash = (error: unknown) => stop(messageOf(error))

  interrupted.addEventListener('abort', onInterrupt)
  process.on('uncaughtException', onCrash)
  const clock = watchClock((seconds) =>
    stop(`The clock jumped ${seconds} seconds, so the machine probably slept during this check.`),
  )

  const targets = new TargetStarter({
    config,
    list: check.allowedHosts,
    signal,
    onProblem: onTargetProblem,
  })

  let outcome: Outcome | 'abandoned'
  let remoteHosts: RemoteHosts | null = null
  try {
    const work = (async () => {
      const missing = await missingTools(check)
      if (missing.length > 0) return { result: 'invalid', reasons: missing } satisfies Outcome
      // A check only hears about a stop that comes after it started.
      signal.throwIfAborted()
      return check.measure({
        config,
        plan,
        signal,
        startTarget: (options) => targets.start(options),
        record: ({ walk, phase, round, values }) => {
          readings.push({ walk, phase, round, values: markMissing(values) })
          targets.checkNow()
          signal.throwIfAborted()
          const apps = targets.answeredApps()
          afterPendingEvents(() => {
            // Once the next walk has a reading, the end counts for that walk.
            if (readings.at(-1)?.walk !== walk) return
            if (apps.some((app) => app.hasEnded())) endedIn ??= walk
          })
        },
      })
    })()
    outcome = await Promise.race([work, abandonedAfterGrace(signal)])
  } catch (error) {
    outcome = invalid(messageOf(error))
  } finally {
    try {
      remoteHosts = await targets.stopAll()
    } catch (error) {
      stop(messageOf(error))
    }
    clock.stop()
    process.off('uncaughtException', onCrash)
    interrupted.removeEventListener('abort', onInterrupt)
  }

  const abandoned = outcome === 'abandoned'
  let final = outcome === 'abandoned' || signal.aborted ? invalid(String(signal.reason)) : outcome
  if (outcome !== 'abandoned' && targetProblem && !stopReason) {
    final = keepEarlierLeak(outcome, targetProblem, endedIn) ?? final
  }
  const secrets = secretNames(config)
  const { result, reasons, details } = readyToSave(final, secrets)
  return {
    abandoned,
    summary: {
      name: check.name,
      result,
      reasons,
      startedAt: startedAt.toISOString(),
      durationMs: Math.round(performance.now() - start),
      walks: hideEnvValues(check.walks?.(config) ?? [], secrets),
      // Hidden here too, or a reading would no longer match its walk in the lists of walks.
      readings: readings.map((reading) => ({
        ...reading,
        walk: hideEnvValues(reading.walk, secrets),
      })),
      limits: check.limits,
      remoteHosts,
      details,
    },
  }
}

async function missingTools(check: Check): Promise<string[]> {
  const reasons: string[] = []
  for (const tool of check.tools) {
    const state = await tool.find()
    if (!state.found) reasons.push(`${tool.name}: ${state.problem}. ${state.fix}`)
  }
  return reasons
}

export function notRun(check: Check, config: Config, reason: string): CheckSummary {
  return {
    name: check.name,
    ...invalid(reason),
    startedAt: new Date().toISOString(),
    durationMs: 0,
    walks: hideEnvValues(check.walks?.(config) ?? [], secretNames(config)),
    readings: [],
    limits: check.limits,
    remoteHosts: 'url' in config.target ? null : { used: [], blocked: [] },
    details: {},
  }
}

/**
 * A leak stays found when the app breaks in a later walk. That is the last one that was made, unless
 * `endedIn` names an earlier one: in any other, the next reading would have thrown.
 */
function keepEarlierLeak(
  outcome: Outcome | undefined,
  problem: string,
  endedIn: string | undefined,
): Outcome | undefined {
  const walks = outcome?.details?.walks
  if (!Array.isArray(outcome?.reasons) || !Array.isArray(walks)) return undefined
  const judged = walks.filter(isJudged)
  const broken = judged.find(({ name }) => name === endedIn) ?? judged.at(-1)
  if (!broken) return undefined
  const earlier = judged.slice(0, judged.indexOf(broken))
  if (!earlier.some(({ result }) => result === 'fail')) return undefined

  const [first = '', ...others] = outcome.reasons
  if (broken.result === 'invalid') {
    const isKnown = first.includes(problem)
    return isKnown ? outcome : { ...outcome, reasons: [first, ...others, problem] }
  }
  // The problem was noticed only when the walk had ended, so its judgement can't stay either.
  const corrected = walks.map((walk) =>
    walk === broken
      ? { ...broken, result: 'invalid' as const, reason: problem, metrics: {} }
      : walk,
  )
  return {
    result: 'fail',
    reasons: [judgeWalks(corrected).reason, ...others],
    details: { ...outcome.details, walks: corrected },
  }
}

function invalid(reason: string): Outcome {
  return { result: 'invalid', reasons: [reason] }
}

/** An outcome that would break the results files only costs this check its result. */
function readyToSave(outcome: Outcome, env: readonly string[]): Required<Outcome> {
  const broken = (reason: string) => ({ ...invalid(reason), details: {} })
  if (!isResult(outcome?.result)) return broken('The check returned no result, or an unknown one.')
  if (!Array.isArray(outcome.reasons)) return broken('The check returned no list of reasons.')
  const { result, reasons, details = {} } = outcome
  try {
    return { result, ...hideEnvValues({ reasons, details }, env) }
  } catch {
    return broken("The check returned details that can't be saved as JSON.")
  }
}

/**
 * An app that ended while the check kept Node busy is only reported once Node looks for events
 * again. The first callback can still come before that, and the second one can't.
 */
function afterPendingEvents(look: () => void): void {
  setImmediate(() => setImmediate(look))
}

function messageOf(error: unknown): string {
  return (error instanceof Error && error.message) || String(error)
}

/** JSON drops `undefined` and has no NaN, so both are written as missing. */
function markMissing(values: Record<string, number | null | undefined>) {
  return Object.fromEntries(
    Object.entries(values).map(([k, v]) => [k, Number.isFinite(v) ? (v as number) : null]),
  )
}

/** Gives a stopped check time to clean up, and then stops waiting for it. */
function abandonedAfterGrace(signal: AbortSignal): Promise<'abandoned'> {
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => {
      setTimeout(resolve, GRACE_MS, 'abandoned').unref()
    })
  })
}
