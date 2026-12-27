import { spawn } from 'node:child_process'
import { createSocket } from 'node:dgram'
import dns from 'node:dns'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { type AddressInfo, connect, createServer } from 'node:net'
import { homedir, networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { openGate } from '../src/checks/browser-memory/gate.js'
import { changePage } from '../src/checks/browser-memory/in-page.js'
import { orderVisits } from '../src/checks/browser-memory/order.js'
import { DataNotes, Tab } from '../src/checks/browser-memory/tab.js'
import { planPages } from '../src/pages/plan.js'
import { withoutQueries } from '../src/pages/without-queries.js'
import { runCommand, startBackend, walkOf } from './stand-ins.js'

const SAMPLE_APP = fileURLToPath(new URL('../sample-app/.output', import.meta.url))
const FAKE_NETWORK = fileURLToPath(new URL('fixtures/fake-network.cjs', import.meta.url))
const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const MINUTES = 60_000
type Done = (error: null, addresses: { address: string; family: number }[]) => void
/** Below the ports that a system hands out, so no other test can be listening there. */
const CLOSED_PORT = 21_987

// Vitest's own `onTestFinished` can pick the wrong test when several run at the same time.
const cleanups: (() => void)[] = []
afterAll(() => {
  for (const cleanup of cleanups) cleanup()
})

const FIXED = ['/en', '/en/about', '/en/contact', '/en/faq', '/en/shipping']
const products = (count: number) => ({
  path: '/en/products/[id]',
  params: { id: Array.from({ length: count }, (_, i) => String(i + 1).padStart(4, '0')) },
})

/** Runs the real command on the sample app, or on `url` when one is given. */
async function audit(options: {
  mode?: string
  url?: string
  routes?: object[]
  config?: object
  command?: string
  env?: Record<string, string>
}) {
  const { mode = 'clean', url, command = 'browser-memory' } = options
  const folder = mkdtempSync(join(tmpdir(), 'nuxt-audit-kit-'))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const result = await runCommand({
    folder,
    bin: CLI,
    args: [command, 'config.json'],
    config: {
      name: 'shop',
      target: url === undefined ? { output: SAMPLE_APP } : { url },
      routes: options.routes ?? [...FIXED.map((path) => ({ path })), products(58)],
      results: 'results',
      env: url === undefined ? ['NUXT_PUBLIC_SAMPLE_MODE'] : [],
      ...options.config,
    },
    env: {
      // Playwright keeps its browsers in the real home folder.
      HOME: homedir(),
      NUXT_PUBLIC_SAMPLE_MODE: mode,
      NODE_OPTIONS: `--require ${FAKE_NETWORK}`,
      ...options.env,
    },
  })
  const { checks } = result.summary()
  const check = checks.find(({ name }) => name === 'browser-memory')
  if (!check) throw new Error(result.stderr)
  return {
    ...check,
    names: checks.map(({ name }) => name),
    status: result.status,
    reason: check.reasons.join('\n'),
  }
}

describe('the order of visits', () => {
  const plan = (routes: object[], noFreshPages = false) =>
    planPages(
      {
        routes: routes.map((route) => ({ params: {}, ...route })),
        skip: [],
        noFreshPages,
      } as never,
      {
        rounds: 3,
        pagesPerType: 2,
      },
    )

  test.each([
    ['fixed pages', [{ path: '/a' }, { path: '/b' }, { path: '/c' }]],
    ['two fixed pages', [{ path: '/a' }, { path: '/b' }]],
    ['a page type first', [products(9), { path: '/a' }]],
    ['a page type last', [{ path: '/a' }, products(9)]],
    ['a page type in the middle', [{ path: '/a' }, products(9), { path: '/b' }]],
    ['only a page type', [products(9)]],
    ['a page type with too few pages', [products(2), { path: '/a' }]],
  ])('%s: rounds end on the first page and never stay on a page', (_, routes) => {
    const planned = plan(routes)
    const order = orderVisits(planned, 2)
    for (const { home, rounds } of [order.repeat, order.fresh]) {
      const visits = [home, ...rounds.flat()]
      expect(rounds.map((pages) => pages.at(-1))).toEqual(rounds.map(() => home))
      expect(visits.filter((page, i) => page === visits[i + 1])).toEqual([])
    }
    expect(order.repeat.rounds.map((pages) => pages.toSorted())).toEqual(
      planned.repeat.map((pages) => pages.toSorted()),
    )
    expect(new Set(order.fresh.rounds.flat())).toEqual(
      new Set(planned.fresh.length > 0 ? [...planned.fresh.flat(), order.fresh.home] : []),
    )
  })

  test('one page is not enough', () => {
    expect(() => orderVisits(plan([{ path: '/a' }], true), 2)).toThrow('only one page')
  })
})

test.each([
  ['[GET] "/api/none?token=S": 404 Not Found', '[GET] "/api/none": 404 Not Found'],
  ['[GET] "https://a.test/x?q=a b&k="S"&l=S": 500', '[GET] "https://a.test/x": 500'],
  ['net::ERR_FAILED at http://a.test/x?token=S', 'net::ERR_FAILED at http://a.test/x'],
  ['No match for /x#access_token=S here', 'No match for /x here'],
  ["can't open https://user:S@a.test/x", "can't open https://a.test/x"],
  ["can't open https://user:S@S@a.test/x", "can't open https://a.test/x"],
  ["can't open https://user:S S@a.test/x", "can't open https://…a.test/x"],
  [
    '[GET] "https://a.test/x?token=S S&next=http://b.test:80" refused me@c.test',
    '[GET] "https://a.test/x" refused me@c.test',
  ],
  ["can't open https://user:S@a.test for b@c.test", "can't open https://a.test for b@c.test"],
  ['http://localhost:3000 failed in vue@3.5 at x', 'http://localhost:3000 failed in vue@3.5 at x'],
  ['"http://a.test:80" failed in vue@3.5', '"http://a.test:80" failed in vue@3.5'],
  ['http://[::1]:3000: failed in vue@3.5', 'http://[::1]:3000: failed in vue@3.5'],
  ['http://a.test: failed in vue@3.5', 'http://a.test: failed in vue@3.5'],
  ["can't open https://user.name:S S@a.test/x", "can't open https://…a.test/x"],
  ["can't open https://user:12 S@a.test/x", "can't open https://…a.test/x"],
  ['http://a.test:80 failed\nmail b@c.test', 'http://a.test:80 failed\nmail b@c.test'],
  ['https://a.test failed, mail b@c.test', 'https://a.test failed, mail b@c.test'],
  ['Is "it" there? No #1', 'Is "it" there? No #1'],
])('%s is shown without its query', (text, expected) => {
  expect(withoutQueries(text)).toBe(expected)
})

test.each([
  ['/shop', '/'],
  ['/shop?tab=1', '/?tab=1'],
  ['/shop/en?tab=1', '/en?tab=1'],
  ['/shopping', '/shopping'],
])('in an app under /shop, %s is %s for its router', async (path, expected) => {
  const pushed: string[] = []
  const $router = {
    options: { history: { base: '/shop' } },
    push: async (to: string) => void pushed.push(to),
  }
  vi.stubGlobal('useNuxtApp', () => ({ $router, payload: {} }))
  await changePage(path)
  vi.unstubAllGlobals()
  expect(pushed).toEqual([expected])
})

test('the gate closes a connection with a malformed address, and goes on', async () => {
  const gate = await openGate([])
  cleanups.push(gate.close)
  const ask = async (target: string) => {
    const socket = connect(Number(new URL(gate.url).port), '127.0.0.1')
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: x\r\n\r\n`)
    let answer = ''
    socket.setEncoding('utf8').on('data', (chunk) => {
      answer += chunk
    })
    await once(socket, 'close')
    return answer
  }
  expect(await ask('a.test:99999')).toBe('')
  expect(await ask('a.test:443')).toContain('403')
  expect([...gate.blocked]).toEqual(['a.test:443'])
})

test('the gate waits for a distant host, also when another address of it is dead', async () => {
  // A full queue drops the first packet of a new connection, so connecting takes about a second.
  const code = `
    const server = require('node:net').createServer((socket) => socket.on('error', () => {}))
    server.listen({ port: 0, host: '127.0.0.1', backlog: 1 }, () => {
      require('node:fs').writeSync(1, String(server.address().port))
      const start = Date.now()
      while (Date.now() - start < 700);
    })`
  const host = spawn(process.execPath, ['-e', code])
  cleanups.push(() => host.kill())
  const port = Number(String((await once(host.stdout, 'data'))[0]))
  const fillers = Array.from({ length: 4 }, () => connect(port, '127.0.0.1').on('error', () => {}))
  cleanups.push(() => fillers.forEach((filler) => void filler.destroy()))
  await sleep(100)

  const lookup = vi.spyOn(dns, 'lookup').mockImplementation(((_: string, __: object, done: Done) =>
    done(null, [
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ])) as never)
  try {
    const gate = await openGate([`distant.test:${port}`])
    cleanups.push(gate.close)
    const socket = connect(Number(new URL(gate.url).port), '127.0.0.1')
    socket.write(`CONNECT distant.test:${port} HTTP/1.1\r\nHost: x\r\n\r\n`)
    const answer = await Promise.race([once(socket, 'data'), once(socket, 'close')])
    expect(gate.problem).toBeUndefined()
    expect(String(answer[0])).toContain('200')
  } finally {
    lookup.mockRestore()
  }
})

// CI builds the sample app first, and must never skip these.
describe.skipIf(!existsSync(SAMPLE_APP) && !process.env.CI)('on the sample app', () => {
  describe.concurrent('memory', () => {
    test.for([
      ['clean', 'pass', 0],
      ['bounded-cache', 'pass', 0],
      ['browser-leak', 'fail', 1],
      ['browser-leak-fresh', 'fail', 1],
    ] as const)(
      '%s gives %s',
      { timeout: 6 * MINUTES },
      async ([mode, expected, status], { expect }) => {
        const check = await audit({ mode })
        expect(check.reason).not.toBe('')
        expect(check, check.reason).toMatchObject({ result: expected, status })
        expect(check.details.walks).toMatchObject([
          { name: 'repeat', result: mode === 'browser-leak' ? 'fail' : 'pass' },
          { name: 'fresh', result: expected },
        ])
        const rounds = check.readings.filter(({ walk }) => walk === 'fresh')
        expect(rounds).toHaveLength(expected === 'fail' ? 29 : 17)
      },
    )

    test('too few new pages give warn at best', { timeout: 6 * MINUTES }, async ({ expect }) => {
      const check = await audit({ routes: [{ path: '/en' }, products(57)] })
      expect(check, check.reason).toMatchObject({ result: 'warn', status: 0 })
      expect(check.details.walks).toMatchObject([
        { name: 'repeat', result: 'pass' },
        { name: 'fresh', skipped: 'not-measured' },
      ])
      expect(check.reason).toContain('/en/products/[id] has 57 different pages and needs 58')
    })

    test('new pages of only some types give warn at best', { timeout: 6 * MINUTES }, async ({
      expect,
    }) => {
      const few = { path: '/[lang]/faq', params: { lang: ['en'] } }
      const check = await audit({ routes: [{ path: '/en' }, products(58), few] })
      expect(check, check.reason).toMatchObject({ result: 'warn', status: 0 })
      expect(check.details.walks).toMatchObject([
        { name: 'repeat', result: 'pass' },
        { name: 'fresh', result: 'pass' },
      ])
      expect(check.reason).toContain('/[lang]/faq has 1 different pages')
    })
  })

  describe.concurrent('a run that breaks is invalid', () => {
    test.for([
      ['/en/about', "/en/about couldn't load /api/pages/about: it answered with status 500"],
      ['/en/faq', '/en/faq showed the error page: 404'],
      ['/en/contact', "/en/contact didn't open within 15 seconds"],
    ] as const)('broken page %s', { timeout: MINUTES }, async ([path, reason], { expect }) => {
      const check = await audit({
        mode: 'broken',
        routes: [{ path: '/en' }, { path }],
        config: { noFreshPages: true },
      })
      expect(check, check.reason).toMatchObject({ result: 'invalid', status: 2 })
      expect(check.reason).toContain(reason)
    })
  })

  describe.concurrent('in front of a running app', () => {
    let app: Awaited<ReturnType<typeof startSampleApp>>
    beforeAll(async () => {
      app = await startSampleApp()
    })
    afterAll(() => app?.stop())

    const routes = [{ path: '/en' }, { path: '/en/shipping' }]
    const short = { routes, config: { noFreshPages: true } }

    test('a wrong address is invalid', { timeout: MINUTES }, async ({ expect }) => {
      const check = await audit({ ...short, url: `http://localhost:${CLOSED_PORT}` })
      expect(check, check.reason).toMatchObject({ result: 'invalid', status: 2 })
      expect(check.reason).toContain('No app answers at')
    })

    test('a page that does not exist is invalid', { timeout: MINUTES }, async ({ expect }) => {
      const missing = [{ path: '/en/nothing' }, { path: '/en' }]
      const check = await audit({ ...short, url: app.url, routes: missing })
      expect(check.reason).toBe('/en/nothing answered with status 404.')
      expect(check.result, check.reason).toBe('invalid')
    })

    test('any status but 200 is invalid', { timeout: MINUTES }, async ({ expect }) => {
      const front = await startFront(app.url, { status: 201 })
      const check = await audit({ ...short, url: front.url })
      expect(check.reason).toBe('/en answered with status 201.')
      expect(check.result, check.reason).toBe('invalid')
    })

    test('an error page from the server counts, also when the app clears it', {
      timeout: MINUTES,
    }, async ({ expect }) => {
      const script = `setInterval(() => {
        const nuxt = window.useNuxtApp?.()
        if (nuxt) nuxt.payload.error = undefined
      }, 1)`
      const front = await startFront(app.url, { status: 200, script })
      const missing = [{ path: '/en/nothing' }, { path: '/en' }]
      const check = await audit({ ...short, url: front.url, routes: missing })
      expect(check.reason).toBe('/en/nothing showed the error page.')
      expect(check.result, check.reason).toBe('invalid')
    })

    test('data that a service worker is kept from gives warn at best', {
      timeout: 3 * MINUTES,
    }, async ({ expect }) => {
      const front = await startFront(app.url, {
        script: "navigator.serviceWorker.register('/worker.js')",
        files: {
          '/worker.js': `
            const ask = () => fetch('https://blocked.test/data').catch(() => {})
            self.addEventListener('install', (event) => event.waitUntil(ask()))`,
        },
      })
      const check = await audit({ ...short, url: front.url })
      expect(check, check.reason).toMatchObject({ result: 'warn', status: 0 })
      expect(check.reason).toContain('Pages asked blocked.test:443 for data')
    })

    test('a router that never starts is invalid', { timeout: MINUTES }, async ({ expect }) => {
      const front = await startFront(app.url, { answer: (path) => path.endsWith('.js') && 404 })
      const check = await audit({ ...short, url: front.url })
      expect(check, check.reason).toMatchObject({ result: 'invalid', status: 2 })
      expect(check.reason).toContain("the app's router can't be reached")
    })

    test('a redirect is invalid and names both pages', { timeout: MINUTES }, async ({ expect }) => {
      const check = await audit({
        ...short,
        url: app.url,
        routes: [{ path: '/en' }, { path: '/' }],
      })
      expect(check.result, check.reason).toBe('invalid')
      expect(check.reason).toMatch(/^\/ didn't open: the address is \/en instead/)
    })

    test.for(['/en?sort=1', '/en?sort=1#top', '/en/?sort=1#top'])(
      'two addresses of one page are invalid, when it shows as %s',
      {
        timeout: MINUTES,
      },
      async (shown, { expect }) => {
        // Opens the page without its query on the address that has it, as a default sort order does.
        const script = `const timer = setInterval(() => {
        const router = window.useNuxtApp?.()?.$router
        if (!router) return
        clearInterval(timer)
        router.beforeEach((to) => to.path === '/en' && !to.query.sort ? '${shown}' : true)
      }, 5)`
        const front = await startFront(app.url, { script })
        const routes = [{ path: '/en' }, { path: '/en?sort=1' }]
        const check = await audit({ ...short, url: front.url, routes })
        expect(check.result, check.reason).toBe('invalid')
        expect(check.reason).toMatch(/^\/en(\?sort=1)? didn't open: the app stayed on the page/)
      },
    )

    test('a page that loads a new document is invalid', { timeout: MINUTES }, async ({
      expect,
    }) => {
      const script = `const timer = setInterval(() => {
        if (location.pathname !== '/en/shipping') return
        clearInterval(timer)
        location.reload()
      }, 5)`
      const front = await startFront(app.url, { script })
      const check = await audit({ ...short, url: front.url })
      expect(check.result, check.reason).toBe('invalid')
      expect(check.reason).toContain('/en/shipping loaded a new document')
    })

    test('an app that stops answering is invalid', { timeout: MINUTES }, async ({ expect }) => {
      const front = await startFront(app.url, {
        answer: (path) => path === '/api/pages/shipping' && 'hang up',
      })
      const check = await audit({ ...short, url: front.url })
      expect(check.result, check.reason).toBe('invalid')
      expect(check.reason).toContain("/en/shipping couldn't load /api/pages/shipping from the app")
    })

    test('data that failed on the server is invalid, also with status 200', {
      timeout: MINUTES,
    }, async ({ expect }) => {
      const broken = await startSampleApp('broken')
      cleanups.push(broken.stop)
      // The page shows a message where its content should be, and hides the failure.
      const front = await startFront(broken.url, { status: 200 })
      const about = [{ path: '/en/about' }, { path: '/en' }]
      const check = await audit({ ...short, url: front.url, routes: about })
      expect(check, check.reason).toMatchObject({ result: 'invalid', status: 2 })
      expect(check.reason).toContain("/en/about couldn't load its data (status 500)")
    })

    test('data that is refused is only named', { timeout: 3 * MINUTES }, async ({ expect }) => {
      const front = await startFront(app.url, {
        answer: (path) => path === '/api/pages/shipping' && 404,
      })
      const check = await audit({ ...short, url: front.url })
      expect(check, check.reason).toMatchObject({ result: 'pass', status: 0 })
      expect(check.details.refusedData).toEqual({ '/en/shipping': 404 })
      expect(check.reason).toContain('A data request was refused with status 404 on /en/shipping.')
    })

    test('data that needs a login gives warn at best', { timeout: 3 * MINUTES }, async ({
      expect,
    }) => {
      // The page also gets a 404, before and after, which must not hide the 401.
      const front = await startFront(app.url, {
        script: `for (const path of ['/optional', '/account', '/optional']) fetch(path)`,
        answer: (path) => (path === '/account' ? 401 : path === '/optional' && 404),
      })
      const check = await audit({ ...short, url: front.url })
      expect(check, check.reason).toMatchObject({ result: 'warn', status: 0 })
      expect(walkOf(check.details, 'repeat')).toMatchObject({ result: 'pass' })
      expect(check.details.refusedData).toEqual({ '/en': 401 })
      expect(check.reason).toContain(
        'A data request was refused with status 401 on /en. It probably',
      )
    })

    test('too many requests is invalid', { timeout: MINUTES }, async ({ expect }) => {
      const front = await startFront(app.url, {
        answer: (path) => path === '/api/pages/shipping' && 429,
      })
      const check = await audit({ ...short, url: front.url })
      expect(check, check.reason).toMatchObject({ result: 'invalid', status: 2 })
      expect(check.reason).toContain('/api/pages/shipping: it answered with status 429')
    })

    test('a backend on this machine that does not answer is invalid', { timeout: MINUTES }, async ({
      expect,
    }) => {
      const backend = `http://localhost:${CLOSED_PORT}`
      const front = await startFront(app.url, {
        script: `fetch('${backend}/products?token=secret').catch(() => {})`,
      })
      const check = await audit({ ...short, url: front.url })
      expect(check, check.reason).toMatchObject({ result: 'invalid', status: 2 })
      expect(check.reason).toBe(
        `/en couldn't load ${backend}/products: net::ERR_CONNECTION_REFUSED.`,
      )
    })

    test('blocked data requests give warn at best', {
      timeout: 3 * MINUTES,
    }, async ({ expect }) => {
      const backend = await startBackend()
      cleanups.push(backend.close)
      const { port } = backend
      // The last one is allowed, and answers with a redirect to a host that isn't.
      const script = `
        fetch('http://plain.test:${port}/', { mode: 'no-cors' }).catch(() => {})
        fetch('https://secure.test/', { mode: 'no-cors' }).catch(() => {})
        fetch('http://169.254.1.1/', { mode: 'no-cors' }).catch(() => {})
        new WebSocket('ws://socket.test:${port}/')
        fetch('http://backend.test:${port}/redirect', { mode: 'no-cors' }).catch(() => {})`
      const front = await startFront(app.url, { script })
      const check = await audit({
        ...short,
        url: front.url,
        config: { noFreshPages: true, allowedHosts: { browser: [`backend.test:${port}`] } },
      })
      expect(check, check.reason).toMatchObject({ result: 'warn', status: 0 })
      expect(check.details.blockedHosts).toEqual([
        '169.254.1.1:80',
        `elsewhere.test:${port}`,
        `plain.test:${port}`,
        'secure.test:443',
        `socket.test:${port}`,
      ])
      expect(check.details.remoteHosts).toEqual([`backend.test:${port}`])
      expect(walkOf(check.details, 'repeat')).toMatchObject({ result: 'pass' })
      expect(check.reason).toContain(
        `Pages asked 169.254.1.1:80, elsewhere.test:${port}, plain.test:${port}, secure.test:443 for data`,
      )
      expect(check.reason).toContain(`kept from reaching socket.test:${port}, but not for data`)
      expect(backend.requests).toEqual(['/redirect'])
    })

    // Puts a failed data request in Nuxt's own list on one page, as `useAsyncData` does.
    const failOn = (page: string, key: string, status = 500) => `setInterval(() => {
      const nuxt = window.useNuxtApp?.()
      if (nuxt && location.pathname === '${page}') nuxt.payload._errors.${key} = { statusCode: ${status} }
    }, 5)`
    const blockOnHome = `fetch('https://blocked.test/').catch(() => {})`

    test('a blocked request does not hide a failure on a later page', {
      timeout: MINUTES,
    }, async ({ expect }) => {
      const script = `${blockOnHome};${failOn('/en/shipping', 'late')}`
      const front = await startFront(app.url, { script })
      const check = await audit({ ...short, url: front.url })
      expect(check, check.reason).toMatchObject({ result: 'invalid', status: 2 })
      expect(check.reason).toContain("/en/shipping couldn't load its data (status 500).")
    })

    test('a blocked request does not hide what failed on the server', { timeout: MINUTES }, async ({
      expect,
    }) => {
      const broken = await startSampleApp('broken')
      cleanups.push(broken.stop)
      const front = await startFront(broken.url, { status: 200, script: blockOnHome })
      const routes = [{ path: '/en/about' }, { path: '/en' }]
      const check = await audit({ ...short, url: front.url, routes })
      expect(check, check.reason).toMatchObject({ result: 'invalid', status: 2 })
      expect(check.reason).toContain("/en/about couldn't load its data (status 500)")
    })

    test('data that failed on the server counts, also when the app clears it', {
      timeout: MINUTES,
    }, async ({ expect }) => {
      const broken = await startSampleApp('broken')
      cleanups.push(broken.stop)
      const script = `setInterval(() => {
        const errors = window.useNuxtApp?.()?.payload._errors ?? {}
        for (const key in errors) errors[key] = undefined
      }, 1)`
      const front = await startFront(broken.url, { status: 200, script })
      const routes = [{ path: '/en/about' }, { path: '/en' }]
      const check = await audit({ ...short, url: front.url, routes })
      expect(check.result, check.reason).toBe('invalid')
      expect(check.reason).toBe("/en/about couldn't load its data (status 500).")
    })

    test('a page that breaks later does not hide a confirmed leak', {
      timeout: 6 * MINUTES,
    }, async ({ expect }) => {
      const leaking = await startSampleApp('browser-leak')
      cleanups.push(leaking.stop)
      const front = await startFront(leaking.url, {
        answer: (path) => path === '/api/products/0009' && 500,
      })
      const check = await audit({ url: front.url, routes: [{ path: '/en' }, products(58)] })
      expect(check, check.reason).toMatchObject({ result: 'fail', status: 1 })
      expect(check.details.walks).toMatchObject([
        { name: 'repeat', result: 'fail' },
        { name: 'fresh', result: 'invalid' },
      ])
      expect(check.reason).toContain("Fresh walk: /en/products/0009 couldn't load")
    })

    test('a page that keeps asking is invalid, and names the address', {
      timeout: MINUTES,
    }, async ({ expect }) => {
      const front = await startFront(app.url, {
        // The first one starts at once and they overlap, so a slow machine leaves no moment without one.
        script: "const ask = () => fetch('/poll?token=secret'); ask(); setInterval(ask, 200)",
        answer: async (path) => path === '/poll' && sleep(700, 204 as const),
      })
      const check = await audit({ ...short, url: front.url })
      expect(check.result, check.reason).toBe('invalid')
      expect(check.reason).toMatch(/\/en didn't settle: .* http:\/\/localhost:\d+\/poll\.$/)
    })

    test('a blocked request does not hide a failure with a status', { timeout: MINUTES }, async ({
      expect,
    }) => {
      const script = `${blockOnHome};${failOn('/en', 'menu', 503)}`
      const front = await startFront(app.url, { script })
      const check = await audit({ ...short, url: front.url })
      expect(check, check.reason).toMatchObject({ result: 'invalid', status: 2 })
      expect(check.reason).toContain("/en couldn't load its data (status 503)")
    })

    test('a failure that a blocked request explains may stay on later pages', {
      timeout: 3 * MINUTES,
    }, async ({ expect }) => {
      const script = `${blockOnHome};${failOn('/en', 'kept')}`
      const front = await startFront(app.url, { script })
      const check = await audit({ ...short, url: front.url })
      expect(check, check.reason).toMatchObject({ result: 'warn', status: 0 })
      expect(check.reason).toContain('Pages asked blocked.test:443 for data')
      expect(check.reason).toContain('Data failed to load on /en. The blocked request may be the')
    })

    test.for(['/en', '/en/shipping'])(
      'a script that never ends on %s is invalid',
      {
        timeout: MINUTES,
      },
      async (page, { expect }) => {
        const script = `setInterval(() => {
        if (window.useNuxtApp && location.pathname === '${page}') for (;;);
      }, 50)`
        const front = await startFront(app.url, { script })
        const check = await audit({ ...short, url: front.url })
        expect(check, check.reason).toMatchObject({ result: 'invalid', status: 2 })
        expect(check.reason).toContain(`${page} `)
        expect(check.reason).toMatch(
          /stopped answering for 15 seconds|didn't open within 15 seconds/,
        )
      },
    )

    test('a script that never ends is named, also with a request open', {
      timeout: MINUTES,
    }, async ({ expect }) => {
      const script = `setInterval(() => {
        if (!window.useNuxtApp?.()?.$router || window.useNuxtApp().isHydrating) return
        fetch('/slow')
        setTimeout(() => { for (;;); }, 60)
      }, 50)`
      const front = await startFront(app.url, {
        script,
        answer: (path) => path === '/slow' && 'never',
      })
      const check = await audit({ ...short, url: front.url })
      expect(check.result, check.reason).toBe('invalid')
      expect(check.reason).toContain('/en stopped answering for 15 seconds')
    })

    test('an error page is named without the query of an address', { timeout: MINUTES }, async ({
      expect,
    }) => {
      const script = `setInterval(() => {
        if (location.pathname !== '/en/shipping') return
        const message = '[GET] "/api/none?token=SECRETVALUE": 404 Not Found'
        window.useNuxtApp().payload.error = { statusCode: 404, message }
      }, 5)`
      const front = await startFront(app.url, { script })
      const check = await audit({ ...short, url: front.url })
      expect(check.result, check.reason).toBe('invalid')
      expect(check.reason).toBe(
        '/en/shipping showed the error page: 404 [GET] "/api/none": 404 Not Found',
      )
    })

    test('a variable with a ? or # in its value is hidden whole in an error page', {
      timeout: MINUTES,
    }, async ({ expect }) => {
      const values = { DB_URL: 'postgres://shop:made#up@db.test/x', API_KEY: 'made?up#value' }
      const message = `No answer from ${values.DB_URL} with ${values.API_KEY}`
      const script = `setInterval(() => {
        if (location.pathname !== '/en/shipping') return
        window.useNuxtApp().payload.error = { statusCode: 500, message: '${message}' }
      }, 5)`
      const front = await startFront(app.url, { script })
      const config = { ...short.config, env: Object.keys(values) }
      const check = await audit({ config, url: front.url, env: values })
      expect(check.result, check.reason).toBe('invalid')
      expect(check.reason).toBe(
        '/en/shipping showed the error page: 500 No answer from [DB_URL] with [API_KEY]',
      )
    })

    test.for([
      ['fails', 500, "couldn't load [HOOK]: it answered with status 500."],
      ['never ends', undefined, 'such as one to '],
    ] as const)(
      'a secret address is hidden whole when its request %s',
      { timeout: MINUTES },
      async ([, status, expected], { expect }) => {
        const HOOK = '/hook/PRIVATE-PATH?token=SECRETVALUE'
        const front = await startFront(app.url, {
          script: `fetch('${HOOK}').catch(() => {})`,
          answer: async (path) =>
            path === '/hook/PRIVATE-PATH' && (status ?? sleep(40_000, 204 as const)),
        })
        const config = { ...short.config, env: ['HOOK'] }
        const check = await audit({ config, url: front.url, env: { HOOK } })
        expect(check.result, check.reason).toBe('invalid')
        expect(check.reason).toContain(expected)
        expect(check.reason).toContain('[HOOK]')
        expect(check.reason).not.toMatch(/PRIVATE|SECRETVALUE/)
      },
    )

    test('a redirect is named without its query', { timeout: MINUTES }, async ({ expect }) => {
      const script = `setInterval(() => {
        if (location.pathname !== '/en/shipping') return
        history.replaceState(history.state, '', '/en/login?token=SECRETVALUE')
      }, 5)`
      const front = await startFront(app.url, { script })
      const routes = [{ path: '/en' }, { path: '/en/shipping?tab=1' }]
      const check = await audit({ ...short, url: front.url, routes })
      expect(check.result, check.reason).toBe('invalid')
      expect(check.reason).toContain("didn't open: the address is /en/login instead.")

      const config = { ...short.config, env: ['LOGIN'] }
      const env = { LOGIN: '/en/login?token=SECRETVALUE' }
      const secret = await audit({ config, url: front.url, routes, env })
      expect(secret.reason).toContain("didn't open: the address is [LOGIN] instead.")
    })

    test.for([
      ['at once', "router.beforeEach((to) => isBare(to) ? '/en?sort=1' : true)"],
      [
        'after a moment',
        "let later; router.afterEach((to) => { clearTimeout(later); if (isBare(to)) later = setTimeout(() => router.replace('/en?sort=1'), 250) })",
      ],
    ] as const)(
      'two addresses of one page are invalid, with others between them and a query added %s',
      {
        timeout: MINUTES,
      },
      async ([, addQuery], { expect }) => {
        const script = `const timer = setInterval(() => {
        const router = window.useNuxtApp?.()?.$router
        if (!router) return
        clearInterval(timer)
        const isBare = (to) => to.path === '/en' && !to.query.sort
        ${addQuery}
      }, 5)`
        const front = await startFront(app.url, { script })
        const paths = ['/en', '/en/about', '/en?sort=1', '/en/contact']
        const routes = paths.map((path) => ({ path }))
        const check = await audit({ ...short, url: front.url, routes })
        expect(check.result, check.reason).toBe('invalid')
        expect(check.reason).toMatch(/^\/en\S* leads to the same page as \/en/)
      },
    )

    test('a reading waits for a request that starts while memory is collected', {
      timeout: MINUTES,
    }, async ({ expect }) => {
      // The page hears of the collection itself, and asks for something slow right then.
      const script = `
        const registry = new FinalizationRegistry(() => {
          if (armed && !window.late) window.late = fetch('/late')
        })
        let armed = false
        const arm = () => {
          armed = true
          registry.register({}, 0)
        }`
      let answered = false
      const front = await startFront(app.url, {
        script,
        answer: async (path) => {
          if (path !== '/late') return false
          await sleep(1500)
          answered = true
          return 204
        },
      })
      const gate = await openGate([])
      const browser = await chromium.launch()
      try {
        const tab = await Tab.open(browser, front.url, '/en', gate, new DataNotes(), [])
        const [page] = browser.contexts()[0]?.pages() ?? []
        await page?.evaluate('arm()')
        await tab.read()
        expect(answered).toBe(true)
      } finally {
        await browser.close()
        gate.close()
      }
    })

    test('blocked images and scripts do not change the result', { timeout: 3 * MINUTES }, async ({
      expect,
    }) => {
      const other = await startFront(app.url, { answer: () => 503 })
      const script = `
        new Image().src = '${other.url}/broken.png'
        new Image().src = 'https://image.test/a.png'
        document.head.append(Object.assign(document.createElement('script'), { src: 'https://script.test/a.js' }))`
      const front = await startFront(app.url, { script })
      const check = await audit({ ...short, url: front.url })
      expect(check, check.reason).toMatchObject({ result: 'pass', status: 0 })
      expect(check.details.blockedHosts).toEqual(['image.test:443', 'script.test:443'])
      expect(check.reason).toContain('kept from reaching image.test:443, script.test:443')
    })

    test('WebRTC and the console leave no trace', { timeout: 3 * MINUTES }, async ({ expect }) => {
      // WebRTC speaks UDP, which a proxy never sees. Loopback wouldn't show it.
      const [address] = Object.values(networkInterfaces())
        .flatMap((all) => all ?? [])
        .filter(({ internal, family }) => !internal && family === 'IPv4')
      let packets = 0
      const stun = createSocket('udp4', () => packets++).bind(0)
      await once(stun, 'listening')
      cleanups.push(() => stun.close())
      const script = `
        const peer = new RTCPeerConnection({
          iceServers: [{ urls: 'stun:${address?.address ?? '127.0.0.1'}:${stun.address().port}' }],
        })
        peer.createDataChannel('x')
        peer.createOffer().then((offer) => peer.setLocalDescription(offer))
        setInterval(() => console.log({ large: Array.from({ length: 12500 }, Math.random) }), 200)`
      const front = await startFront(app.url, { script })
      const check = await audit({ ...short, url: front.url })
      expect(check.reason).toMatch(/^Repeat walk: JavaScript heap: no growth/)
      expect(check.result, check.reason).toBe('pass')
      expect(packets).toBe(0)
    })

    test('an allowed host that does not answer is invalid', { timeout: MINUTES }, async ({
      expect,
    }) => {
      const host = `backend.test:${CLOSED_PORT}`
      const front = await startFront(app.url, {
        script: `fetch('https://${host}/').catch(() => {})`,
      })
      const check = await audit({
        ...short,
        url: front.url,
        config: { noFreshPages: true, allowedHosts: { browser: [host] } },
      })
      expect(check.result, check.reason).toBe('invalid')
      expect(check.reason).toContain(`The browser couldn't reach ${host} (ECONNREFUSED)`)
    })

    test('requests that never end are invalid', { timeout: MINUTES }, async ({ expect }) => {
      const front = await startFront(app.url, {
        script: "fetch('/slow?token=secret')",
        answer: (path) => path === '/slow' && 'never',
      })
      const check = await audit({ ...short, url: front.url })
      expect(check.result, check.reason).toBe('invalid')
      expect(check.reason).toMatch(/\/en didn't settle: .* http:\/\/localhost:\d+\/slow\.$/)
    })
  })

  test('a missing browser is invalid and says how to install it', {
    timeout: MINUTES,
  }, async () => {
    const check = await audit({ env: { PLAYWRIGHT_BROWSERS_PATH: '/nowhere' } })
    expect(check, check.reason).toMatchObject({ result: 'invalid', status: 2 })
    expect(check.reason).toContain("it isn't installed. Install it with: npx playwright-core")
  })

  test('it gives the same result through all', { timeout: 3 * MINUTES }, async () => {
    const check = await audit({
      command: 'all',
      mode: 'broken',
      routes: [{ path: '/en' }, { path: '/en/faq' }],
      config: { noFreshPages: true },
    })
    expect(check, check.reason).toMatchObject({
      names: ['browser-memory', 'server-memory'],
      result: 'invalid',
      status: 2,
    })
    expect(check.reason).toContain('/en/faq showed the error page: 404')
  })
})

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  server.close()
  await once(server, 'close')
  return port
}

async function startSampleApp(mode = 'clean') {
  const port = await freePort()
  const child = spawn(process.execPath, [`${SAMPLE_APP}/server/index.mjs`], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), NUXT_PUBLIC_SAMPLE_MODE: mode },
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  await once(child.stdout, 'data')
  child.stdout.resume()
  return { url: `http://localhost:${port}`, stop: () => child.kill() }
}

type Answer = false | number | 'hang up' | 'never'

/** Passes everything on to the app, and makes it misbehave in ways that its modes don't have. */
async function startFront(
  target: string,
  options: {
    /** Sent instead of the app's own status. */
    status?: number
    /** Added to every page. */
    script?: string
    /** Scripts that the app doesn't have, by path. */
    files?: Record<string, string>
    answer?: (path: string) => Answer | Promise<Answer>
  },
) {
  const server = http.createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? '', target)
    const file = options.files?.[pathname]
    if (file) return void response.writeHead(200, { 'content-type': 'text/javascript' }).end(file)
    const answer = await options.answer?.(pathname)
    if (answer === 'never') return
    if (answer === 'hang up') return void request.socket.destroy()
    if (answer) return void response.writeHead(answer).end()
    // Nuxt sends its error page only to those who ask for HTML.
    const headers = { accept: request.headers.accept ?? '*/*' }
    const reply = await fetch(target + request.url, { redirect: 'manual', headers })
    const type = reply.headers.get('content-type') ?? ''
    const body = Buffer.from(await reply.arrayBuffer())
    const script = options.script ? `<script>${options.script}</script>` : ''
    response.writeHead(options.status ?? reply.status, { 'content-type': type })
    response.end(
      type.includes('html') ? body.toString().replace('<head>', `<head>${script}`) : body,
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => {
    server.closeAllConnections()
    server.close()
  })
  return { url: `http://localhost:${(server.address() as AddressInfo).port}` }
}
