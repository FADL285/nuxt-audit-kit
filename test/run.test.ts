import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { GROWTH_LIMITS } from '../src/growth/limits.js'
import { hideEnvValues } from '../src/runner/hide-env-values.js'
import { runCommand, tempFolder, validConfig } from './stand-ins.js'

describe('results', () => {
  // Rows and columns are the results of the two checks.
  const worst = {
    pass: { pass: 'pass', warn: 'warn', invalid: 'invalid', fail: 'fail' },
    warn: { pass: 'warn', warn: 'warn', invalid: 'invalid', fail: 'fail' },
    invalid: { pass: 'invalid', warn: 'invalid', invalid: 'invalid', fail: 'fail' },
    fail: { pass: 'fail', warn: 'fail', invalid: 'fail', fail: 'fail' },
  }
  const exitCodes: Record<string, number> = { pass: 0, warn: 0, fail: 1, invalid: 2 }
  const pairs = Object.entries(worst).flatMap(([a, row]) =>
    Object.entries(row).map(([b, expected]) => [a, b, expected] as const),
  )

  test.each(pairs)('%s and %s give %s', async (a, b, expected) => {
    const result = await runCommand({ checks: `one=${a},two=${b}` })
    expect(result.summary().result).toBe(expected)
    expect(result.summary().checks.map((check) => check.result)).toEqual([a, b])
    expect(result.status).toBe(exitCodes[expected])
  })

  test('a check gives the same result alone and through all', async () => {
    const timeless = (result: Awaited<ReturnType<typeof runCommand>>) => {
      const check = result.summary().checks.find(({ name }) => name === 'pass')
      return { ...check, startedAt: '', durationMs: 0 }
    }
    const alone = await runCommand({ checks: 'warn,pass', args: ['pass', 'config.json'] })
    const all = await runCommand({ checks: 'warn,pass' })
    expect(alone.summary().checks).toHaveLength(1)
    expect(timeless(alone)).toEqual(timeless(all))
    expect(timeless(alone)).toEqual({
      name: 'pass',
      result: 'pass',
      reasons: ['It stayed flat.'],
      startedAt: '',
      durationMs: 0,
      readings: [{ walk: 'repeat', phase: 'measured', round: 1, values: { heapBytes: 100 } }],
      limits: GROWTH_LIMITS,
      remoteHosts: { used: [], blocked: [] },
      details: { threshold: 5 },
    })
  })

  test('checks run one after another', async () => {
    const { stdout } = await runCommand({ checks: 'one=slow,two=slow' })
    expect(stdout).toMatch(/^slow starts\nslow ends\nslow starts\nslow ends\n/)
  })
})

test('long output reaches a pipe in full', async () => {
  const { status, stdout } = await runCommand({ checks: 'chatty' })
  expect(status).toBe(0)
  expect(stdout.length).toBeGreaterThan(2_000_000)
  expect(stdout).toMatch(/\nResults: .*\nReport: .*\n$/)
})

describe('run files', () => {
  test('run.json records the settings, versions and machine', async () => {
    const result = await runCommand({})
    expect(result.runFile()).toMatchObject({
      formatVersion: 1,
      command: 'all',
      configFile: join(result.folder, 'config.json'),
      config: { name: 'shop', target: { output: join(result.folder, '.output') } },
      versions: { node: process.versions.node },
      machine: { platform: process.platform, arch: process.arch },
    })
    expect(result.summary()).toMatchObject({ formatVersion: 1, app: 'shop' })
  })

  test('a missing reading is null, and a real zero stays zero', async () => {
    const result = await runCommand({ checks: 'gaps' })
    expect(result.summary().checks[0]?.readings[0]?.values).toEqual({
      heapBytes: null,
      nodes: null,
      listeners: null,
      zero: 0,
    })
  })

  test('environment variables appear by name only, even when a check quotes one', async () => {
    const result = await runCommand({
      checks: 'quotes',
      config: { ...validConfig, env: ['API_TOKEN'] },
      env: { API_TOKEN: 'made-up-value' },
    })
    const files = ['run.json', 'summary.json', 'report.html'].map((name) =>
      readFileSync(join(result.runFolder, name), 'utf8'),
    )
    expect(files.join() + result.stdout + result.stderr).not.toContain('made-up-value')
    expect(result.runFile().config.env).toEqual(['API_TOKEN'])
    expect(result.summary().checks[0]).toMatchObject({
      reasons: ['Refused [API_TOKEN]'],
      details: { statuses: [{ 'http://localhost/?key=[API_TOKEN]': 200 }] },
    })
  })
})

test.each([
  ['s3cr3t', '[TOKEN]'],
  ['p@ss', '[TOKEN]'],
  ['true', 'true'],
  ['3000', '3000'],
  ['v1', 'v1'],
])('a short value %s is shown as %s', (value, shown) => {
  vi.stubEnv('TOKEN', value)
  const hidden = hideEnvValues(`It said: ${value}.`, ['TOKEN'])
  vi.unstubAllEnvs()
  expect(hidden).toBe(`It said: ${shown}.`)
})

test("a variable with the same text as one of the kit's own names leaves it alone", () => {
  vi.stubEnv('PROVIDER', 'external')
  const data = { metrics: { external: 'from external' }, pages: { '/external/1': 404 } }
  const hidden = hideEnvValues(data, ['PROVIDER'])
  vi.unstubAllEnvs()
  expect(hidden).toEqual({
    metrics: { external: 'from [PROVIDER]' },
    pages: { '/[PROVIDER]/1': 404 },
  })
})

describe('results folder', () => {
  test('the default is in the home folder, grouped by app', async () => {
    const { results: _, ...config } = validConfig
    const result = await runCommand({ config })
    expect(result.runs('nuxt-audit-kit-results')).toHaveLength(1)
  })

  test('earlier runs are kept', async () => {
    const folder = tempFolder()
    await Promise.all([runCommand({ folder }), runCommand({ folder })])
    expect((await runCommand({ folder })).runs()).toHaveLength(3)
  })

  test('warns only when git would track the results', async () => {
    const folder = tempFolder()
    expect((await runCommand({ folder })).stderr).not.toContain('git would track')
    execFileSync('git', ['init', '--quiet'], { cwd: folder })
    expect((await runCommand({ folder })).stderr).toContain('git would track the results')
    writeFileSync(join(folder, '.gitignore'), '*.json\n')
    expect((await runCommand({ folder })).stderr).toContain('git would track the results')
    writeFileSync(join(folder, '.gitignore'), 'results/\n')
    expect((await runCommand({ folder })).stderr).not.toContain('git would track')
  })

  test('a folder that cannot be created is a config mistake', async () => {
    const result = await runCommand({ config: { ...validConfig, results: 'config.json' } })
    expect(result.status).toBe(3)
    expect(result.stderr).toContain('results:')
  })
})

describe('a run that breaks', () => {
  test('a check that throws is invalid, and the next one still runs', async () => {
    const result = await runCommand({ checks: 'throws,pass' })
    expect(result.status).toBe(2)
    const [first, second] = result.summary().checks
    expect(first).toMatchObject({ result: 'invalid', reasons: ['The page never opened'] })
    expect(first?.readings).toHaveLength(1)
    expect(second?.result).toBe('pass')
  })

  test('an error thrown outside the promise of the check is invalid too', async () => {
    const result = await runCommand({ checks: 'crashes,pass' })
    expect(result.status).toBe(2)
    expect(result.summary().checks).toMatchObject([
      { result: 'invalid', reasons: ['Thrown from a timer'] },
      { result: 'pass' },
    ])
  })

  test.each([
    ['bigint', "can't be saved as JSON"],
    ['circular', "can't be saved as JSON"],
    ['nothing', 'no result, or an unknown one'],
    ['unknown', 'no result, or an unknown one'],
    ['unexplained', 'no list of reasons'],
  ])('a broken outcome (%s) is invalid, and the next check still runs', async (kind, reason) => {
    const alone = await runCommand({ checks: kind })
    expect(alone.status).toBe(2)
    expect(alone.summary().checks[0]?.reasons[0]).toContain(reason)

    const all = await runCommand({ checks: `${kind},fail` })
    expect(all.status).toBe(1)
    expect(all.summary().checks.map(({ result }) => result)).toEqual(['invalid', 'fail'])
  })

  test.each(['SIGINT', 'SIGTERM'] as const)('%s gives invalid and saves', async (signal) => {
    const result = await runCommand({ checks: 'pass,waits,warn', signal })
    expect(result.status).toBe(2)
    expect(result.runFile().command).toBe('all')
    const [before, during, after] = result.summary().checks
    expect(before?.result).toBe('pass')
    expect(during).toMatchObject({
      result: 'invalid',
      reasons: ['The run was stopped before this check finished.'],
    })
    expect(during?.readings).toHaveLength(1)
    expect(after).toMatchObject({
      result: 'invalid',
      reasons: ['Not run, because the run was stopped.'],
    })
  })

  test('Ctrl+C also ends a check that ignores it', { timeout: 15_000 }, async () => {
    const result = await runCommand({ checks: 'stubborn', signal: 'SIGINT' })
    expect(result.status).toBe(2)
    expect(result.summary().result).toBe('invalid')
  })

  test('a clock jump makes the check invalid', async () => {
    const result = await runCommand({ checks: 'sleeps' })
    expect(result.status).toBe(2)
    expect(result.summary().checks[0]?.reasons[0]).toContain('the machine probably slept')
  })
})

test('an address is refused before anything runs, only if a check needs the output', async () => {
  const config = { ...validConfig, target: { url: 'http://localhost:3000' } }
  const env = { NEEDS_OUTPUT: 'warn' }
  const all = await runCommand({ checks: 'pass,warn', config, env })
  expect(all.status).toBe(3)
  expect(all.stderr).toContain("target.url: warn can't measure an app by its address")
  expect(all.runs()).toEqual([])

  const alone = await runCommand({
    checks: 'pass,warn',
    config,
    env,
    args: ['pass', 'config.json'],
  })
  expect(alone.status).toBe(0)
})

test.each([[['all']], [['all', 'config.json', 'other.json']], [['all', '--nope', 'config.json']]])(
  '%j is refused with exit code 3',
  async (args) => {
    const result = await runCommand({ args })
    expect(result.status).toBe(3)
    expect(result.stderr).toContain("Run 'nuxt-audit-kit --help' for usage.")
  },
)
