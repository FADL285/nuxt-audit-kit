import {
  isJudged,
  type JudgedWalk,
  type MetricJudgement,
  type WalkJudgement,
} from '../growth/judge.js'
import type { Metric } from '../growth/settings.js'
import type { CheckSummary } from '../results/files.js'
import type { Result } from '../results/result.js'
import { hostsOf } from './hosts.js'

export const HEADLINES: Record<Result, string> = {
  pass: 'No problem found',
  warn: 'Not proven either way',
  fail: 'Problem found',
  invalid: "The measurement can't be trusted",
}

export const MEANINGS: Record<Result, string> = {
  pass: 'The check finished and found no problem in what it measured.',
  warn: "There may be a problem, but the evidence isn't strong enough to say so, or part of the check wasn't measured.",
  fail: 'The check found a problem, and confirmed it.',
  invalid:
    'Something went wrong with the measurement. It says nothing about the app, good or bad. Fix the cause and run it again.',
}

/** What to change before the next run. These are about the measurement, not about the app. */
export function fixesFor(check: CheckSummary): string[] {
  const { walks } = check.details
  const { blocked } = hostsOf(check)
  const metrics = judgedWalks(check).flatMap(({ metrics }) => Object.values(metrics))
  const invalid = metrics.filter(({ result }) => result === 'invalid')
  const reasons = check.reasons.join('\n')
  const fixes: string[] = []

  if (/^The clock jumped/m.test(reasons)) {
    fixes.push('Keep the machine awake during the run, and plug a laptop in.')
  }
  if (/^The run was stopped|^Not run, because the run was stopped/m.test(reasons)) {
    fixes.push('Let the run finish without stopping it.')
  } else if (/^Not run, because/m.test(reasons)) {
    fixes.push('Fix what went wrong in the check before this one, or run this one alone.')
  }
  // The rule leaves the windows out only when it had no complete set of readings.
  if (invalid.some(({ measured }) => measured)) {
    fixes.push('Close other heavy programs, so the readings are less noisy.')
  }
  if (invalid.some(({ measured, confirmation }) => measured?.shape === 'grown' && confirmation)) {
    fixes.push(
      "One big jump, or a large cache that fills, can also look like noise. If the chart shows the same step again, quieting the machine won't help: look at what the app loads there.",
    )
  }
  if (invalid.some(({ measured }) => !measured)) {
    fixes.push(
      'Some readings are missing. Check that the app stayed up and answered during the run.',
    )
  }
  // A blocked request can be the reason for either result.
  if ((check.result === 'invalid' || check.result === 'warn') && blocked.length > 0) {
    // A host known only from a variable is saved as [NAME], which means nothing in the config.
    const [variable] = /\[[A-Za-z_]\w*\]/.exec(blocked.join()) ?? []
    fixes.push(
      `If the app needs ${blocked.join(', ')}, add it to this check's list in allowedHosts. ${variable ? `Write the real host there, not ${variable}. ` : ''}Otherwise turn off what calls it.`,
    )
  }
  if (walks?.some((walk) => !isJudged(walk) && walk.skipped === 'not-measured')) {
    fixes.push(
      'Add more parameter values to the routes in the config. If the app really has no such pages, set noFreshPages to true.',
    )
  }
  if (check.result === 'invalid' && fixes.length === 0) {
    fixes.push('Fix the cause named above.')
  }
  return fixes
}

/** Leads from fixed rules. Each one is a possibility, and the page says so. */
export function suggestionsFor(check: CheckSummary): string[] {
  const { walks } = check.details
  if (!walks) return []
  // The numbers of an invalid walk can't be trusted, so they give no leads.
  const suspects = judgedWalks(check).filter(isSuspect)
  const grew = (metric: Metric) => suspects.some(({ metrics }) => isSuspect(metrics[metric]))
  // Only the browser check counts these.
  const inBrowser = judgedWalks(check).some(({ metrics }) => metrics.domNodes)
  const suggestions: string[] = []

  // Only the checks that visit pages make both of these.
  const [repeat, fresh] = ['repeat', 'fresh'].map((name) => walks.find((w) => w.name === name))
  const both = repeat && fresh && isJudged(repeat)
  if (both && isJudged(fresh) && isSuspect(fresh) && repeat.result === 'pass') {
    suggestions.push(
      'Only new pages made it grow, so something may be kept once per page. Look for caches or stores keyed by address, id or slug, and give them a size limit.',
    )
  } else if (both && isSuspect(repeat)) {
    suggestions.push(
      'The same pages made it grow, so something may be added on every visit. Look for lists, maps or subscriptions that are added to and never cleared.',
    )
  }
  if (grew('eventListeners')) {
    suggestions.push(
      'Event listeners grew. A component may add one on window or document, or start an observer, without removing it in onBeforeUnmount.',
    )
  }
  if (grew('domNodes')) {
    suggestions.push(
      'DOM nodes grew. Something may still point at elements of pages that were left, such as a listener, a timer or a third-party widget that was never destroyed.',
    )
  }
  if (inBrowser && grew('jsHeap') && !grew('domNodes') && !grew('eventListeners')) {
    suggestions.push(
      'The heap grew without DOM nodes or listeners, so it may be plain data. Look at stores, useState keys and data kept after a page is left.',
    )
  }
  if (!inBrowser && grew('jsHeap')) {
    suggestions.push(
      'On the server, variables outside a function live as long as the process. Look for ones in plugins, composables and server routes that collect something per request.',
    )
  }
  if (grew('external')) {
    suggestions.push(
      'External memory grew, which is mostly buffers. Look for responses that are never read to the end, and for files or images kept in memory.',
    )
  }
  if (check.result === 'pass' && judgedWalks(check).some(roseThenStopped)) {
    suggestions.push(
      'Memory rose and then stopped, as a cache does when it fills. Check that the cache has a size limit.',
    )
  }
  if (check.result === 'warn' && suggestions.length > 0) {
    suggestions.push('Run it again on a quiet machine. A real leak should show up again.')
  }
  return suggestions
}

function judgedWalks({ details: { walks } }: CheckSummary): JudgedWalk[] {
  return (walks ?? []).filter(isJudged)
}

function isSuspect(judged: { result: Result | null } | undefined): boolean {
  return judged?.result === 'fail' || judged?.result === 'warn'
}

function roseThenStopped({ metrics }: WalkJudgement): boolean {
  return Object.values(metrics).some(
    ({ measured, confirmation }: MetricJudgement) =>
      measured !== undefined && measured.shape !== 'flat' && confirmation?.shape === 'flat',
  )
}
