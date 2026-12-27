import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { type AddressInfo, connect } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, onTestFinished, type TestContext, test, vi } from 'vitest'
import type { MemoryReading } from '../src/checks/server-memory/memory-reader.js'
import { PageRequests } from '../src/checks/server-memory/page-requests.js'
import { problemWithReading } from '../src/checks/server-memory/walk.js'
import { runCommand, tempFolder, validConfig, walkOf } from './stand-ins.js'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
const bin = path('../dist/cli.js')
const standInApp = path('fixtures/memory-app')
const sampleApp = path('../sample-app/.output')

const values = (count: number) =>
  Array.from({ length: count }, (_, i) => String(i + 1).padStart(4, '0'))

async function check(
  { onTestFinished }: Pick<TestContext, 'onTestFinished'>,
  options: { config?: object; env?: Record<string, string>; args?: string[] },
) {
  // Its own folder, because the shared helper can't clean up after tests that run side by side.
  const folder = mkdtempSync(join(tmpdir(), 'nuxt-audit-kit-'))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  cpSync(standInApp, join(folder, '.output'), { recursive: true })
  const result = await runCommand({
    bin,
    folder,
    args: options.args ?? ['server-memory', 'config.json'],
    config: { ...validConfig, ...options.config },
    env: options.env ?? {},
  })
  if (!result.runFolder) throw new Error(`status ${result.status} ${result.stdout}${result.stderr}`)
  const summary = result.summary().checks.find(({ name }) => name === 'server-memory')
  if (!summary) throw new Error(result.stderr)
  return { ...result, summary }
}

const inMode = (mode: string, config: object = {}) => ({
  config: { env: ['APP_MODE'], routes: [{ path: '/fine' }, { path: '/odd' }], ...config },
  env: { APP_MODE: mode },
})

describe('a run that is broken is invalid', { concurrent: true, timeout: 30_000 }, () => {
  test.for<[string, string]>([
    ['redirects', '/odd redirected to /login (status 302). Put the final address in the config.'],
    ['redirects elsewhere', '/odd redirected to https://login.test/ (status 302).'],
    ['sends nothing', '/odd returned an empty page.'],
    ['hides errors', '/odd showed an error page with status 200.'],
    ['data request gets 500', "/odd couldn't load its data (status 500)."],
    ['data request gets 429', "/odd couldn't load its data (status 429)."],
    ['sends json', "/odd didn't return an HTML page."],
    ['cuts off', "/odd didn't answer completely (ECONNRESET)."],
    ['restarts', 'The app ended by itself (exit code 4).'],
    ['cluster', 'The measured process got 0 of 4 page requests.'],
  ])('%s', async ([mode, reason], context) => {
    const { status, summary } = await check(context, inMode(mode))
    expect(summary.reasons[0]).toContain(reason)
    expect(summary.result, summary.reasons.join('\n')).toBe('invalid')
    expect(status).toBe(2)
    expect(summary.details.refusedData ?? {}).toEqual({})
  })

  test('a redirect to a secret address shows only its name', async (context) => {
    const { config, env } = inMode('redirects', { env: ['APP_MODE', 'LOGIN'] })
    const secret = { LOGIN: '/login?token=made-up' }
    const { summary } = await check(context, { config, env: { ...env, ...secret } })
    expect(summary.reasons[0]).toContain('/odd redirected to [LOGIN] (status 302).')
  })

  test('a host allowed only for the browser check is blocked', async (context) => {
    const { status, summary } = await check(
      context,
      inMode('calls a backend', { allowedHosts: { browser: ['backend.test:8443'] } }),
    )
    expect(status).toBe(2)
    expect(summary.remoteHosts).toEqual({ used: [], blocked: ['backend.test:8443'] })
  })

  test('collection that never ran, and requests that stayed open', () => {
    const reading: MemoryReading = {
      jsHeap: 1,
      external: 1,
      rss: 1,
      collected: true,
      served: 8,
      open: 0,
    }
    expect(problemWithReading(reading, 8)).toBeUndefined()
    expect(problemWithReading({ ...reading, collected: false }, 8)).toContain(
      "Garbage collection didn't run",
    )
    expect(problemWithReading({ ...reading, open: 1 }, 8)).toContain('still open')
  })
})

describe('what a page says about its data', { concurrent: true, timeout: 30_000 }, () => {
  const unknown = "Failed data requests couldn't be checked on /odd,"
  test.for<[string, string, object]>([
    ['data request gets 404', 'refused with status 404 on /odd.', { refusedData: { '/odd': 404 } }],
    ['hides its data', unknown, { uncheckedPages: ['/odd'] }],
    ['garbles its data', unknown, { uncheckedPages: ['/odd'] }],
  ])('%s: it is told, and changes nothing', async ([mode, reason, details], context) => {
    const { summary } = await check(context, inMode(mode, { noFreshPages: true }))
    expect(summary.result, summary.reasons.join('\n')).toBe('pass')
    expect(summary.reasons.join('\n')).toContain(reason)
    expect(summary.details).toMatchObject(details)
  })

  test.for([401, 403])('data refused with %s gives warn at best', async (status, context) => {
    const { summary } = await check(
      context,
      inMode(`data request gets ${status}`, { noFreshPages: true }),
    )
    expect(summary.result, summary.reasons.join('\n')).toBe('warn')
    expect(walkOf(summary.details, 'repeat')).toMatchObject({ result: 'pass' })
    expect(summary.reasons.join('\n')).toContain(
      `A data request was refused with status ${status} on /odd. It probably needs a login`,
    )
    expect(summary.details.refusedData).toEqual({ '/odd': status })
  })
})

describe('pages that are never repeated', { concurrent: true, timeout: 60_000 }, () => {
  const few = { path: '/few/[id]', params: { id: values(57) } }
  const enough = { path: '/enough/[id]', params: { id: values(58) } }

  test.for([
    ['too few', [few], false, 'warn', 'not-measured', '/few/[id] has 57 different pages'],
    ['too few of one type', [few, enough], false, 'warn', 'pass', '/few/[id] has 57'],
    ['none in the config', [{ path: '/fine' }], false, 'warn', 'not-measured', 'No route has a'],
    ['none in the app', [{ path: '/fine' }], true, 'pass', 'none', 'the app has no fresh pages'],
  ])('%s', async ([, routes, noFreshPages, result, fresh, reason], context) => {
    const { summary } = await check(context, inMode('fine', { routes, noFreshPages }))
    expect(summary.reasons.join('\n')).toContain(reason)
    expect(summary.result, summary.reasons.join('\n')).toBe(result)
    expect(walkOf(summary.details, 'fresh')).toMatchObject(
      fresh === 'pass' ? { result: fresh } : { skipped: fresh },
    )
  })
})

test.concurrent.for<[string, string]>([
  ['leaks, then breaks', 'Fresh walk: /enough/0009 answered with status 500.'],
  ['leaks, then ends', 'The app ended by itself (exit code 4).'],
  ['leaks, then calls a backend', 'tried to connect to backend.test:8443'],
])(
  '%s: the confirmed leak stays found',
  {
    timeout: 60_000,
  },
  async ([mode, reason], context) => {
    const { expect } = context
    const routes = [{ path: '/enough/[id]', params: { id: values(58) } }]
    const { status, summary } = await check(context, inMode(mode, { routes, noFreshPages: false }))
    expect(summary.result, summary.reasons.join('\n')).toBe('fail')
    expect(status).toBe(1)
    expect(summary.reasons[0]).toContain('kept growing in the confirmation rounds.')
    expect(summary.reasons.join('\n')).toContain(reason)
    expect(summary.details.walks).toMatchObject([
      { name: 'repeat', result: 'fail' },
      { name: 'fresh', result: 'invalid' },
    ])
  },
)

test('an address is refused, because another process has no readable memory', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'nuxt-audit-kit-'))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  const config = { ...validConfig, target: { url: 'http://localhost:3000' } }
  const { status, stderr } = await runCommand({ bin, folder, config })
  expect(status).toBe(3)
  expect(stderr).toContain('target.url')
})

// CI builds the sample app first. Elsewhere it may be missing.
describe.skipIf(!existsSync(sampleApp) && !process.env.CI)(
  'the sample app',
  { concurrent: true, timeout: 120_000 },
  () => {
    const inSampleMode = (mode: string, args?: string[]) => ({
      ...(args && { args }),
      env: { NUXT_PUBLIC_SAMPLE_MODE: mode },
      config: {
        target: { output: sampleApp },
        env: ['NUXT_PUBLIC_SAMPLE_MODE'],
        noFreshPages: false,
        routes: [
          ...['/en', '/en/about', '/en/shipping', '/en/contact', '/en/faq'].map((path) => ({
            path,
          })),
          { path: '/en/products/[id]', params: { id: values(58) } },
        ],
      },
    })

    test.for<[string, string, string, string]>([
      ['clean', 'pass', 'pass', 'pass'],
      ['bounded-cache', 'pass', 'pass', 'pass'],
      ['server-leak', 'fail', 'fail', 'fail'],
      ['server-leak-fresh', 'fail', 'pass', 'fail'],
    ])('%s gives %s', async ([mode, result, repeat, fresh], context) => {
      const { summary } = await check(context, inSampleMode(mode))
      const { walks, statuses, nodeVersion } = summary.details
      expect(summary.reasons[0]).toBeTruthy()
      expect(summary.result, summary.reasons.join('\n')).toBe(result)
      expect(walks).toMatchObject([
        { name: 'repeat', result: repeat },
        { name: 'fresh', result: fresh },
      ])
      expect(nodeVersion).toBe(process.versions.node)

      const rounds = (walk: string) => summary.readings.filter((r) => r.walk === walk).length
      expect(statuses).toEqual({
        repeat: { 200: rounds('repeat') * 12 },
        fresh: { 200: rounds('fresh') * 2 },
      })
      if (mode === 'server-leak') {
        // The fresh walk has its own process, so what the repeat walk leaked is gone.
        const heap = (walk: string) =>
          summary.readings.flatMap((r) => (r.walk === walk ? (r.values.jsHeap ?? []) : []))
        expect(heap('fresh')[0]).toBeLessThan((heap('repeat').at(-1) ?? 0) / 2)
      }
      for (const { values } of summary.readings) {
        expect(values).toEqual({
          jsHeap: expect.any(Number),
          external: expect.any(Number),
          rss: expect.any(Number),
        })
      }
    })

    test('broken gives invalid, and names the pages', async (context) => {
      const { summary, status } = await check(context, inSampleMode('broken'))
      expect(status).toBe(2)
      expect(summary.reasons[0]).toContain('/en/about answered with status 500.')
      expect(summary.reasons[0]).toContain('/en/faq answered with status 404.')
      expect(summary.details.statuses).toEqual({ repeat: { 200: 8, 404: 2, 500: 2 }, fresh: {} })
    })

    test('it gives the same through all', async (context) => {
      const { summary } = await check(
        context,
        inSampleMode('server-leak-fresh', ['all', 'config.json']),
      )
      expect(summary.result, summary.reasons.join('\n')).toBe('fail')
    })
  },
)

test('requests reuse a fixed number of connections and are read to the end', async () => {
  let connections = 0
  let open = 0
  let most = 0
  const server = createServer((_, response) => {
    most = Math.max(most, ++open)
    response.setHeader('content-type', 'text/html')
    response.write('<html>')
    setTimeout(() => {
      open--
      response.end('</html>')
    }, 20)
  })
  server.on('connection', () => connections++)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => void server.close())

  const { port } = server.address() as AddressInfo
  const requests = new PageRequests(`http://127.0.0.1:${port}`, 4, [])
  onTestFinished(() => requests.close())
  const pages = Array.from({ length: 10 }, (_, i) => `/${i}`)
  for (let round = 0; round < 3; round++) {
    const answers = await requests.round(pages, new AbortController().signal)
    expect(answers.map(({ page }) => page).sort()).toEqual(pages)
    expect(answers.every(({ status, problem }) => status === 200 && !problem)).toBe(true)
    expect(open).toBe(0)
  }
  expect(connections).toBe(4)
  expect(most).toBe(4)
})

describe('the probe', () => {
  const probe = path('../dist/checks/server-memory/probe.cjs')

  const idle = 'setInterval(() => {}, 1e6)'

  async function startProbe(nodeArgs: string[], app = idle) {
    const portFile = join(tempFolder(), 'port')
    const code = `console.log(String(process.env.NUXT_AUDIT_KIT_PROBE)); ${app}`
    const child = spawn(process.execPath, [...nodeArgs, '--require', probe, '-e', code], {
      env: { ...process.env, NUXT_AUDIT_KIT_PROBE: JSON.stringify({ portFile, key: 'the-key' }) },
    })
    onTestFinished(() => void child.kill('SIGKILL'))
    const port = await vi.waitFor(() => {
      const text = readFileSync(portFile, 'utf8')
      if (text === '') throw new Error('The probe has no port yet.')
      return Number(text)
    }, 5000)
    const [seenByApp] = (await child.stdout.setEncoding('utf8').take(1).toArray()) as string[]
    return { port, seenByApp: seenByApp?.trim() }
  }

  /** Returns what came back, or the error code. */
  const ask = (port: number, text: string, host = '127.0.0.1') =>
    new Promise<string>((resolve) => {
      let answer = ''
      connect({ port, host }, function (this: ReturnType<typeof connect>) {
        this.write(text)
      })
        .setEncoding('utf8')
        .on('data', (chunk) => {
          answer += chunk
        })
        .on('error', ({ code }: NodeJS.ErrnoException) => resolve(String(code)))
        .on('close', () => resolve(answer))
    })

  test('answers only with the key, which the app never sees', async () => {
    const { port, seenByApp } = await startProbe(['--expose-gc'])
    expect(seenByApp).toBe('undefined')
    expect(await ask(port, 'a wrong key')).toBe('')
    expect(await ask(port, 'GET / HTTP/1.1\r\n\r\n')).toBe('')
    expect(JSON.parse(await ask(port, 'the-key'))).toMatchObject({
      collected: true,
      served: 0,
      open: 0,
    })
  })

  test('says so when garbage collection cannot be forced', async () => {
    const { port } = await startProbe([])
    expect(JSON.parse(await ask(port, 'the-key'))).toMatchObject({ collected: false })
  })

  test('waits for a request that comes in while it collects garbage', async () => {
    const calls =
      'const h = require("http"); h.createServer((q, r) => setTimeout(() => r.end(), MS)).listen(0, function () { setTimeout(() => h.get({ port: this.address().port }, (r) => r.resume()), 1000) })'
    const readDuring = async (ms: number) => {
      const { port } = await startProbe(['--expose-gc'], calls.replace('MS', String(ms)))
      await sleep(900)
      const start = performance.now()
      const reading = JSON.parse(await ask(port, 'the-key')) as MemoryReading
      return { ...reading, ms: performance.now() - start }
    }
    const [short, endless] = await Promise.all([readDuring(600), readDuring(60_000)])
    expect(short).toMatchObject({ open: 0, served: 1, collected: true })
    expect(short.ms).toBeGreaterThan(600)
    expect(endless).toMatchObject({ open: 1, served: 1 })
  }, 20_000)

  test('collects again after requests that came and went, but not forever', async () => {
    const callsItself =
      'const h = require("http"); h.createServer((q, r) => r.end()).listen(0, function () { setInterval(() => h.get({ port: this.address().port }, (r) => r.resume()), 40) })'
    const { port } = await startProbe(['--expose-gc'], callsItself)
    const start = performance.now()
    expect(JSON.parse(await ask(port, 'the-key'))).toMatchObject({ collected: true })
    // Each of the 3 attempts pauses for 200 ms.
    expect(performance.now() - start).toBeGreaterThan(590)
    expect(performance.now() - start).toBeLessThan(4000)
  })

  const address = Object.values(networkInterfaces())
    .flat()
    .find((entry) => entry?.family === 'IPv4' && !entry.internal)?.address

  test.skipIf(!address)('cannot be reached from another machine', async () => {
    const { port } = await startProbe(['--expose-gc'])
    expect(await ask(port, 'the-key', address)).toBe('ECONNREFUSED')
  })
})
