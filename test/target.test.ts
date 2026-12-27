import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { runCommand, startBackend, tempFolder, validConfig } from './stand-ins.js'

const builtApp = fileURLToPath(new URL('fixtures/built-app', import.meta.url))

/** Runs one stand-in check against the stand-in app, started in the given mode. */
async function runApp(
  options: Parameters<typeof runCommand>[0] & { mode?: string; visit?: string },
) {
  const folder = options.folder ?? tempFolder()
  cpSync(builtApp, join(folder, '.output'), { recursive: true })
  // The kit's temporary files go here, so that a test can see what is left of them.
  mkdirSync(join(folder, 'tmp'))
  const config = { ...validConfig, env: ['APP_MODE'], ...(options.config as object) }
  const result = await runCommand({
    checks: 'visits',
    ...options,
    folder,
    config,
    env: {
      APP_MODE: options.mode ?? 'fine',
      VISIT: options.visit ?? '/pids',
      TMPDIR: join(folder, 'tmp'),
      ...options.env,
    },
  })
  return { ...result, check: () => result.summary().checks[0] }
}

/** A killed process whose new parent hasn't collected it yet is listed with state Z. */
function isAlive(pid: number): boolean {
  const { stdout } = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
  return /^[^Z]/.test(stdout.trim())
}

async function expectAllStopped(pids: number[]) {
  expect(pids.length).toBeGreaterThan(0)
  // A process that was killed stays visible for a moment.
  for (let i = 0; i < 20 && pids.some(isAlive); i++) await sleep(50)
  expect(pids.filter(isAlive)).toEqual([])
}

const printedPids = (stdout: string) =>
  JSON.parse(/^(?:waiting|pids) (.*)$/m.exec(stdout)?.[1] ?? '[]') as number[]

describe('starting the built app', () => {
  test('it runs in production mode, on a local port, with only the named variables', async () => {
    const result = await runApp({
      visit: '/env',
      config: { env: ['APP_MODE', 'API_TOKEN'] },
      env: { API_TOKEN: 'made-up', NOT_NAMED: 'forgotten' },
    })
    expect(result.check()?.result).toBe('pass')
    const { answers, url } = (result.check()?.details ?? {}) as {
      answers: [NodeJS.ProcessEnv]
      url: string
    }
    expect(url).toBe(`http://127.0.0.1:${answers[0].PORT}`)
    expect(answers[0]).toMatchObject({
      NODE_ENV: 'production',
      API_TOKEN: '[API_TOKEN]',
      // How doctor recognises it later.
      NUXT_AUDIT_KIT_RUN: expect.stringMatching(/^[0-9a-f-]{36}$/),
    })
    expect(answers[0]).not.toHaveProperty('NOT_NAMED')
  })

  const nuxtEnv = {
    NUXT_NAMED: 'a',
    NUXT_SECRET: 'made-up-value',
    NUXT_PUBLIC_MODE: 'made-up-mode',
  }

  test('NUXT_ variables that the config forgot are named, without their values', async () => {
    const result = await runApp({
      config: { env: ['APP_MODE', 'NUXT_NAMED'] },
      env: nuxtEnv,
      visit: '/env',
    })
    expect(result.status).toBe(0)
    expect(result.stderr).toContain(
      "Warning: the app won't get NUXT_PUBLIC_MODE, NUXT_SECRET, because the config doesn't name them in env.",
    )
    expect(result.stderr).not.toMatch(/NUXT_NAMED|NUXT_AUDIT_KIT/)
    const shown = result.stdout + result.stderr + JSON.stringify(result.summary())
    expect(shown).not.toContain('made-up')
  })

  test('no NUXT_ warning when the config names them all', async () => {
    const result = await runApp({
      config: { env: ['APP_MODE', ...Object.keys(nuxtEnv)] },
      env: nuxtEnv,
    })
    expect(result.status).toBe(0)
    expect(result.stderr).not.toContain("the app won't get")
  })

  test('missing variables are reported by name', async () => {
    const result = await runApp({ config: { env: ['APP_MODE', 'MISSING_ONE', 'MISSING_TWO'] } })
    expect(result.status).toBe(2)
    expect(result.check()?.reasons).toEqual([
      'Set these environment variables first: MISSING_ONE, MISSING_TWO.',
    ])
  })

  test('a wrong folder is invalid', async () => {
    const result = await runApp({ config: { target: { output: 'dist' } } })
    expect(result.status).toBe(2)
    expect(result.check()?.reasons[0]).toContain('is not a built Nuxt app for Node')
  })

  test('an app that never answers is invalid, and is stopped', async () => {
    const result = await runApp({ mode: 'silent', env: { TIMEOUT_MS: '1000' } })
    expect(result.status).toBe(2)
    expect(result.check()?.reasons[0]).toMatch(/didn't answer at http:\S+ within 1 seconds/)
  })

  test.each([
    ['in the second walk', {}, 'fail'],
    ['in the only walk', { ONE_WALK: 'yes' }, 'invalid'],
    ['and the machine sleeps', { SLEEPS: 'yes' }, 'invalid'],
  ])('a confirmed leak, then the app ends %s', async (_, env, expected) => {
    const result = await runApp({ checks: 'leaks before the app ends', env })
    expect(result.check()?.result).toBe(expected)
    expect(result.check()?.reasons.join()).toContain('The app ended by itself')
    if (expected === 'fail') {
      expect(result.check()?.details).toMatchObject({
        walks: [{ result: 'fail' }, { result: 'invalid' }],
      })
      expect(result.check()?.reasons[0]).not.toContain('no growth')
    }
  })

  test('a confirmed leak in the second of three walks, then the app ends', async () => {
    const env = { THREE_WALKS: 'steady,leak,steady' }
    const check = (await runApp({ checks: 'leaks before the app ends', env })).check()
    expect(check?.result).toBe('fail')
    expect(check?.details.walks).toMatchObject([
      { name: 'menu', result: 'pass' },
      { name: 'filter', result: 'fail' },
      { name: 'scroll', result: 'invalid', reason: expect.stringContaining('ended by itself') },
    ])
    expect(check?.reasons[0]).toMatch(
      /Open the filter: .*kept growing.* Scroll to the end: The app/,
    )
  })

  test("a leak isn't kept when the app ended in its own walk", async () => {
    // The helper keeps the app's output open, so what the app said is only known later.
    const mode = 'leaves a helper'
    const result = await runApp({ checks: 'leaks as the app ends', mode })
    expect(result.check()?.result).toBe('invalid')
    expect(result.check()?.reasons[0]).toContain('The app ended by itself (signal SIGTERM)')
  })

  test("a leak isn't kept when Node hears only later that the app ended in its walk", async () => {
    const result = await runApp({ checks: 'leaks as the app ends unheard' })
    expect(result.check()?.readings).toHaveLength(29)
    expect(result.check()?.result).toBe('invalid')
    expect(result.check()?.reasons[0]).toContain('The app ended by itself (signal SIGKILL)')
  })

  test.each([
    ['steady,leak,steady', 'invalid'],
    ['leak,leak,steady', 'fail'],
  ])('%s, and the app ends unheard in the second walk: %s', async (THREE_WALKS, expected) => {
    const env = { THREE_WALKS }
    const check = (await runApp({ checks: 'leaks as the app ends unheard', env })).check()
    expect(check?.result).toBe(expected)
    expect(check?.reasons[0]).toContain('The app ended by itself (signal SIGKILL)')
    if (expected === 'fail') {
      const results = check?.details.walks?.map((walk) => 'result' in walk && walk.result)
      expect(results).toEqual(['fail', 'invalid', 'invalid'])
    }
  })

  test('an app that ends early is invalid, with what it said', async () => {
    const result = await runApp({ mode: 'exits' })
    expect(result.status).toBe(2)
    expect(result.check()?.reasons).toEqual([
      'The app ended by itself (exit code 7). It said: Error: Cannot find the database settings',
    ])
  })

  test('an app that throws is reported with the message, not with the code around it', async () => {
    const result = await runApp({ mode: 'throws' })
    expect(result.check()?.reasons[0]).toContain('It said: TypeError: The shop has no name')
  })

  test.each([
    ['prints a long line', 'db://user:made-up-password@localhost/made-up-name'],
    ['prints a lot', 'db://user:made-up-password@localhost/made-up-name'],
    ['prints even more', 'db://user:made-up-password@localhost/made-up-name'],
    ['prints several lines', 'the first made-up line\nthe second made-up line'],
  ])('an app that %s as it ends never shows a part of a secret', async (mode, secret) => {
    const result = await runApp({
      mode,
      config: { env: ['APP_MODE', 'DB_URL'] },
      env: { DB_URL: secret },
    })
    expect(result.check()?.reasons[0]).toContain('It said: ')
    const shown = result.stdout + result.stderr + JSON.stringify(result.summary())
    expect(shown).not.toMatch(/db:|made-up|password|p-name/)
  })

  test('an address that the app prints as it ends is shown without its query', async () => {
    const whole = await runApp({ mode: 'prints an address' })
    expect(whole.check()?.reasons[0]).toContain(
      'It said: Error: [GET] "https://api.test/items": 500 Server Error',
    )
    const nested = await runApp({ mode: 'prints an address in an address' })
    expect(nested.check()?.reasons[0]).toContain(
      'It said: Error: [GET] "https://api.test/x" refused me@c.test',
    )
    const cut = await runApp({ mode: 'prints the end of an address' })
    expect(cut.check()?.reasons[0]).toContain('It said: …')
    for (const { stdout, stderr, summary } of [whole, nested, cut]) {
      expect(stdout + stderr + JSON.stringify(summary())).not.toMatch(/made-up|name&/)
    }
  })

  describe('when another program takes the port first', () => {
    const starts = (folder: string) => Number(readFileSync(join(folder, 'starts'), 'utf8'))

    test('the app starts again on a new port', async () => {
      const result = await runApp({ mode: 'loses its port once', visit: '/env' })
      expect(result.check()).toMatchObject({
        result: 'pass',
        details: { answers: [{ NODE_ENV: 'production' }] },
      })
      expect(starts(result.folder)).toBe(2)
    })

    test('it gives up after a few times', async () => {
      const result = await runApp({ mode: 'loses its port' })
      expect(result.status).toBe(2)
      expect(result.check()?.reasons[0]).toContain('EADDRINUSE')
      expect(starts(result.folder)).toBe(4)
    })

    test('another busy port inside the app is not a reason to try again', async () => {
      const result = await runApp({ mode: 'needs another port' })
      expect(result.status).toBe(2)
      expect(result.check()?.reasons[0]).toContain('EADDRINUSE')
      expect(starts(result.folder)).toBe(1)
    })
  })

  test('an app that ends during the check is invalid', async () => {
    const result = await runApp({ visit: '/exit' })
    expect(result.status).toBe(2)
    expect(result.check()?.reasons[0]).toContain('exit code 3')
  })

  test('every start and every check gets a new process', async () => {
    const result = await runApp({ checks: 'one=starts two,two=starts two' })
    const pids = result.summary().checks.flatMap(({ details }) => details.pids as number[])
    expect(new Set(pids).size).toBe(4)
    await expectAllStopped(pids)
    // The first check's servers must not disturb the second check.
    expect(result.summary().checks[1]?.details.earlierStillRuns).toBe(false)
  })
})

describe('stopping the app', () => {
  // The app ignores a polite stop and has a helper process that does the same.
  test.each([
    ['after the check', { checks: 'visits' }],
    ['after a crash in the check', { checks: 'starts and crashes' }],
    ['after Ctrl+C', { checks: 'starts and waits', signal: 'SIGINT' as const }],
    [
      'after Ctrl+C in a check that ignores it',
      { checks: 'starts and ignores', signal: 'SIGINT' as const },
    ],
  ])('%s, with everything it started', { timeout: 20_000 }, async (_, options) => {
    const result = await runApp({ mode: 'stubborn', ...options })
    const visited = (result.check()?.details.answers as number[][] | undefined)?.[0]
    const pids = visited ?? printedPids(result.stdout)
    expect(pids).toHaveLength(2)
    await expectAllStopped(pids)
  })
})

test('losing the list of connections is invalid, but keeps the readings', async () => {
  const result = await runApp({ checks: 'loses the temporary files' })
  expect(result.status).toBe(2)
  expect(result.check()).toMatchObject({ result: 'invalid', remoteHosts: null })
  expect(result.check()?.reasons[0]).toContain("can't be read any more")
  expect(result.check()?.readings).toHaveLength(1)
  await expectAllStopped(printedPids(result.stdout))
})

describe('an app that is already running', () => {
  async function listen() {
    const server = createServer((_, response) => response.end('"mine"'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    onTestFinished(() => void server.close())
    return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
  }

  test('it is used as it is and left running', async () => {
    const { server, url } = await listen()
    const result = await runApp({ config: { target: { url } } })
    expect(result.check()).toMatchObject({ result: 'pass', details: { url, answers: ['mine'] } })
    // Unknown, which isn't the same as none.
    expect(result.check()?.remoteHosts).toBeNull()
    expect(result.stdout).toContain(`can't limit or list what that server connects to`)
    expect(server.listening).toBe(true)
    expect(await (await fetch(url)).text()).toBe('"mine"')
  })

  test('its hosts are unknown for a check that never ran too', async () => {
    const { url } = await listen()
    const config = { target: { url } }
    const result = await runApp({ checks: 'waits,pass', config, signal: 'SIGINT' })
    expect(result.summary().checks.map(({ remoteHosts }) => remoteHosts)).toEqual([null, null])
  })

  test('an address where nothing answers is invalid', async () => {
    const { server, url } = await listen()
    await new Promise((resolve) => server.close(resolve))
    const result = await runApp({ config: { target: { url } } })
    expect(result.status).toBe(2)
    expect(result.check()?.reasons[0]).toContain(`No app answers at ${url} (ECONNREFUSED)`)
  })
})

describe('remote hosts', () => {
  let port: number
  let requests: string[]
  beforeAll(async () => {
    const backend = await startBackend()
    port = backend.port
    requests = backend.requests
    return backend.close
  })

  const call = (path: string) => `/call?to=http://api.test:${port}${path}`
  const lists = (browser: string[], server: string[]) => ({ allowedHosts: { browser, server } })

  test('a listed host is reached, and named in the results', async () => {
    const host = `api.test:${port}`
    const result = await runApp({ visit: call('/ok'), config: lists([host], []) })
    expect(result.check()).toMatchObject({
      result: 'pass',
      details: { answers: ['200 hello'] },
      remoteHosts: { used: [host], blocked: [] },
    })
    expect(result.report()).toMatch(new RegExp(`Remote hosts used</h3>.*<li>${host}</li>`, 's'))
  })

  test('a host listed only for the other check is blocked', async () => {
    const host = `api.test:${port}`
    const config = lists([host], [])
    const result = await runApp({ visit: call('/no'), config, env: { HOST_LIST: 'server' } })
    expect(result.status).toBe(2)
    expect(result.check()).toMatchObject({
      result: 'invalid',
      remoteHosts: { used: [], blocked: [host] },
    })
    expect(result.report()).toMatch(new RegExp(`Blocked hosts</h3>.*<li>${host}</li>`, 's'))
    expect(result.report()).toContain(`If the app needs ${host}, add it`)
    expect(result.report()).not.toContain('Write the real host there')
    expect(result.check()?.reasons[0]).toContain(`tried to connect to ${host}`)
    expect(result.check()?.reasons[0]).toContain('allowedHosts.server')
    expect(requests).not.toContain('/no')
  })

  describe('a host that a variable holds', () => {
    const env = { API_HOST: 'api.test' }
    const names = { env: ['APP_MODE', 'API_HOST'] }

    test('is named when the config lists it', async () => {
      const listed = `api.test:${port}`
      const config = { ...names, ...lists([listed], []) }
      const used = await runApp({ visit: call('/ok'), env, config })
      expect(used.check()).toMatchObject({ result: 'pass', remoteHosts: { used: [listed] } })
    })

    test('is named when the config lists it for the other check', async () => {
      const listed = `api.test:${port}`
      const other = await runApp({
        visit: call('/ok'),
        env: { ...env, HOST_LIST: 'server' },
        config: { ...names, ...lists([listed], []) },
      })
      expect(other.check()?.reasons[0]).toContain(`tried to connect to ${listed}`)
    })

    test('is shown as the variable when the config does not list it', async () => {
      const unlisted = await runApp({ visit: call('/ok'), env, config: names })
      const [reason] = unlisted.check()?.reasons ?? []
      expect(reason).toContain(`tried to connect to [API_HOST]:${port}`)
      expect(reason).toContain('[API_HOST] is the value of your variable API_HOST')
      expect(unlisted.check()?.remoteHosts?.blocked).toEqual([`[API_HOST]:${port}`])
      expect(unlisted.report()).toContain('Write the real host there, not [API_HOST].')
      const shown = unlisted.stdout + JSON.stringify(unlisted.summary()) + unlisted.report()
      expect(shown).not.toContain('api.test')
    })
  })

  test('a redirect to an unlisted host is blocked', async () => {
    const config = lists([`api.test:${port}`], [])
    const result = await runApp({ visit: call('/redirect'), config })
    expect(result.status).toBe(2)
    expect(result.check()?.remoteHosts).toEqual({
      used: [`api.test:${port}`],
      blocked: [`elsewhere.test:${port}`],
    })
  })

  test.each([{}, { env: {} }, { execArgv: [] }, { env: {}, execArgv: [] }])(
    'a worker started with %j is guarded too',
    async (options) => {
      const query = `to=http://unlisted.test:8443/&options=${JSON.stringify(options)}`
      const result = await runApp({ visit: `/call-from-worker?${query}` })
      expect(result.status).toBe(2)
      expect(result.check()?.remoteHosts?.blocked).toEqual(['unlisted.test:8443'])
    },
  )

  test("a leak isn't kept when its own walk had a blocked call", async () => {
    const result = await runApp({ checks: 'leaks beside a blocked call' })
    expect(result.check()?.readings).toHaveLength(29)
    expect(result.check()?.result).toBe('invalid')
    expect(result.check()?.reasons[0]).toContain('tried to connect to unlisted.test:8443')
  })

  test('a blocked call while the app starts is the reason given', async () => {
    const result = await runApp({ mode: 'calls-on-start' })
    expect(result.check()?.reasons[0]).toContain('tried to connect to unlisted.test:8443')
  })

  test('hosts, page requests and concurrency are printed first, for the check that uses them', async () => {
    const config = lists(['api.test'], [])
    const browser = await runApp({ config })
    expect(browser.stdout).toMatch(
      /^visits: may reach api\.test:443\. It makes about 6 page requests, 4 at a time\./,
    )
    const server = await runApp({ config, env: { HOST_LIST: 'server' } })
    expect(server.stdout).not.toContain('may reach')
  })
})

test('nothing is left in the temporary folder', async () => {
  const folder = tempFolder()
  await runApp({ folder })
  expect(readdirSync(join(folder, 'tmp'))).toEqual([])
})
