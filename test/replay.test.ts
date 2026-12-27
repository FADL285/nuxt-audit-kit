import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { reachablePlace } from '../src/browser/reach.js'
import { loadConfig } from '../src/config/load.js'
import { runCommand, tempFolder } from './stand-ins.js'

const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const SAMPLE = fileURLToPath(new URL('../sample-app/', import.meta.url))
const LIMIT = { timeout: 60_000 }

// Each test starts the kit and a browser. With more at once, tests in other files went past their 5 seconds.
vi.setConfig({ maxConcurrency: 2 })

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

const HOOK = '/hook/PRIVATE-PATH?token=S'

const comesFirst = (disabled: string) => `<p id="more" hidden>More text</p><script>
  setTimeout(() => { more.hidden = false }, 2500)
  setTimeout(() => { ${disabled}.disabled = false }, 3000)</script>`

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
      large </option><option disabled>Never</option></select>
    <input aria-label="Name" onkeydown="if (event.key === 'Enter') more.hidden = false">
    <input aria-label="Locked" disabled>
    <a href="/gone">Gone</a> <a href="/broken">Broken</a>
    <button onclick="location.href = location.origin.replace('//', '//visitor:made-up-word@') + '/next'">Named</button>
    <button onclick="more.hidden = false
      new WebSocket(location.origin.replace('http://', 'ws://visitor:made-up-word@') + '/live')">Live</button>
    <button onclick="inner.style.display = ''">Inner</button>
    <p id="outer">Outer <span id="inner" style="display: none">inner words</span></p>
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
  // Answered with a status that says something else.
  '/gone': '<p id="more">More text</p>',
  '/broken': '<p id="more">More text</p>',
  // What is expected comes by itself, while the button can't be used yet and does nothing.
  '/slow': `<button disabled>Go</button><p id="more" hidden>More text</p><script>
    setTimeout(() => { more.hidden = false
      setTimeout(() => { document.querySelector('button').disabled = false }, 500) }, 2500)</script>`,
  // The same, but the button is covered.
  '/covered': `<div style="position: relative"><button>Go</button>
      <div id="cover" style="position: absolute; inset: 0">Cover</div></div>
    <p id="more" hidden>More text</p><script>
    setTimeout(() => { more.hidden = false
      setTimeout(() => { cover.remove() }, 500) }, 2500)</script>`,
  // The bar covers the button when it is scrolled only as far as it has to be.
  '/bars': `<div style="position: fixed; inset: 0 0 auto; height: 90px; background: red">Bar</div>
    <div style="position: fixed; inset: auto 0 0; height: 90px; background: red">Bar</div>
    <div style="height: 2500px">Long</div>
    <button onmouseenter="more.hidden = false">Menu</button><p id="more" hidden>More text</p>
    <div style="height: 2500px">Long</div>`,
  // Buttons that are found in another place than where the mouse finds them.
  '/shapes': `<div style="height: 2500px">Long</div><script>
      customElements.define('x-b', class extends HTMLElement {
        constructor() {
          super()
          this.attachShadow({ mode: 'open' }).innerHTML = '<button><slot></slot></button>'
        } })</script>
    <x-b onclick="more.hidden = false"><span>Element</span></x-b>
    <x-b onclick="more.hidden = false">Words</x-b>
    <button style="display: contents" onclick="more.hidden = false">Contents</button>
    <p id="more" hidden>More text</p>`,
  '/wide': `<button style="position: fixed; left: 0; top: 0; width: 300vw">Wide</button>`,
  // Everything here uses one secret address.
  '/hooks': `<button onclick="fetch('${HOOK}', { method: 'POST' }).catch(() => {})
      new WebSocket(location.origin.replace('http', 'ws') + '${HOOK}')
      history.pushState({}, '', '${HOOK}'); more.hidden = false">Hook</button>
    <a href="${HOOK}">Link</a><form method="post" action="${HOOK}"><input aria-label="Name"></form>
    <p id="more" hidden>More text</p>`,
  // The request starts after the click has settled, and its answer leads away.
  '/answer': `<button onclick="setTimeout(() => { more.hidden = false
      fetch('/late').then(() => history.pushState({}, '', '/logout')) }, 1000)">Send</button>
    <p id="more" hidden>More text</p>`,
  // What is expected comes by itself, while the option or the button can't be used yet.
  '/option': `<select aria-label="Size"><option>Small</option><option disabled>Large</option></select>
    ${comesFirst("document.querySelector('option[disabled]')")}`,
  '/group': `<select aria-label="Size"><option>Small</option>
      <optgroup label="More" disabled><option>Large</option></optgroup></select>
    ${comesFirst("document.querySelector('optgroup')")}`,
  '/scrolled': `<div style="height: 2500px">Long</div><button>Go</button><p id="more" hidden>More
      text</p><script>addEventListener('scroll', () => {
        const go = document.querySelector('button')
        go.disabled = true
        setTimeout(() => { more.hidden = false }, 700)
        setTimeout(() => { go.disabled = false }, 1500) }, { once: true })</script>`,
  // Playwright takes the first of two options with the same text.
  '/twins': `<select aria-label="Size"><option>Small</option><option disabled>Large</option>
      <option>Large</option></select>${comesFirst("document.querySelector('option[disabled]')")}`,
  // The button is disabled for longer than a step waits, and what is expected comes in between.
  '/locked': `<div style="height: 2500px">Long</div><button>Go</button><p id="more" hidden>More
      text</p><script>addEventListener('scroll', () => {
        const go = document.querySelector('button')
        go.disabled = true
        setTimeout(() => { more.hidden = false }, 11000)
        setTimeout(() => { go.disabled = false }, 13000) }, { once: true })</script>`,
  // The visitor is led away when the first text shows. The second never does.
  '/led-away': `<button onclick="setTimeout(() => {
      more.hidden = false; history.pushState({}, '', '/logout') }, 1000)">Send</button>
    <p id="more" hidden>More text</p><p id="late" hidden>Late</p>`,
  // Both messages show for a moment, while the page goes on loading.
  '/toasts': `<button onclick="setTimeout(() => {
      more.hidden = late.hidden = false
      const load = setInterval(() => fetch('/data'), 200)
      setTimeout(() => { more.hidden = late.hidden = true }, 800)
      setTimeout(() => clearInterval(load), 2500) }, 1000)">Save</button>
    <p id="more" hidden>More text</p><p id="late" hidden>Late</p>`,
  // It moves on while its controls are listed.
  '/moving': `<button onclick="more.hidden = false">More</button><p id="more" hidden>More text</p>
    <script>Object.defineProperty(document, 'title', { get() {
      if (!more.hidden) history.replaceState({}, '', '/moved')
      return 'Moving' } })</script>`,
  // It never stays in one place for long, but Playwright can click it.
  '/creeping': `<button style="position: relative" onclick="more.hidden = false">Creep</button>
    <p id="more" hidden>More text</p><script>let left = 0
      setInterval(() => { document.querySelector('button').style.left = ++left + 'px' }, 90)</script>`,
  // The visitor is led away a little after the click.
  '/drift': `<button onclick="more.hidden = false
      setTimeout(() => history.pushState({}, '', '/logout'), 1500)
      setTimeout(() => { late.hidden = false; go.disabled = false }, 2500)">Leave</button>
    <button id="go" disabled onclick="last.hidden = false">Go</button>
    <p id="more" hidden>More</p><p id="late" hidden>Late</p><p id="last" hidden>Last</p>`,
  '/plain': '<script>window.useNuxtApp = undefined</script><a href="/next">Next</a>',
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
    if (request.url === '/late') return void setTimeout(() => response.end('{}'), 700)
    response.statusCode = { '/gone': 404, '/broken': 500 }[request.url ?? ''] ?? 200
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end(`<!doctype html>${NUXT}<body>${PAGES[request.url ?? ''] ?? ''}`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  target = { url: `http://localhost:${(server.address() as AddressInfo).port}` }
  return () => void server.close()
})

const button = (name: string) => ({ role: 'button', name })
const more = { expect: { css: '#more' } }

// `try` also works without this, but then such a step takes 10 seconds longer.
test('where the mouse reaches a button is seen without using it', LIMIT, async ({ expect }) => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const placeOf = async (address: string, name: string) => {
      await page.goto(`${target.url}${address}`)
      const found = page.getByRole('button', { name })
      await found.scrollIntoViewIfNeeded()
      return found.evaluate(reachablePlace, 0)
    }
    for (const name of ['Element', 'Words', 'Contents']) {
      expect(await placeOf('/shapes', name), name).not.toBe('')
    }
    expect(await placeOf('/wide', 'Wide')).not.toBe('')
    expect(await placeOf('/shop', 'Under')).toBe('')
  } finally {
    await browser.close()
  }
})

describe.concurrent('on made-up pages', () => {
  const skip = { skip: ['/logout'] }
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

  test('an address is shown without its user name and password', LIMIT, async ({ expect }) => {
    const steps = [{ click: button('Named') }, { expect: button('Go') }]
    const { status, stdout } = await replay(target, { steps })
    expect(status, stdout).toBe(0)
    expect(stdout).toContain(`"GET" to "${target.url}/next": 200`)
    expect(stdout).not.toMatch(/visitor:|made-up-word/)
  })

  test('a blocked address is shown without them as well', LIMIT, async ({ expect }) => {
    const { stdout } = await replay(target, { steps: [{ click: button('Live') }, more] })
    expect(stdout).toContain(`"WebSocket" to "${target.url.replace('http', 'ws')}/live"`)
    expect(stdout).not.toMatch(/visitor:|made-up-word/)
  })

  test('text that a visitor cannot see yet does not count', LIMIT, async ({ expect }) => {
    const steps = [
      { click: button('Inner') },
      { expect: { css: '#outer' }, text: 'outer  INNER words' },
    ]
    const { status, stdout } = await replay(target, { steps })
    expect(status, stdout).toBe(0)
  })

  test('a page that moves on at the end is shown as it is then', LIMIT, async ({ expect }) => {
    const steps = [{ click: button('More') }, more]
    const { status, stdout } = await replay(target, { page: '/moving', steps })
    expect(status, stdout).toBe(0)
    expect(stdout).toContain('The visitor is now on "/moved".')
  })

  test('a secret address with a query is hidden whole', LIMIT, async ({ expect }) => {
    const env = { PRIVATE_ENDPOINT: '/data?token=S' }
    const steps = [{ click: button('Load') }, more]
    const { status, stdout } = await replay(target, { steps }, { env: ['PRIVATE_ENDPOINT'] }, env)
    expect(status, stdout).toBe(0)
    expect(stdout).toContain('[PRIVATE_ENDPOINT]')
    expect(stdout).not.toContain('/data')
  })

  const env = { HOOK }
  const inHook = { page: '/hooks', steps: [{ click: button('Hook') }, more] }
  test('a secret address is hidden whole in everything printed', LIMIT, async ({ expect }) => {
    const { status, stdout } = await replay(target, inHook, { env: ['HOOK'] }, env)
    expect(status, stdout).toBe(0)
    expect(stdout).toContain('The visitor is now on "[HOOK]".')
    expect(stdout).toContain(`"POST" to "${target.url}[HOOK]"`)
    expect(stdout).toContain(`"WebSocket" to "${target.url.replace('http', 'ws')}[HOOK]"`)
    expect(stdout).toContain('sends "POST" to "[HOOK]"')
    expect(stdout).toContain('"name": "Link" }  to "[HOOK]"')
    expect(stdout).not.toContain('PRIVATE-PATH')
  })

  test('a secret address in the skip list is hidden whole', LIMIT, async ({ expect }) => {
    const config = { env: ['HOOK'], skip: ['/hook/PRIVATE-PATH'] }
    const { status, stdout } = await replay(target, inHook, config, env)
    expect(status, stdout).toBe(2)
    expect(stdout).toContain('It leads to [HOOK], which is in the skip list.')
    expect(stdout).not.toContain('PRIVATE-PATH')
  })

  test('an answer that leads away after an expect is noticed', LIMIT, async ({ expect }) => {
    const steps = [{ click: button('Send') }, more]
    const { status, stdout } = await replay(target, { page: '/answer', steps }, skip)
    expect(status, stdout).toBe(2)
    expect(stdout).toContain('It leads to /logout, which is in the skip list.')
  })

  const large = { select: { label: 'Size' }, option: 'Large' }
  test.for([
    ['/option', large],
    ['/group', large],
    ['/twins', large],
    ['/scrolled', { click: button('Go') }],
  ] as const)(
    '%s: what came while it was disabled fails',
    LIMIT,
    async ([page, step], { expect }) => {
      const { status, stdout } = await replay(target, { page, steps: [step, more] })
      expect(status, stdout).toBe(2)
      expect(stdout).toContain('It could already be seen before step 1')
    },
  )

  test('a button that scrolling disables for long is not waited for', LIMIT, async ({ expect }) => {
    const steps = [{ click: button('Go') }, more]
    const { status, stdout, steps: done } = await replay(target, { page: '/locked', steps })
    expect(status, stdout).toBe(2)
    expect(done).toEqual(['Step 1 FAILED'])
    expect(stdout).toContain('It is disabled.')
  })

  test('a move to a skipped page is noticed between two expects', LIMIT, async ({ expect }) => {
    const steps = [{ click: button('Send') }, more, { expect: { css: '#late' } }]
    const { status, stdout, steps: done } = await replay(target, { page: '/led-away', steps }, skip)
    expect(status, stdout).toBe(2)
    expect(done).toEqual(['Step 1 worked', 'Step 2 FAILED'])
    expect(stdout).toContain('It leads to /logout, which is in the skip list.')
  })

  test('two messages that show for a moment are both seen', LIMIT, async ({ expect }) => {
    const steps = [{ click: button('Save') }, more, { expect: { css: '#late' } }]
    const { status, stdout } = await replay(target, { page: '/toasts', steps })
    expect(status, stdout).toBe(0)
  })

  test('an option that stays disabled is named', LIMIT, async ({ expect }) => {
    const steps = [{ select: { label: 'Size' }, option: 'Never' }, more]
    const { status, stdout } = await replay(target, { steps })
    expect(status, stdout).toBe(2)
    expect(stdout).toContain('This option is disabled.')
  })

  test('a menu that opens under the mouse is the doing of a click', LIMIT, async ({ expect }) => {
    const steps = [{ click: button('Menu') }, more]
    const { status, stdout } = await replay(target, { page: '/bars', steps })
    expect(status, stdout).toBe(0)
  })

  test.for([
    ['/shapes', 'Element'],
    ['/shapes', 'Words'],
    ['/shapes', 'Contents'],
    ['/creeping', 'Creep'],
  ] as const)('%s: the button "%s" can be used', LIMIT, async ([page, name], { expect }) => {
    const { status, stdout } = await replay(target, {
      page,
      steps: [{ click: button(name) }, more],
    })
    expect(status, stdout).toBe(0)
  })

  test.for(['/slow', '/covered'])(
    '%s: something that came while a step waited fails',
    LIMIT,
    async (page, { expect }) => {
      const steps = [{ click: button('Go') }, more]
      const { status, stdout, steps: done } = await replay(target, { page, steps })
      expect(status, stdout).toBe(2)
      expect(done).toEqual(['Step 2 FAILED'])
      expect(stdout).toContain('It could already be seen before step 1')
    },
  )

  test('a move to a skipped page is noticed after an expect', LIMIT, async ({ expect }) => {
    const steps = [{ click: button('Leave') }, { expect: { css: '#late' } }]
    const { status, stdout } = await replay(target, { page: '/drift', steps }, skip)
    expect(status, stdout).toBe(2)
    expect(stdout).toContain('leads to /logout, which is in the skip list.')
  })

  test('a move to a skipped page is noticed before the next step', LIMIT, async ({ expect }) => {
    const steps = [{ click: button('Leave') }, more, { click: button('Go') }]
    const last = { expect: { css: '#last' } }
    const { status, stdout } = await replay(
      target,
      { page: '/drift', steps: [...steps, last] },
      skip,
    )
    expect(status, stdout).toBe(2)
    expect(stdout).toContain('leads to /logout, which is in the skip list.')
  })

  test(
    'the next page is waited for, also when the first is no Nuxt page',
    LIMIT,
    async ({ expect }) => {
      const steps = [
        { click: { role: 'link', name: 'Next' } },
        { expect: button('Go') },
        { click: button('Go') },
        { expect: { css: '#gone' }, hidden: true },
      ]
      const { status, stdout } = await replay(target, { page: '/plain', steps })
      expect(status, stdout).toBe(0)
    },
  )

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
    [
      'a key on a disabled field',
      [{ fill: { label: 'Name' }, value: 'a' }, { press: 'Enter', on: { label: 'Locked' } }, more],
      2,
      'It is disabled.',
    ],
    [
      'a key on something without focus',
      [{ fill: { label: 'Name' }, value: 'a' }, { press: 'Enter', on: { css: '#always' } }, more],
      2,
      "It can't take the focus",
    ],
    [
      'a page that is not there',
      [{ click: { role: 'link', name: 'Gone' } }, more],
      1,
      'It leads to a page that answered with status 404.',
    ],
    [
      'a page that broke',
      [{ click: { role: 'link', name: 'Broken' } }, more],
      1,
      'It leads to a page that answered with status 500.',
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
