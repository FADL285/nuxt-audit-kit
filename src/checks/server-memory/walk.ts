import { setTimeout as sleep } from 'node:timers/promises'
import { judgeWalk, type WalkJudgement } from '../../growth/judge.js'
import { ROUNDS } from '../../growth/settings.js'
import { noteRefusal, type RefusedData } from '../../pages/data-requests.js'
import { secretNames } from '../../runner/hide-env-values.js'
import type { CheckContext, ReadingInput } from '../check.js'
import { createMemoryReader, type MemoryReading } from './memory-reader.js'
import { type PageAnswer, PageRequests } from './page-requests.js'

const SETTLE_MS = 100
const NAMED_PAGES = 5

/** How many answers had each status. */
export type StatusCounts = Record<string, number>

/** The walk can't be trusted, so the check is `invalid`. */
export class BrokenWalk extends Error {}

/** Pages that count as opened, but that the developer should know something about. */
export interface PageNotes {
  /** The status of a refused data request, by page. */
  refusedData: RefusedData
  /** Pages that don't tell whether their data requests worked. */
  uncheckedPages: string[]
}

export interface WalkOptions {
  context: CheckContext
  name: ReadingInput['walk']
  concurrency: number
  /** Filled while the walk runs, so that it is also known for a broken one. */
  statuses: StatusCounts
  /** Filled in the same way. */
  notes: PageNotes
}

/** Walks through the planned pages in a new server process, and judges its memory. */
export async function walk(options: WalkOptions): Promise<WalkJudgement> {
  const { context, name, concurrency, statuses, notes } = options
  const { signal, record } = context
  const pages = context.plan[name]
  const reader = createMemoryReader()
  const jsHeap: number[] = []
  const external: number[] = []
  let sent = 0

  const runRounds = async (requests: PageRequests, phase: ReadingInput['phase']) => {
    for (let i = 0; i < ROUNDS[phase === 'warm-up' ? 'warmUp' : phase]; i++) {
      const round = jsHeap.length + 1
      const pagesOfRound = pages[round - 1] ?? []
      const answers = await requests.round(pagesOfRound, signal)
      for (const { page, status, refusedData, unchecked } of answers) {
        for (const refusal of refusedData) noteRefusal(notes.refusedData, page, refusal)
        if (unchecked && !notes.uncheckedPages.includes(page)) notes.uncheckedPages.push(page)
        if (status !== undefined) statuses[status] = (statuses[status] ?? 0) + 1
      }
      refuseBrokenPages(answers)
      sent += pagesOfRound.length

      await sleep(SETTLE_MS, undefined, { signal })
      const reading = await reader.read(signal).catch((error: Error) => {
        record({ walk: name, phase, round, values: { jsHeap: null, external: null, rss: null } })
        signal.throwIfAborted()
        throw new BrokenWalk(`The app's memory couldn't be read: ${error.message}`)
      })
      const { rss } = reading
      record({
        walk: name,
        phase,
        round,
        values: { jsHeap: reading.jsHeap, external: reading.external, rss },
      })
      refuseBrokenReading(reading, sent)
      jsHeap.push(reading.jsHeap)
      external.push(reading.external)
    }
  }

  let requests: PageRequests | undefined
  try {
    const { url } = await context.startTarget(reader.startOptions)
    requests = new PageRequests(url, concurrency, secretNames(context.config))
    await runRounds(requests, 'warm-up')
    await runRounds(requests, 'measured')
    const first = judgeWalk({ jsHeap, external })
    if (first.result !== null) return first
    await runRounds(requests, 'confirmation')
    return judgeWalk({ jsHeap, external })
  } finally {
    requests?.close()
    reader.close()
  }
}

function refuseBrokenPages(answers: readonly PageAnswer[]): void {
  const broken = new Set(
    answers.flatMap(({ page, problem }) => (problem ? `${page} ${problem}.` : [])),
  )
  if (broken.size === 0) return
  const more = broken.size - NAMED_PAGES
  throw new BrokenWalk(
    [...[...broken].slice(0, NAMED_PAGES), ...(more > 0 ? [`And ${more} more.`] : [])].join(' '),
  )
}

export function refuseBrokenReading(reading: MemoryReading, sent: number): void {
  if (!reading.collected) {
    throw new BrokenWalk("Garbage collection didn't run, so the memory can't be judged.")
  }
  if (reading.open > 0) {
    throw new BrokenWalk(`${reading.open} requests were still open when the memory was read.`)
  }
  // The app may also call itself, so there can be more.
  if (reading.served < sent) {
    throw new BrokenWalk(
      `The measured process got ${reading.served} of ${sent} page requests. The app probably serves pages from other processes, as with Nitro's node_cluster preset. Build it with the node_server preset.`,
    )
  }
}
