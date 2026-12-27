import { judgeWalks } from '../../growth/judge.js'
import { GROWTH_LIMITS } from '../../growth/limits.js'
import { ROUNDS } from '../../growth/settings.js'
import type { Check, CheckContext, Outcome } from '../check.js'
import { BrokenWalk, type PageNotes, type StatusCounts, walk } from './walk.js'

const CONCURRENCY = 4

/** Asks whether the Node server keeps growing as it serves pages. */
export const serverMemory: Check = {
  name: 'server-memory',
  summary: 'Look for memory that the Node server keeps as it serves pages',
  tools: [],
  needsBuiltOutput: true,
  limits: [
    ...GROWTH_LIMITS,
    "It isn't a load test, and doesn't say how much memory a container needs.",
    "A data request that fails isn't noticed when the app's own code catches the error.",
    "Only the server's main thread is measured. Memory in worker threads and other processes isn't.",
  ],
  allowedHosts: 'server',
  workload: {
    rounds: ROUNDS.warmUp + ROUNDS.measured + ROUNDS.confirmation,
    pagesPerType: 2,
    concurrency: CONCURRENCY,
  },
  measure,
}

async function measure(context: CheckContext): Promise<Outcome> {
  const { config, plan } = context
  const statuses: Record<'repeat' | 'fresh', StatusCounts> = { repeat: {}, fresh: {} }
  // The app runs on the same Node as the kit.
  const notes: PageNotes = { refusedData: {}, uncheckedPages: [] }
  const details = { nodeVersion: process.versions.node, statuses, ...notes }
  const run = (name: 'repeat' | 'fresh') =>
    walk({ context, name, concurrency: CONCURRENCY, statuses: statuses[name], notes })

  try {
    const repeat = await run('repeat')
    const fresh =
      plan.fresh.length > 0 ? await run('fresh') : config.noFreshPages ? 'none' : 'not-measured'
    const { result, reason } = judgeWalks(repeat, fresh)
    return {
      // A page type that was left out may hide a leak, so the others can't give a `pass` alone.
      result: result === 'pass' && plan.freshProblems.length > 0 ? 'warn' : result,
      reasons: [
        reason,
        ...plan.freshProblems,
        ...describeNotes(notes),
        `Measured with Node ${details.nodeVersion}. If production uses another version, its memory may behave differently.`,
      ],
      details: { ...details, walks: { repeat, fresh } },
    }
  } catch (error) {
    if (!(error instanceof BrokenWalk)) throw error
    return { result: 'invalid', reasons: [error.message], details }
  }
}

/** These don't change the result: some pages expect a refusal, and the rest can't be known. */
function describeNotes({ refusedData, uncheckedPages }: PageNotes): string[] {
  const sentences: string[] = []
  const refused = Object.keys(refusedData)
  if (refused[0] !== undefined) {
    sentences.push(
      `A data request was refused with status ${refusedData[refused[0]]} on ${firstOf(refused)}. If you didn't expect that, fix it and run again: the pages were measured without this data.`,
    )
  }
  if (uncheckedPages.length > 0) {
    sentences.push(
      `Failed data requests couldn't be checked on ${firstOf(uncheckedPages)}, because the page has no Nuxt data in JSON. Make sure that the app's backend works.`,
    )
  }
  return sentences
}

function firstOf([first, ...others]: readonly string[]): string {
  return others.length > 0 ? `${first} (and ${others.length} more)` : `${first}`
}
