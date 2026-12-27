import { setTimeout as sleep } from 'node:timers/promises'
import { noteRefusal, type RefusedData } from '../../pages/data-requests.js'
import { secretNames } from '../../runner/hide-env-values.js'
import type { CheckContext } from '../check.js'
import { BrokenWalk, type OpenWalk } from '../memory-walks.js'
import { createMemoryReader, type MemoryReading } from './memory-reader.js'
import { type PageAnswer, PageRequests } from './page-requests.js'

const SETTLE_MS = 100
const NAMED_PAGES = 5

/** How many answers had each status. */
export type StatusCounts = Record<string, number>

/** Pages that count as opened, but that the developer should know something about. */
export interface PageNotes {
  /** The status of a refused data request, by page. */
  refusedData: RefusedData
  /** Pages that don't tell whether their data requests worked. */
  uncheckedPages: string[]
}

/**
 * Starts a new server process for one walk. `statuses` and `notes` are filled while it runs, so that
 * they are also known for a broken one.
 */
export async function openWalk(
  { config, signal, startTarget }: CheckContext,
  concurrency: number,
  statuses: StatusCounts,
  notes: PageNotes,
): Promise<OpenWalk> {
  const reader = createMemoryReader()
  let requests: PageRequests
  try {
    const { url } = await startTarget(reader.startOptions)
    requests = new PageRequests(url, concurrency, secretNames(config))
  } catch (error) {
    reader.close()
    throw error
  }
  let sent = 0

  return {
    async visit(pages) {
      const answers = await requests.round(pages, signal)
      for (const { page, status, refusedData, unchecked } of answers) {
        for (const refusal of refusedData) noteRefusal(notes.refusedData, page, refusal)
        if (unchecked && !notes.uncheckedPages.includes(page)) notes.uncheckedPages.push(page)
        if (status !== undefined) statuses[status] = (statuses[status] ?? 0) + 1
      }
      refuseBrokenPages(answers)
      sent += pages.length
      await sleep(SETTLE_MS, undefined, { signal })
    },
    async read() {
      try {
        const reading = await reader.read(signal)
        const { jsHeap, external, rss } = reading
        const problem = problemWithReading(reading, sent)
        return { values: { jsHeap, external, rss }, ...(problem !== undefined && { problem }) }
      } catch (error) {
        return {
          values: { jsHeap: null, external: null, rss: null },
          problem: `The app's memory couldn't be read: ${(error as Error).message}`,
        }
      }
    },
    close() {
      requests.close()
      reader.close()
    },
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

/** Why a reading can't be trusted, or nothing when it can. */
export function problemWithReading(
  { collected, open, served }: MemoryReading,
  sent: number,
): string | undefined {
  if (!collected) return "Garbage collection didn't run, so the memory can't be judged."
  if (open > 0) return `${open} requests were still open when the memory was read.`
  // The app may also call itself, so there can be more.
  if (served < sent) {
    return `The measured process got ${served} of ${sent} page requests. The app probably serves pages from other processes, as with Nitro's node_cluster preset. Build it with the node_server preset.`
  }
  return undefined
}
