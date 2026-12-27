// The real command line with small stand-in checks. STAND_INS picks them, in order.
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { exitWhenWritten } from '../../dist/exit.js'
import { main } from '../../dist/main.js'

const untilStopped = (signal) =>
  new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))

/** Processes that earlier checks started. */
const started = []
const isRunning = (pid) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

const reading = (round, values) => ({ walk: 'repeat', phase: 'measured', round, values })

const measures = {
  async pass({ record }) {
    record(reading(1, { heapBytes: 100 }))
    return { result: 'pass', reasons: ['It stayed flat.'], details: { threshold: 5 } }
  },
  warn: async () => ({ result: 'warn', reasons: ['Not sure.'] }),
  fail: async () => ({ result: 'fail', reasons: ['It grew.'] }),
  invalid: async () => ({ result: 'invalid', reasons: ['Too noisy.'] }),
  async gaps({ record }) {
    record(reading(1, { heapBytes: undefined, nodes: Number.NaN, listeners: null, zero: 0 }))
    return { result: 'invalid', reasons: ['A reading failed.'] }
  },
  async throws({ record }) {
    record(reading(1, { heapBytes: 100 }))
    throw new Error('The page never opened')
  },
  async crashes({ signal }) {
    setTimeout(() => {
      throw new Error('Thrown from a timer')
    })
    await untilStopped(signal)
  },
  async quotes() {
    const url = `http://localhost/?key=${process.env.API_TOKEN}`
    const details = { url, statuses: [{ [url]: 200 }] }
    return { result: 'warn', reasons: [`Refused ${process.env.API_TOKEN}`], details }
  },
  bigint: async () => ({ result: 'fail', reasons: [], details: { count: 1n } }),
  async circular() {
    const details = {}
    details.self = details
    return { result: 'fail', reasons: [], details }
  },
  chatty: async () => ({ result: 'warn', reasons: ['x'.repeat(2_000_000)] }),
  nothing: async () => undefined,
  unknown: async () => ({ result: 'leak', reasons: [] }),
  unexplained: async () => ({ result: 'pass' }),
  async waits({ record, signal }) {
    record(reading(1, { heapBytes: 100 }))
    console.log('waiting')
    await untilStopped(signal)
    return { result: 'pass', reasons: ['Stopped politely.'] }
  },
  async visits({ startTarget }) {
    const { url } = await startTarget({ timeoutMs: Number(process.env.TIMEOUT_MS ?? 10_000) })
    const answers = []
    for (const path of (process.env.VISIT ?? '/pids').split(' ')) {
      answers.push(await (await fetch(url + path)).json())
    }
    return { result: 'pass', reasons: [], details: { url, answers } }
  },
  async 'starts two'({ startTarget }) {
    const earlierStillRuns = started.some(isRunning)
    const targets = [await startTarget(), await startTarget()]
    const pids = targets.map(({ pid }) => pid)
    started.push(...pids)
    return { result: 'pass', reasons: [], details: { pids, earlierStillRuns } }
  },
  async 'loses the temporary files'({ record, startTarget }) {
    const { pid } = await startTarget()
    console.log(`pids [${pid}]`)
    record(reading(1, { heapBytes: 100 }))
    for (const name of readdirSync(process.env.TMPDIR)) {
      rmSync(join(process.env.TMPDIR, name), { recursive: true })
    }
    return { result: 'pass', reasons: [] }
  },
  async 'starts and waits'({ startTarget, signal }) {
    const { url } = await startTarget()
    console.log(`waiting ${JSON.stringify(await (await fetch(`${url}/pids`)).json())}`)
    await untilStopped(signal)
  },
  async 'starts and crashes'({ startTarget, signal }) {
    const { url } = await startTarget()
    console.log(`pids ${JSON.stringify(await (await fetch(`${url}/pids`)).json())}`)
    setTimeout(() => {
      throw new Error('Thrown from a timer')
    })
    await untilStopped(signal)
  },
  async 'starts and ignores'({ startTarget }) {
    const { url } = await startTarget()
    console.log(`waiting ${JSON.stringify(await (await fetch(`${url}/pids`)).json())}`)
    await new Promise(() => {})
  },
  async plan({ plan }) {
    return { result: 'pass', reasons: [], details: { plan } }
  },
  async stubborn() {
    console.log('waiting')
    await new Promise(() => {})
  },
  async sleeps() {
    const now = Date.now
    Date.now = () => now() + 60 * 60 * 1000
    return { result: 'pass', reasons: ['It stayed flat.'] }
  },
  async slow() {
    console.log('slow starts')
    await sleep(100)
    console.log('slow ends')
    return { result: 'pass', reasons: [] }
  },
}

const names = (process.env.STAND_INS ?? 'pass').split(',')
const checks = names.map((entry) => {
  const [name, kind = name] = entry.split('=')
  return {
    name,
    summary: `Stand-in that ${kind}`,
    tools: [],
    needsBuiltOutput: process.env.NEEDS_OUTPUT === name,
    allowedHosts: process.env.HOST_LIST ?? 'browser',
    workload: { rounds: 3, pagesPerType: 2, concurrency: 4 },
    measure: measures[kind],
  }
})

await exitWhenWritten(await main(process.argv.slice(2), checks))
