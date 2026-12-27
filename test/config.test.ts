import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { checks } from '../src/checks/index.js'
import { ConfigError, loadConfig } from '../src/config/load.js'
import { configJsonSchema } from '../src/config/schema.js'
import { planPages } from '../src/pages/plan.js'
import { runCommand, tempFolder, validConfig } from './stand-ins.js'

function load(changes: object) {
  const file = join(tempFolder(), 'config.json')
  writeFileSync(file, JSON.stringify({ ...validConfig, ...changes }))
  return loadConfig(file)
}

function mistakes(changes: object): string {
  try {
    load(changes)
  } catch (error) {
    if (error instanceof ConfigError) return error.message
    throw error
  }
  return 'no mistakes'
}

test('every mistake is reported by field, with exit code 3 and no run', async () => {
  const { name: _, ...config } = validConfig
  const result = await runCommand({
    config: { ...config, rotues: [], routes: [{ path: '/en', parms: {} }, { path: 'about' }] },
  })
  expect(result.status).toBe(3)
  expect(result.stdout).toBe('')
  expect(result.stderr).toContain('\n  name: is required\n')
  expect(result.stderr).toContain('\n  rotues: unknown field\n')
  expect(result.stderr).toContain('\n  routes[0].parms: unknown field\n')
  expect(result.stderr).toContain('\n  routes[1].path: must be a path on the app that starts with')
  expect(result.runs()).toEqual([])
})

test.each([['{ "name": '], ['[]'], ['null']])('%s is refused with exit code 3', async (config) => {
  expect((await runCommand({ config })).status).toBe(3)
})

test('a config that starts with a byte order mark is read as usual', async () => {
  const args = ['validate', 'config.json']
  const config = `\uFEFF${JSON.stringify(validConfig)}`
  expect((await runCommand({ args, config })).status).toBe(0)

  const broken = await runCommand({ args, config: '\uFEFF{\n  "name": "a" "b"\n}' })
  expect(broken.status).toBe(3)
  expect(broken.stderr).toContain("isn't valid JSON: see line 2 column 15.")
})

test('a config file that is not there is refused with exit code 3', async () => {
  const result = await runCommand({ args: ['all', 'nope.json'] })
  expect(result.status).toBe(3)
  expect(result.stderr).toContain('nope.json')
})

test('defaults and paths are filled in', () => {
  const config = load({
    results: '~/audits',
    target: { output: '/srv/app/.output' },
    noFreshPages: undefined,
  })
  expect(config).toEqual({
    name: 'shop',
    target: { output: '/srv/app/.output' },
    routes: [{ path: '/en', params: {} }],
    skip: [],
    scenarios: [],
    noFreshPages: false,
    env: [],
    allowedHosts: { browser: [], server: [] },
    results: join(homedir(), 'audits'),
  })
})

describe('target', () => {
  test.each([
    'http://localhost:3000',
    'http://127.0.0.1:3000/',
    'http://[::1]:3000',
    'https://localhost',
  ])('%s is accepted', (url) => {
    expect(load({ target: { url } }).target).toEqual({ url: new URL(url).origin })
  })

  test.each([
    ['https://example.com', 'must be on this machine'],
    ['http://192.168.1.5:3000', 'must be on this machine'],
    ['http://localhost.example.com', 'must be on this machine'],
    ['http://127.0.0.1.example.com', 'must be on this machine'],
    ['http://localhost@example.com', 'must be on this machine'],
    ['http://user:word@localhost:3000', 'must hold only the host and port'],
    ['http://localhost:3000/en', 'must hold only the host and port'],
    ['localhost:3000', 'must be an http or https address'],
    ['file:///srv/app', 'must be an http or https address'],
  ])('%s is refused', (url, message) => {
    expect(mistakes({ target: { url } })).toContain(`target.url: ${message}`)
  })

  test.each([[{}], [{ output: 'a', url: 'http://localhost' }]])('%j is refused', (target) => {
    expect(mistakes({ target })).toContain("target: must have either 'output' or 'url'")
  })
})

describe('allowed hosts', () => {
  test('the lists are separate, and a name alone means port 443', () => {
    const { allowedHosts } = load({
      allowedHosts: { browser: ['API.example.com', '10.0.0.5:8080', '[::1]:80'] },
    })
    expect(allowedHosts).toEqual({
      browser: ['api.example.com:443', '10.0.0.5:8080', '[::1]:80'],
      server: [],
    })
  })

  test.each([
    '*',
    '*.example.com',
    'https://example.com',
    'example.com/api',
    'user@example.com',
    'example.com:0',
    'example.com:65536',
    'example.com:',
    '',
  ])("'%s' is refused", (host) => {
    expect(mistakes({ allowedHosts: { server: [host] } })).toContain('allowedHosts.server[0]: must')
  })
})

describe('routes', () => {
  test('a page type takes one value per page for each parameter', () => {
    const route = { path: '/[kind]/[slug]', params: { kind: ['a', 'b'], slug: ['1', '2'] } }
    expect(load({ routes: [route] }).routes).toEqual([route])
  })

  test.each([
    [{ path: '/p/[slug]' }, 'params.slug: is required by the path'],
    [{ path: '/p', params: { slug: ['a'] } }, "params.slug: isn't used in the path"],
    [{ path: '/[a]/[b]', params: { a: ['1'], b: ['1', '2'] } }, 'params: must have the same'],
    [{ path: '/[...slug]' }, 'path: must write each parameter as [name]'],
    [{ path: '/p/[slug' }, 'path: must write each parameter as [name]'],
    [{ path: '//example.com' }, 'path: must be a path on the app'],
    [{ path: '/\\example.com' }, 'path: must be a path on the app'],
    [{ path: 'https://example.com' }, 'path: must be a path on the app'],
  ])('%j is refused', (route, message) => {
    expect(mistakes({ routes: [route] })).toContain(`routes[0].${message}`)
  })
})

describe('scenarios', () => {
  const menu = { role: 'button', name: 'Menu' }
  const click = { click: menu }
  const seen = { expect: { css: 'nav' } }
  const scenario = (changes: object) => ({
    scenarios: [{ name: 'menu', page: '/en', steps: [click, seen], ...changes }],
  })

  test('every kind of step is accepted, and kept as it was written', () => {
    const steps = [
      click,
      { fill: { label: 'Name' }, value: '' },
      { select: { testId: 'topic' }, option: 'Order' },
      { press: 'Escape' },
      { press: 'Control+Shift+K', on: menu },
      { press: '+' },
      { hover: menu },
      { scroll: 'end' },
      { scroll: 3 },
      { expect: { css: 'nav' }, text: 'Shipping', hidden: true },
    ]
    expect(load(scenario({ steps })).scenarios).toEqual([{ name: 'menu', page: '/en', steps }])
  })

  // These are all the mistakes that each config is told about.
  test.each([
    [{ page: 'en' }, 'page: must be a path on the app that starts with one'],
    [{ page: '/en/[id]' }, 'page: must be one exact page, without a [name]'],
    [{ name: '/en' }, 'name: must be up to 64'],
    [{ steps: [] }, 'steps: must have at least one step'],
    [{ steps: [click] }, "steps: must have at least one 'expect'"],
    [{ steps: [seen, click] }, 'steps[0].expect: must come after the step'],
    [{ steps: [{}, seen] }, 'steps[0]: must have exactly one of click, fill,'],
    [{ steps: [{ ...click, hover: menu }, seen] }, 'expect, but has click and hover'],
    [{ steps: [{ fill: menu }, seen] }, "steps[0].value: is required by 'fill'"],
    [{ steps: [{ select: menu }, seen] }, "steps[0].option: is required by 'select'"],
    [{ steps: [{ ...click, value: 'a' }, seen] }, "steps[0].value: only goes with 'fill'"],
    [{ steps: [{ ...click, on: menu }, seen] }, "steps[0].on: only goes with 'press'"],
    [{ steps: [{ ...click, hidden: true }, seen] }, "steps[0].hidden: only goes with 'expect'"],
    [{ steps: [{ press: 'escape' }, seen] }, 'steps[0].press: must be a key such as'],
    [{ steps: [{ scroll: 0 }, seen] }, "steps[0].scroll: must be 'end' or a number of screens"],
    [{ steps: [{ scroll: 'top' }, seen] }, "steps[0].scroll: must be 'end' or a number"],
    [{ steps: [{ click: 'Menu' }, seen] }, 'steps[0].click: '],
    [{ steps: [{ click: {} }, seen] }, 'steps[0].click: must have exactly one of role, label,'],
    [{ steps: [{ click: { role: 'button' } }, seen] }, "click.name: is required by 'role'"],
    [{ steps: [{ click: { name: 'Menu' } }, seen] }, 'click: must have exactly one of role'],
    [{ steps: [{ click: { css: 'a', name: 'Menu' } }, seen] }, "click.name: only goes with 'role'"],
    [{ steps: [{ click: { role: 'Button', name: 'a' } }, seen] }, 'click.role: must be an ARIA'],
  ])('%j is refused by field', (changes, message) => {
    const [title, ...found] = mistakes(scenario(changes)).split('\n')
    expect(title).toContain('has mistakes')
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('  scenarios[0].')
    expect(found[0]).toContain(message)
  })

  test('a value in a scenario with a mistake is not printed', () => {
    const steps = [{ ...click, value: 'made-up-value' }, { press: 'made-up-key' }, seen]
    expect(mistakes(scenario({ steps }))).not.toContain('made-up')
  })

  test('a step with a wrong name is told both', () => {
    const message = mistakes(scenario({ steps: [{ clik: menu }, seen] }))
    expect(message).toContain('\n  scenarios[0].steps[0].clik: unknown field')
    expect(message).toContain('\n  scenarios[0].steps[0]: must have exactly one of click,')
  })

  test('a name can be used once', () => {
    const { scenarios } = scenario({})
    expect(mistakes({ scenarios: [...scenarios, ...scenarios] })).toContain(
      '\n  scenarios[1].name: is already the name of scenarios[0]',
    )
  })
})

test('a value written beside a variable name is refused and not printed', () => {
  const message = mistakes({ env: ['API_TOKEN=made-up-value'] })
  expect(message).toContain('env[0]: must be a variable name only')
  expect(message).not.toContain('made-up-value')
})

test.each(['../shop', 'a/b', '..', ''])("the name '%s' is refused", (name) => {
  expect(mistakes({ name })).toContain('name: must be up to 64')
})

test.each([
  ['{"env":[sk_12345678]}', "isn't valid JSON."],
  ['{\n  "env": [sk_12345678]\n}', "isn't valid JSON."],
  ['{\n  "env": ["sk_12345678" "B"]\n}', "isn't valid JSON: see line 2 column 25."],
])('a config that is not JSON is refused without showing its text: %j', async (text, problem) => {
  const args = ['validate', 'config.json']
  const { status, stdout, stderr } = await runCommand({ args, config: text })
  expect(status).toBe(3)
  expect(stderr).toContain(`config.json ${problem}`)
  expect(stdout + stderr).not.toContain('sk_')
})

test('config.schema.json is up to date (npm run schema)', () => {
  const file = new URL('../config.schema.json', import.meta.url)
  const plain = JSON.parse(JSON.stringify(configJsonSchema()))
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(plain)
})

test('the ready config of the sample app is valid and has enough new pages', () => {
  const config = loadConfig(
    fileURLToPath(new URL('../sample-app/nuxt-audit-kit.json', import.meta.url)),
  )
  for (const { workload } of checks) expect(planPages(config, workload).freshProblems).toEqual([])
})
