import { describe, expect, test } from 'vitest'
import type { ReadingInput } from '../src/checks/check.js'
import {
  MEMORY_ROUNDS,
  type MemoryValues,
  measureMemory,
  planPageWalks,
} from '../src/checks/memory-walks.js'
import { ROUNDS } from '../src/growth/settings.js'

const FIRST_ROUNDS = ROUNDS.warmUp + ROUNDS.measured
const MIB = 1024 ** 2

type Reader = (round: number) => MemoryValues
const flat: Reader = () => ({ values: { jsHeap: 50 * MIB } })
const leak: Reader = (round) => ({ values: { jsHeap: (50 + round) * MIB } })
const breaksAt =
  (broken: number, reader: Reader): Reader =>
  (round) => {
    if (round === broken) throw new Error(`Round ${round} broke.`)
    return reader(round)
  }

/** A memory check on made-up readings. Without `fresh`, the plan has no fresh pages. */
async function measure(options: {
  repeat: Reader
  fresh?: Reader
  noFreshPages?: boolean
  freshProblems?: string[]
  missedContent?: boolean
}) {
  const { repeat, fresh, noFreshPages = false, freshProblems = [], missedContent = false } = options
  const readers = { repeat, fresh: fresh ?? flat }
  const pages = (name: string) =>
    Array.from({ length: MEMORY_ROUNDS }, (_, i) => [`/${name}/${i + 1}`])
  const calls: string[] = []
  const recorded: ReadingInput[] = []
  const outcome = measureMemory(
    { record: (reading) => void recorded.push(reading) },
    {
      ...planPageWalks(
        { config: { noFreshPages }, plan: { freshProblems } },
        { repeat: pages('repeat'), fresh: fresh ? pages('fresh') : [] },
      ),
      async open(name) {
        calls.push(`open ${name}`)
        let round = 0
        return {
          visit: async (visited) => void calls.push(...visited),
          read: async () => readers[name](++round),
          close: () => void calls.push(`close ${name}`),
        }
      },
      missedContent: () => missedContent,
    },
  )
  // Both, so that a test can look at the calls of a check that broke.
  return { calls, recorded, settled: (await Promise.allSettled([outcome]))[0] }
}

async function outcomeOf(options: Parameters<typeof measure>[0]) {
  const { settled } = await measure(options)
  if (settled.status === 'rejected') throw settled.reason
  return settled.value
}

const visits = (name: string, count: number) => [
  `open ${name}`,
  ...Array.from({ length: count }, (_, i) => `/${name}/${i + 1}`),
  `close ${name}`,
]

describe('the walks', () => {
  test('confirmation rounds run only in a walk that may be growing, and each walk is closed', async () => {
    const { calls, recorded } = await measure({ repeat: flat, fresh: leak })
    expect(calls).toEqual([...visits('repeat', FIRST_ROUNDS), ...visits('fresh', MEMORY_ROUNDS)])

    const fresh = recorded.filter(({ walk }) => walk === 'fresh')
    expect(fresh.map(({ round }) => round)).toEqual(fresh.map((_, i) => i + 1))
    const count = (phase: string) => fresh.filter((reading) => reading.phase === phase).length
    expect(['warm-up', 'measured', 'confirmation'].map(count)).toEqual([
      ROUNDS.warmUp,
      ROUNDS.measured,
      ROUNDS.confirmation,
    ])
  })

  test('a reading with a problem is saved, and ends the walk', async () => {
    const lost: Reader = (round) =>
      round === 3 ? { values: { jsHeap: null }, problem: 'It was lost.' } : flat(round)
    const { calls, recorded, settled } = await measure({ repeat: lost, fresh: flat })
    expect(settled).toMatchObject({ status: 'rejected', reason: { message: 'It was lost.' } })
    expect(recorded.map(({ values }) => values.jsHeap)).toEqual([50 * MIB, 50 * MIB, null])
    expect(calls).toEqual(visits('repeat', 3))
  })

  test('a value that is not a metric is saved and not judged', async () => {
    const withRss: Reader = (round) => ({ values: { jsHeap: 50 * MIB, rss: round * 100 * MIB } })
    const { recorded, settled } = await measure({ repeat: withRss, noFreshPages: true })
    expect(recorded.at(-1)?.values.rss).toBe(FIRST_ROUNDS * 100 * MIB)
    expect(settled).toMatchObject({ value: { result: 'pass' } })
  })
})

describe('the result', () => {
  test('a leak in either walk is a fail', async () => {
    expect((await outcomeOf({ repeat: leak, fresh: flat })).result).toBe('fail')
    expect((await outcomeOf({ repeat: flat, fresh: leak })).result).toBe('fail')
  })

  test('a fresh walk that breaks does not hide a leak of the repeat walk', async () => {
    const outcome = await outcomeOf({ repeat: leak, fresh: breaksAt(4, flat) })
    expect(outcome.result).toBe('fail')
    expect(outcome.reasons[0]).toContain('Fresh walk: Round 4 broke.')
  })

  test('a fresh walk that breaks ends the check when there was no leak', async () => {
    const { calls, settled } = await measure({ repeat: flat, fresh: breaksAt(4, leak) })
    expect(settled).toMatchObject({ status: 'rejected', reason: { message: 'Round 4 broke.' } })
    expect(calls.at(-1)).toBe('close fresh')
  })

  test('without fresh pages it is a warn, unless the app has none', async () => {
    const missing = await outcomeOf({ repeat: flat, freshProblems: ['Add more values.'] })
    expect(missing).toMatchObject({
      result: 'warn',
      details: { walks: [{}, { skipped: 'not-measured' }] },
    })
    expect(missing.reasons).toContain('Add more values.')
    const none = await outcomeOf({ repeat: flat, noFreshPages: true })
    expect(none).toMatchObject({ result: 'pass', details: { walks: [{}, { skipped: 'none' }] } })
  })

  test('what was left out turns a pass into a warn, and changes nothing else', async () => {
    const problem = { freshProblems: ['Too few pages of one type.'] }
    expect((await outcomeOf({ repeat: flat, fresh: flat, ...problem })).result).toBe('warn')
    expect((await outcomeOf({ repeat: flat, fresh: flat, missedContent: true })).result).toBe(
      'warn',
    )
    expect((await outcomeOf({ repeat: leak, fresh: flat, missedContent: true })).result).toBe(
      'fail',
    )
  })
})

describe('walks with names of their own', () => {
  async function measureNamed(readers: Record<string, Reader>) {
    const opened: string[] = []
    const outcome = await measureMemory(
      { record() {} },
      {
        walks: Object.keys(readers).map((name) => ({ name, title: name, rounds: [] })),
        async open(name) {
          opened.push(name)
          let round = 0
          return {
            async visit() {},
            read: async () => (readers[name] as Reader)(++round),
            close() {},
          }
        },
        missedContent: () => false,
      },
    )
    return { opened, outcome }
  }

  test('each one is judged, and the worst decides', async () => {
    const { outcome } = await measureNamed({ menu: flat, filter: leak, scroll: flat })
    expect(outcome.result).toBe('fail')
    expect(outcome.details?.walks).toMatchObject([
      { name: 'menu', result: 'pass' },
      { name: 'filter', result: 'fail' },
      { name: 'scroll', result: 'pass' },
    ])
  })

  test('a leak stays found when a later walk breaks, and the rest is not measured', async () => {
    const broken = breaksAt(4, flat)
    const walks = { menu: flat, filter: leak, form: flat, list: broken, scroll: leak }
    const { opened, outcome } = await measureNamed(walks)
    expect(opened).toEqual(['menu', 'filter', 'form', 'list'])
    expect(outcome.result).toBe('fail')
    expect(outcome.details?.walks).toMatchObject([
      { name: 'menu', result: 'pass' },
      { name: 'filter', result: 'fail' },
      { name: 'form', result: 'pass' },
      { name: 'list', result: 'invalid', reason: 'Round 4 broke.' },
      { name: 'scroll', result: 'invalid', reason: expect.stringContaining('Not measured') },
    ])
  })

  test('a walk that breaks before any leak ends the check', async () => {
    const walks = { menu: flat, filter: breaksAt(4, flat), scroll: leak }
    await expect(measureNamed(walks)).rejects.toThrow('Round 4 broke.')
  })
})
