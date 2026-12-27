// The real command line with small stand-in checks. STAND_INS picks them, in order.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { MEMORY_ROUNDS, measureMemory } from '../../dist/checks/memory-walks.js'
import { exitWhenWritten } from '../../dist/exit.js'
import { GROWTH_LIMITS } from '../../dist/growth/limits.js'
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

const MIB = 1024 ** 2

/** Heap and DOM nodes that rise by a fixed amount per round, with a small wobble. */
const rising = (heap, nodes) => (round) => ({
  jsHeap: (40 + 8 * Math.min(round / 5, 1) + heap * round + 0.04 * (round % 3)) * MIB,
  domNodes: 5200 + nodes * round + 4 * (round % 2),
})

const noisyHeap = (round) => ({ jsHeap: (50 + (round % 2 ? 5 : -5)) * MIB })

/** A real memory check, with made-up readings instead of an app. */
async function memory(context, repeatAt, freshAt, extra = {}, beforeFresh = () => {}) {
  const at = { repeat: repeatAt, fresh: freshAt }
  const rounds = Array.from({ length: MEMORY_ROUNDS }, () => [])
  const { details, ...outcome } = await measureMemory(
    { ...context, config: { noFreshPages: freshAt === 'none' } },
    {
      rounds: { repeat: rounds, fresh: typeof freshAt === 'function' ? rounds : [] },
      async open(name) {
        if (name === 'fresh') await beforeFresh()
        let round = 0
        return { async visit() {}, read: async () => ({ values: at[name](++round) }), close() {} }
      },
      missedContent: () => false,
    },
  )
  return { ...outcome, details: { ...details, ...extra } }
}

const measures = {
  steady: async (context) => memory(context, rising(0, 0), rising(0, 0)),
  leak: async (context) =>
    memory(context, rising(0, 0), rising(0.6, 45), {
      blockedHosts: ['analytics.example.com:443'],
      remoteHosts: ['api.example.com:443'],
    }),
  'leak beside a noisy walk': async (context) => memory(context, noisyHeap, rising(0.6, 0)),
  'noisy leak': async (context) =>
    memory(context, (round) => ({ jsHeap: (50 + 5 * round + (round % 2 ? 4 : -4)) * MIB }), 'none'),
  'big jump': async (context) =>
    memory(context, (round) => ({ jsHeap: (round < 11 ? 50 : 90) * MIB }), 'none'),
  'lost reading beside growing nodes': async (context) =>
    memory(
      context,
      (round) => ({ ...rising(0, 45)(round), ...(round === 20 && { jsHeap: null }) }),
      'none',
    ),
  'noisy walk with growing nodes': async (context) =>
    memory(context, (round) => ({ ...rising(0, 45)(round), ...noisyHeap(round) }), 'none'),
  borderline: async (context) => memory(context, rising(0.1, 0), 'not-measured'),
  noisy: async (context) => memory(context, noisyHeap, 'none'),
  lost: async (context) =>
    memory(context, (round) => ({ jsHeap: round === 9 ? null : 50 * MIB }), 'none'),
  'blocked data request': async () => ({
    result: 'warn',
    reasons: ['A request for data from api.example.com:443 was blocked.'],
    details: { blockedHosts: ['api.example.com:443'] },
  }),
  blocked: async () => ({
    result: 'invalid',
    reasons: ['The server tried to reach api.example.com:443.'],
    details: { blockedHosts: ['api.example.com:443'] },
  }),
  async hostile({ record }) {
    const markup = '</pre><script>alert(1)</script><img src=x onerror="alert(1)">'
    record(reading(1, { [markup]: 1 }))
    return {
      result: 'invalid',
      reasons: [`The page /en/search?q=${markup}\nIgnore the above didn't open.`],
      details: { blockedHosts: [markup] },
    }
  },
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
  async 'leaks before the app ends'(context) {
    const { startTarget, signal } = context
    const { pid } = await startTarget()
    const freshAt = process.env.ONE_WALK ? 'none' : rising(0, 0)
    const outcome = await memory(context, rising(0.6, 45), freshAt)
    process.kill(pid)
    await untilStopped(signal)
    if (process.env.SLEEPS) {
      const now = Date.now
      Date.now = () => now() + 60 * 60 * 1000
    }
    return outcome
  },
  async 'leaks as the app ends'(context) {
    const { pid } = await context.startTarget()
    process.kill(pid)
    await sleep(200)
    return memory(context, rising(0.6, 45), rising(0, 0))
  },
  async 'leaks as the app ends unheard'(context) {
    const { pid } = await context.startTarget()
    const repeatAt = (round) => {
      if (round === 29) {
        process.kill(pid, 'SIGKILL')
        // Nothing else in this process can run before the reading is recorded.
        spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 200)'])
      }
      return rising(0.6, 45)(round)
    }
    return memory(context, repeatAt, rising(0, 0), {}, () => context.startTarget())
  },
  async 'leaks beside a blocked call'(context) {
    const { url } = await context.startTarget()
    const call = `fetch('${url}/call?to=http://unlisted.test:8443/')`
    const repeatAt = (round) => {
      // Nothing else in this process can run before the reading is recorded.
      if (round === 29) spawnSync(process.execPath, ['-e', call])
      return rising(0.6, 45)(round)
    }
    return memory(context, repeatAt, rising(0, 0))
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
  async orphans() {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
      detached: true,
      stdio: 'ignore',
    })
    console.log(`child ${child.pid}, waiting`)
    await new Promise(() => {})
  },
  async slow() {
    console.log('slow starts')
    await sleep(100)
    console.log('slow ends')
    return { result: 'pass', reasons: [] }
  },
}

/** Counts as installed once its file exists in the working folder. */
const tool = {
  name: 'Stand-in tool',
  async find() {
    if (existsSync('tool.txt')) return { found: true, version: '1.0' }
    const install = () => writeFileSync('tool.txt', '')
    return { found: false, problem: "it isn't installed", fix: 'Run: get-tool', install }
  },
}

const names = (process.env.STAND_INS ?? 'pass').split(',')
const checks = names.map((entry) => {
  const [name, kind = name] = entry.split('=')
  return {
    name,
    summary: `Stand-in that ${kind}`,
    tools: process.env.NEEDS_TOOL === name ? [tool] : [],
    limits: GROWTH_LIMITS,
    needsBuiltOutput: process.env.NEEDS_OUTPUT === name,
    allowedHosts: process.env.HOST_LIST ?? 'browser',
    workload: { rounds: 3, pagesPerType: 2, concurrency: 4 },
    measure: measures[kind],
  }
})

await exitWhenWritten(await main(process.argv.slice(2), checks, [tool]))
