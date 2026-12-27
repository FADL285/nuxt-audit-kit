import { GROWTH_LIMITS } from '../../growth/limits.js'
import { describeRefused, firstOf, missesLogin } from '../../pages/data-requests.js'
import type { Check, CheckContext, Outcome } from '../check.js'
import {
  BrokenWalk,
  MEMORY_ROUNDS,
  measureMemory,
  pageWalkLabels,
  planPageWalks,
} from '../memory-walks.js'
import { openWalk, type PageNotes, type StatusCounts } from './walk.js'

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
    rounds: MEMORY_ROUNDS,
    pagesPerType: 2,
    concurrency: CONCURRENCY,
  },
  walks: pageWalkLabels,
  measure,
}

async function measure(context: CheckContext): Promise<Outcome> {
  const statuses: Record<'repeat' | 'fresh', StatusCounts> = { repeat: {}, fresh: {} }
  // The app runs on the same Node as the kit.
  const notes: PageNotes = { refusedData: {}, uncheckedPages: [] }
  const details = { nodeVersion: process.versions.node, statuses, ...notes }

  try {
    const {
      result,
      reasons,
      details: walks,
    } = await measureMemory(context, {
      ...planPageWalks(context, context.plan),
      open: (name) => openWalk(context, CONCURRENCY, statuses[name], notes),
      missedContent: () => missesLogin(notes.refusedData),
    })
    return {
      result,
      reasons: [
        ...reasons,
        ...describeNotes(notes),
        `Measured with Node ${details.nodeVersion}. If production uses another version, its memory may behave differently.`,
      ],
      details: { ...details, ...walks },
    }
  } catch (error) {
    if (!(error instanceof BrokenWalk)) throw error
    return { result: 'invalid', reasons: [error.message], details }
  }
}

function describeNotes({ refusedData, uncheckedPages }: PageNotes): string[] {
  const sentences = describeRefused(refusedData)
  if (uncheckedPages.length > 0) {
    sentences.push(
      `Failed data requests couldn't be checked on ${firstOf(uncheckedPages)}, because the page has no Nuxt data in JSON. Make sure that the app's backend works.`,
    )
  }
  return sentences
}
