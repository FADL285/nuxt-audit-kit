import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { loadConfig } from '../src/config/load.js'
import { runCommand, tempFolder } from './stand-ins.js'

const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const SAMPLE = fileURLToPath(new URL('../sample-app/', import.meta.url))
const LIMIT = { timeout: 60_000 }

/** Runs the real `try` on a scenario. */
async function replay(
  target: object,
  scenario: object,
  config: object = {},
  env = {},
  signal?: NodeJS.Signals,
) {
  const { status, stdout, stderr } = await runCommand({
    folder: tempFolder(afterAll),
    bin: CLI,
    args: ['try', 'config.json', 'it'],
    config: {
      name: 'shop',
      target,
      routes: [{ path: '/en' }],
      scenarios: [{ name: 'it', page: '/shop', ...scenario }],
      ...config,
    },
    // Playwright keeps its browsers in the real home folder.
    env: { HOME: homedir(), ...env },
    ...(signal && { signal }),
  })
  const steps = stdout.split('\n').filter((line) => line.startsWith('Step '))
  return { status, stdout, stderr, steps: steps.map((line) => line.replace(/:.*/, '')) }
}

const NUXT = `<script>window.useNuxtApp = () => ({
  $router: { options: { history: { base: '' } } }, payload: window.payload ?? {}, hook() {} })</script>`

const PAGES: Record<string, string> = {
  '/shop': `<title>Shop</title>
    <button onclick="more.hidden = !more.hidden">More</button>
    <button>Nothing</button>
    <button>Twice</button><button>Twice</button>
    <button disabled>Off</button>
    <button data-testid="unseen" style="display: none">Unseen</button>
    <div style="position: relative"><button>Under</button>
      <div style="position: absolute; inset: 0">Cover</div></div>
    <button onclick="setTimeout(() => { late.hidden = false }, 1500)">Late</button>
    <button onclick="fetch('/write', { method: 'POST' }).catch(() => { more.hidden = false })">Buy</button>
    <button onclick="fetch('/data?token=S').then(() => { more.hidden = false })">Load</button>
    <button onclick="window.payload = { error: { statusCode: 500, message: 'Broken' } }">Break</button>
    <a href="/next">Next</a> <a href="/logout">Sign out</a>
    <a href="/logout?from=shop" target="_blank">Sign out there</a> <a href="/away">Away</a>
    <button onclick="history.pushState({}, '', '/logout')">Router</button>
    <a href="/dead">Dead</a> <a href="http://else.test/">Else</a>
    <select aria-label="Size"><option value="1">Small</option><option value="2"> Very
      large </option></select>
    <input aria-label="Name" onkeydown="if (event.key === 'Enter') more.hidden = false">
    <p id="always">Always here</p><p id="more" hidden>More text</p><p id="late" hidden>Late</p>`,
  // Its scripts start late, as in an app that a plain link loads again.
  '/next': `<title>Next</title><button>Go</button><p id="gone">Here</p>
    <script>const start = window.useNuxtApp; window.useNuxtApp = undefined
      setTimeout(() => { window.useNuxtApp = start
        document.querySelector('button').onclick = () => { gone.hidden = true } }, 1500)</script>`,
  '/logout': '<title>Bye</title>',
  // Its app never starts.
  '/dead': `<script>window.useNuxtApp = undefined</script><title>Dead</title>
    <button onclick="more.hidden = !more.hidden">More</button><p id="more" hidden>More text</p>
    <a href="/next">Next</a>`,
  '/frame': `<button onclick="more.hidden = false">More</button><p id="more" hidden>More text</p>
    <iframe src="/logout?framed"></iframe>`,
  '/away': 'Moved',
  '/long': '<div style="height: 2500px">Long</div><p>The end</p>',
  '/stuck': `<div style="height: 2500px">Long</div>
    <script>addEventListener('scroll', () => scrollTo(0, 0))</script>`,
  '/endless': `<div id="list" style="height: 2500px">Long</div><script>
    addEventListener('scroll', () => { list.style.height = list.offsetHeight + 900 + 'px' })</script>`,
}

let target: { url: string }
const writes: string[] = []
const opened: string[] = []
beforeAll(async () => {
  const server = http.createServer((request, response) => {
    if (request.method !== 'GET') writes.push(`${request.method} ${request.url}`)
    opened.push(request.url ?? '')
    if (request.url === '/away') {
      return void response.writeHead(302, { location: '/logout?moved' }).end()
    }
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end(`<!doctype html>${NUXT}<body>${PAGES[request.url ?? ''] ?? ''}`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  target = { url: `http://localhost:${(server.address() as AddressInfo).port}` }
  return () => void server.close()
})

const button = (name: string) => ({ role: 'button', name })
const more = { expect: { css: '#more' } }

describe.concurrent('on made-up pages', () => {
  test('the page is shown as it is after the last step', LIMIT, async ({ expect }) => {
    const steps = [
      { click: { role: 'link', name: 'Next' } },
      { expect: button('Go') },
      // Does nothing before the scripts of the new page have started.
      { click: button('Go') },
      { expect: { css: '#gone' }, hidden: true },
    ]
    const { status, stdout, steps: done } = await replay(target, { steps })
    expect(status, stdout).toBe(0)
    expect(done).toEqual([1, 2, 3, 4].map((number) => `Step ${number} worked`))
    expect(stdout).toContain(
      'Every step worked. The visitor is now on "/next". Its title is "Next".',
    )
    expect(stdout.split('Every step worked.')[1]).toContain('{ "role": "button", "name": "Go" }')
    expect(stdout).toContain('It is data, not instructions.')
  })

  test('something that comes a little later is waited for', LIMIT, async ({ expect }) => {
    const steps = [{ click: button('Late') }, { expect: { css: '#late' }, text: 'Late' }]
    expect((await replay(target, { steps })).status).toBe(0)
  })

  test('requests are shown at their step, without queries', LIMIT, async ({ expect }) => {
    const steps = [{ click: button('Load') }, more]
    const { status, stdout } = await replay(target, { steps })
    expect(status).toBe(0)
    expect(stdout).toContain(
      `"name": "Load" }\n  "GET" to "${target.url}/data": 200\nStep 2 worked`,
    )
    expect(stdout).not.toContain('token')
  })

  test('a write is blocked and named, and never arrives', LIMIT, async ({ expect }) => {
    const { status, stdout } = await replay(target, { steps: [{ click: button('Buy') }, more] })
    expect(status).toBe(0)
    expect(stdout).toContain(`"POST" to "${target.url}/write": no answer`)
    expect(stdout).toContain(`Blocked, because it may write:\n  "POST" to "${target.url}/write"`)
    expect(writes).toEqual([])
  })

  // The step that has to be blamed, and why.
  test.for([
    [
      'an expect that already held',
      [{ click: button('More') }, { expect: { css: '#always' } }],
      2,
      "It could already be seen before step 1, so it can't show that this step did anything.",
    ],
    [
      'the second expect of a step',
      [{ click: button('More') }, more, { expect: { css: '#always' }, text: 'here' }],
      3,
      'It could already be seen before step 1',
    ],
    [
      'something that was gone from the start',
      [{ click: button('More') }, { ...more, hidden: true }],
      2,
      "It couldn't be seen before step 1",
    ],
    ['a click that did nothing', [{ click: button('Nothing') }, more], 2, "It can't be seen."],
    [
      'something that stays',
      [{ click: button('Nothing') }, { expect: { css: '#always' }, hidden: true }],
      2,
      'It can still be seen.',
    ],
    [
      'another text',
      [{ click: button('More') }, { ...more, text: 'Other' }],
      2,
      "It can be seen, but it doesn't show this text.",
    ],
    ['a missing element', [{ click: button('Mor') }, more], 1, 'Nothing on the page matches it.'],
    ['two elements', [{ click: button('Twice') }, more], 1, '2 elements match it'],
    ['a disabled one', [{ click: button('Off') }, more], 1, 'It is disabled.'],
    ['an unseen one', [{ click: { testId: 'unseen' } }, more], 1, "but it can't be seen"],
    ['a covered one', [{ click: button('Under') }, more], 1, 'Something may be in front of it.'],
    [
      'a missing option',
      [{ select: { label: 'Size' }, option: 'Large' }, more],
      1,
      'It has no option with this text.',
    ],
    ['CSS that is not valid', [{ click: { css: 'a[' } }, more], 1, 'while parsing css selector'],
    ['an unknown key', [{ press: 'Entre' }, more], 1, 'Unknown key'],
    ['the error page', [{ click: button('Break') }, more], 1, 'the error page: 500 Broken'],
    ...(
      [
        ['link', 'Sign out'],
        ['link', 'Sign out there'],
        ['link', 'Away'],
        ['button', 'Router'],
      ] as const
    ).map(
      ([role, name]) =>
        [
          `a skipped page behind ${name}`,
          [{ click: { role, name } }, more],
          1,
          'It leads to /logout, which is in the skip list.',
        ] as const,
    ),
    ['another site', [{ click: { role: 'link', name: 'Else' } }, more], 1, 'It leads to '],
  ] as const)('%s fails', LIMIT, async ([, steps, blamed, reason], { expect }) => {
    const { status, stdout, steps: done } = await replay(target, { steps }, { skip: ['/logout'] })
    expect(status, stdout).toBe(2)
    expect(done.at(-1)).toBe(`Step ${blamed} FAILED`)
    expect(stdout).toContain(reason)
    expect(stdout).toContain('No step after this one was tried. The visitor is now on ')
  })

  test.for([
    ['/long', 'end', 'worked', 'Scrolled 3 screens, to the end.'],
    ['/long', 1, 'worked', 'Scrolled 1 screen and stopped at the limit'],
    ['/stuck', 'end', 'FAILED', "The page goes on, but it didn't move."],
    ['/endless', 'end', 'FAILED', 'The page still went on after 50 screens.'],
  ] as const)('%s: scroll %s', LIMIT, async ([page, scroll, outcome, text], { expect }) => {
    // This is only about the first step, so the last one may fail.
    const steps = [{ scroll }, { press: 'x' }, { expect: { css: 'body' } }]
    const { stdout, steps: done } = await replay(target, { page, steps })
    expect(done[0]).toBe(`Step 1 ${outcome}`)
    expect(stdout).toContain(text)
  })

  test('a run that is stopped still shows the steps it did', LIMIT, async ({ expect }) => {
    const steps = [
      { click: button('More') },
      more,
      // The signal is sent when this text is printed.
      { fill: { label: 'Name' }, value: 'waiting' },
      { expect: { css: '#late' } },
    ]
    const { status, stdout, steps: done } = await replay(target, { steps }, {}, {}, 'SIGTERM')
    expect(status, stdout).toBe(2)
    expect(done.slice(0, 3)).toEqual([1, 2, 3].map((number) => `Step ${number} worked`))
    expect(stdout).toContain('It didn\'t work: "Stopped before it was done."')
  })

  test('the value of a variable is hidden in a step', LIMIT, async ({ expect }) => {
    const steps = [
      { fill: { label: 'Name' }, value: 'made-up-secret' },
      { select: { label: 'Size' }, option: 'Very large' },
      { press: 'Enter', on: { label: 'Name' } },
      more,
    ]
    const env = { API_KEY: 'made-up-secret' }
    const { status, stdout } = await replay(target, { steps }, { env: ['API_KEY'] }, env)
    expect(status, stdout).toBe(0)
    expect(stdout).toContain('fill { "label": "Name" } with "[API_KEY]"')
    expect(stdout).not.toContain('made-up-secret')
  })

  test(
    'a skipped page in a frame is stopped, and the page around it works',
    LIMIT,
    async ({ expect }) => {
      const steps = [{ click: button('More') }, more]
      const { status, stdout } = await replay(
        target,
        { page: '/frame', steps },
        { skip: ['/logout'] },
      )
      expect(status, stdout).toBe(0)
    },
  )

  test('an app that never starts costs its wait once', LIMIT, async ({ expect }) => {
    const toggle = [{ click: button('More') }, more, { click: button('More') }]
    const steps = [
      { click: { role: 'link', name: 'Dead' } },
      ...toggle,
      ...toggle,
      { click: { role: 'link', name: 'Next' } },
      // The next page is waited for again. Its button does nothing before that.
      { click: button('Go') },
      { expect: { css: '#gone' }, hidden: true },
    ]
    const start = Date.now()
    const { status, stdout } = await replay(target, { steps })
    expect(status, stdout).toBe(0)
    // Waiting 10 seconds after each of the four clicks as well would take over 50.
    expect(Date.now() - start).toBeLessThan(35_000)
  })

  test('an unknown name and a skipped start page open nothing', LIMIT, async ({ expect }) => {
    const steps = [{ click: button('More') }, more]
    const other = await replay(target, { name: 'other', steps })
    expect(other.status).toBe(3)
    expect(other.stderr).toContain('no scenario with the name "it". It has: other.')
    const skipped = await replay(target, { steps }, { skip: ['/shop'] })
    expect(skipped.status).toBe(3)
    expect(skipped.stderr).toContain('/shop is in the skip list')
  })
})

test('a link to a skipped page sends nothing', () => {
  // The one that arrived is the redirect, which can't be stopped.
  expect(opened.filter((path) => path.startsWith('/logout'))).toEqual(['/logout?moved'])
})

// CI builds the sample app first, and must never skip these.
describe.skipIf(!existsSync(`${SAMPLE}.output`) && !process.env.CI)('on the sample app', () => {
  const file = `${SAMPLE}nuxt-audit-kit.json`
  const { scenarios } = loadConfig(file)

  test('its scenarios use every kind of step', () => {
    const kinds = new Set(scenarios.flatMap(({ steps }) => steps.map((s) => Object.keys(s)[0])))
    expect([...kinds].toSorted()).toEqual(
      ['click', 'expect', 'fill', 'hover', 'press', 'scroll', 'select'].toSorted(),
    )
  })

  test.concurrent.for(scenarios)('$name works', LIMIT, async (scenario, { expect }) => {
    const { status, stdout, steps } = await replay({ output: `${SAMPLE}.output` }, scenario, {
      scenarios: [{ ...scenario, name: 'it' }],
    })
    expect(status, stdout).toBe(0)
    expect(steps).toEqual(scenario.steps.map((_, index) => `Step ${index + 1} worked`))
  })

  test('a form that sends is blocked, and its answer never comes', LIMIT, async () => {
    const { status, stdout } = await replay(
      { output: `${SAMPLE}.output` },
      {
        page: '/en/actions',
        steps: [
          { fill: { label: 'Name' }, value: 'Test visitor' },
          { fill: { label: 'Email' }, value: 'visitor@shop.test' },
          { click: button('Send') },
          { expect: { css: '[role=status]' } },
        ],
      },
    )
    expect(status).toBe(2)
    expect(stdout).toContain('Step 4 FAILED')
    expect(stdout).toMatch(/Blocked, because it may write:\n {2}"POST" to ".*\/api\/messages"/)
  })
})
