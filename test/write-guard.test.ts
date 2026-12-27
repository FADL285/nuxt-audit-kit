import http from 'node:http'
import http2 from 'node:http2'
import type { AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Browser } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { WEBMCP_BROWSER } from '../src/browser/guarded-page.js'
import { GUARDED_BROWSER, WriteGuard } from '../src/browser/write-guard.js'
import { openGate } from '../src/checks/browser-memory/gate.js'
import { launch } from '../src/checks/browser-memory/index.js'
import { makeCertificate, tempFolder } from './stand-ins.js'

const SCRIPTS: Record<string, string> = {
  '/worker.js': `
    fetch('/write/from-worker', { method: 'POST', body: 'a' }).catch(() => {})
    try { new WebSocket(location.origin.replace('http', 'ws') + '/socket/from-worker') } catch {}
    new Worker('/nested.js')`,
  '/nested.js': `
    fetch('/write/from-nested', { method: 'POST', body: 'a' }).catch(() => {})
    try { new WebSocket(location.origin.replace('http', 'ws') + '/socket/from-nested') } catch {}`,
  '/shared.js': "fetch('/write/from-shared', { method: 'POST', body: 'a' })",
  '/service.js': `self.addEventListener('install', (event) =>
    event.waitUntil(fetch('/write/from-service', { method: 'POST', body: 'a' })))`,
}

type Server = Awaited<ReturnType<typeof startRecorder>>

/** Remembers every request that isn't an ordinary read, and every WebSocket. */
async function startRecorder(secure: boolean, policy?: string) {
  const arrived: string[] = []
  const answer = (request: http.IncomingMessage, response: http.ServerResponse) => {
    const { method, url = '' } = request
    if (method !== 'GET') arrived.push(`${method} ${url}`)
    const script = SCRIPTS[url]
    response.setHeader('access-control-allow-origin', '*')
    response.setHeader('access-control-allow-headers', '*')
    response.setHeader('content-type', script ? 'text/javascript' : 'text/html')
    if (policy) response.setHeader('content-security-policy', policy)
    if (url === '/moved') response.writeHead(307, { location: '/graphql?query=mutation%7Ba%7D' })
    response.end(script ?? '<!doctype html><title>Page</title><body>page')
  }
  let server: http.Server
  if (secure) {
    const options = { ...makeCertificate(tempFolder(afterAll)), allowHTTP1: true }
    server = http2.createSecureServer(options, answer as never) as never
  } else {
    server = http.createServer(answer)
  }
  server.on('upgrade', (request, socket) => {
    arrived.push(`WebSocket ${request.url}`)
    socket.destroy()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { arrived, origin: `${secure ? 'https' : 'http'}://localhost:${port}`, server }
}

let plain: Server
let secure: Server
let guard: WriteGuard
let browser: Browser
beforeAll(async () => {
  plain = await startRecorder(false)
  secure = await startRecorder(true)
  // The gate reports to the guard of the test that is running.
  const gate = await openGate([], {
    policy: new WriteGuard([]).policy,
    stops: (request) => guard.stops(request),
  })
  browser = await launch(gate, [...GUARDED_BROWSER, WEBMCP_BROWSER])
  return async () => {
    await browser.close()
    gate.close()
    plain.server.close()
    secure.server.close()
  }
})

/**
 * Runs a script in a page behind the guard, and says what was blocked and what arrived. The browser
 * takes a made-up certificate only when `trusted` is on HTTPS.
 */
async function attempt(script: string, server: Server, waitMs = 600, trusted = server) {
  guard = new WriteGuard([])
  server.arrived.length = 0
  const context = await guard.newContext(browser, trusted.origin)
  const page = await context.newPage()
  await page.goto(`${server.origin}/start`)
  const answer = await page.evaluate(script).catch((error) => String(error))
  // Once something is blocked, a request that got through would arrive at about the same time.
  const end = Date.now() + waitMs
  while (Date.now() < end && guard.blocked.length === 0) await sleep(20)
  await sleep(150)
  const address = page.url().slice(server.origin.length)
  await context.close()
  await sleep(100)
  const blocked = guard.blocked.map(({ write }) => {
    const { host, pathname } = new URL(write.address)
    return `${write.method} ${host === new URL(server.origin).host ? '' : host}${pathname}`
  })
  return { answer, address, blocked: blocked.sort(), arrived: [...server.arrived] }
}

const form = (attributes: string) =>
  `document.body.innerHTML = '<iframe name="inside"></iframe><form method="post" ${attributes}><input name="a" value="b"></form>';
   document.forms[0].submit()`
const leave = (send: string, event = 'pagehide') =>
  `addEventListener('${event}', () => { ${send} }); location.href = '/next'`
const SOCKET = "location.origin.replace('http', 'ws') + '/socket/a'"

const WAYS: [name: string, script: string, blocked: string[]][] = [
  ['fetch', "fetch('/write/a', { method: 'POST', body: 'a' })", ['POST /write/a']],
  ['fetch with PUT', "fetch('/write/a', { method: 'PUT', body: 'a' })", ['PUT /write/a']],
  [
    'fetch without CORS',
    "fetch('/write/a', { method: 'POST', mode: 'no-cors' })",
    ['POST /write/a'],
  ],
  [
    'XHR',
    "const x = new XMLHttpRequest(); x.open('DELETE', '/write/a'); x.send()",
    ['DELETE /write/a'],
  ],
  ['a form', form('action="/write/a"'), ['POST /write/a']],
  ['a form to a new tab', form('action="/write/a" target="_blank"'), ['POST /write/a']],
  ['a form to a frame', form('action="/write/a" target="inside"'), ['POST /write/a']],
  ['sendBeacon', "navigator.sendBeacon('/write/a', 'a')", ['POST /write/a']],
  ['a WebSocket', `new WebSocket(${SOCKET}); 0`, ['WebSocket /socket/a']],
  [
    'a WebSocket of a new frame',
    `const f = document.createElement('iframe'); document.body.append(f); new f.contentWindow.WebSocket(${SOCKET}); 0`,
    ['WebSocket /socket/a'],
  ],
  [
    'a popup',
    "const p = open('/next'); setTimeout(() => p.fetch('/write/a', { method: 'POST' }), 200); 0",
    ['POST /write/a'],
  ],
  [
    'a popup that writes when it opens',
    `open(URL.createObjectURL(new Blob(['<script>fetch("' + location.origin + '/write/a", { method: "POST" })</' + 'script>'], { type: 'text/html' })), '', 'noopener'); 0`,
    ['POST /write/a'],
  ],
  [
    'a link with a ping',
    `document.body.innerHTML = '<a href="/next" ping="/write/a">a</a>'; document.querySelector('a').click()`,
    ['POST /write/a'],
  ],
  [
    'a link with a ping while leaving',
    `document.body.innerHTML = '<a href="/other" ping="/write/a">a</a>'; ${leave("document.querySelector('a').click()")}`,
    ['POST /write/a'],
  ],
  [
    'a link with a broken ping before the real one, while leaving',
    `document.body.innerHTML = '<a href="/other" ping="https://[ /write/a">a</a>'; ${leave("document.querySelector('a').click()")}`,
    ['POST /write/a'],
  ],
  [
    'a beacon while leaving',
    leave("navigator.sendBeacon('/write/a?token=S', 'a')"),
    ['POST /write/a'],
  ],
  [
    "a beacon of the browser's own function while leaving",
    leave("Navigator.prototype.sendBeacon.call(navigator, '/write/a', 'a')"),
    ['POST /write/a'],
  ],
  [
    'a beacon of an inner frame while leaving',
    `const f = document.createElement('iframe'); f.src = '/frame'; document.body.append(f)
     f.onload = () => { ${leave("f.contentWindow.navigator.sendBeacon('/write/a', 'a')")} }; 0`,
    ['POST /write/a'],
  ],
  [
    "a kept-alive request of another frame's making while leaving",
    `const f = document.createElement('iframe'); document.body.append(f)
     const Other = f.contentWindow.Request
     const request = new Other(location.origin + '/write/a', { method: 'POST', body: 'a', keepalive: true })
     ${leave('fetch(request).catch(() => {})')}`,
    ['POST /write/a'],
  ],
  [
    'a beacon when hidden by leaving',
    leave("navigator.sendBeacon('/write/a', 'a')", 'visibilitychange'),
    ['POST /write/a'],
  ],
  [
    'a kept-alive fetch while leaving',
    leave("fetch('/write/a', { method: 'POST', body: 'a', keepalive: true }).catch(() => {})"),
    ['POST /write/a'],
  ],
]

describe.each([
  ['http', () => plain],
  ['https', () => secure],
] as const)('over %s', (protocol, server) => {
  test.each(WAYS)('%s is blocked and named', async (_, script, expected) => {
    const { blocked, arrived } = await attempt(script, server())
    expect(arrived).toEqual([])
    expect(blocked).toEqual(expected)
  })

  test('a worker inside a worker', async () => {
    const { blocked, arrived } = await attempt("new Worker('/worker.js'); 0", server(), 800)
    expect(arrived.filter((entry) => entry.startsWith('POST'))).toEqual([])
    expect(blocked).toEqual(
      expect.arrayContaining(['POST /write/from-nested', 'POST /write/from-worker']),
    )
    // Over TLS these can't be seen, as the guard says.
    if (protocol === 'https') return
    expect(arrived).toEqual([])
    expect(blocked).toEqual(
      expect.arrayContaining(['WebSocket /socket/from-nested', 'WebSocket /socket/from-worker']),
    )
  })

  test.each([
    [
      'XHR while leaving',
      leave("const x = new XMLHttpRequest(); x.open('POST', '/write/a'); x.send('a')"),
    ],
    ['a plain fetch while leaving', leave("fetch('/write/a', { method: 'POST', body: 'a' })")],
    ['a shared worker', "new SharedWorker('/shared.js'); 0"],
    ['a service worker', "navigator.serviceWorker.register('/service.js'); 0"],
    [
      'a service worker of a frame',
      `const f = document.createElement('iframe'); f.src = '/frame'; document.body.append(f)
       f.onload = () => f.contentWindow.navigator.serviceWorker.register('/service.js'); 0`,
    ],
    ['fetchLater', "fetchLater('/write/a', { method: 'POST', activateAfter: 0 }); 0"],
    ['a WebSocketStream', `new WebSocketStream(${SOCKET}); 0`],
    [
      'a popup that is still empty',
      "const p = open(''); p.fetch(location.origin + '/write/a', { method: 'POST' }).catch(() => {}); 0",
    ],
    [
      'a beacon when the tab is closed',
      "addEventListener('pagehide', () => navigator.sendBeacon('/write/a', 'a')); 0",
    ],
    [
      'a frame that is removed after its request',
      `const f = document.createElement('iframe'); f.src = '/frame'; document.body.append(f)
       f.onload = () => { f.contentWindow.fetch('/write/a', { method: 'POST', keepalive: true }); f.remove() }; 0`,
    ],
  ])('%s delivers nothing', async (_, script) => {
    expect((await attempt(script, server())).arrived).toEqual([])
  })

  test('a GraphQL query arrives, and a mutation does not', async () => {
    const send = (query: string) =>
      `fetch('/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '${query}' }) }).then((r) => r.status)`
    const read = await attempt(send('query Products { a }'), server())
    expect(read).toMatchObject({ answer: 200, blocked: [], arrived: ['POST /graphql'] })
    const write = await attempt(send('mutation Buy { a }'), server())
    expect(write).toMatchObject({ blocked: ['POST /graphql'], arrived: [] })
    expect(guard.blocked[0]?.write).toMatchObject({ kind: 'mutation', operation: 'Buy' })
  })

  test('a GraphQL body in a Blob is only sent when it can be read', async () => {
    const script = `fetch('/graphql', { method: 'POST', body: new Blob([JSON.stringify({ query: 'mutation { a }' })]) })`
    const { arrived, blocked } = await attempt(script, server())
    expect(arrived).toEqual([])
    expect(blocked).toEqual(['POST /graphql'])
  })
})

test.each([
  ['http', () => plain],
  ['https', () => secure],
] as const)('over %s, a query that is redirected to a write is named', async (protocol, server) => {
  const script = `fetch('/moved', { method: 'POST', body: '{"query":"{ a }"}' }).catch(() => {})`
  const { arrived, blocked } = await attempt(script, server())
  const isStopped = protocol === 'http'
  expect(arrived).toHaveLength(isStopped ? 1 : 2)
  expect(blocked).toEqual(isStopped ? ['POST /graphql'] : [])
  expect(guard.sent.map(({ write }) => write.address)).toEqual(
    isStopped ? [] : [`${secure.origin}/graphql`],
  )
})

test('a WebSocket over TLS from a worker of an app on HTTP', async () => {
  const address = `${secure.origin.replace('https', 'wss')}/socket/a?token=S`
  secure.arrived.length = 0
  const script = `new Worker(URL.createObjectURL(new Blob(["new WebSocket('${address}')"]))); 0`
  const { blocked } = await attempt(script, plain)
  expect(secure.arrived).toEqual([])
  expect(blocked).toEqual([`WebSocket ${new URL(secure.origin).host}/socket/a`])
})

test("an app's own policy still counts, and reads over HTTPS go on", async () => {
  const strict = await startRecorder(false, "connect-src 'self'")
  const read = (url: string) => `fetch('${url}').then((r) => r.status, () => 'refused')`
  expect((await attempt(read('/data'), strict)).answer).toBe(200)
  // The same read arrives from a page without that policy, so nothing else refuses it.
  const overTls = read(`${secure.origin}/data`)
  expect(await attempt(overTls, plain, 600, secure)).toMatchObject({ answer: 200, blocked: [] })
  expect((await attempt(overTls, strict, 600, secure)).answer).toBe('refused')
  strict.server.close()
})

test('a stopped form leaves the page where it was', async () => {
  expect((await attempt(form('action="/write/a"'), plain)).address).toBe('/start')
})

test('the same write is named once, with a count', async () => {
  const script = "for (let i = 0; i < 3; i++) navigator.sendBeacon('/write/a?n=' + i)"
  await attempt(script, plain)
  expect(guard.blocked).toMatchObject([{ count: 3 }])
})

test('ordinary reads go on, also to a server on another port', async () => {
  const other = await startRecorder(false)
  const script = `fetch('${other.origin}/data').then((response) => response.status)`
  expect(await attempt(script, plain)).toMatchObject({ answer: 200, blocked: [] })
  other.server.close()
})

test('a page can not switch the guard off with an event of its own', async () => {
  const script = leave(
    "dispatchEvent(new Event('pageshow')); navigator.sendBeacon('/write/a', 'a')",
  )
  const { arrived, blocked } = await attempt(script, secure)
  expect(arrived).toEqual([])
  expect(blocked).toEqual(['POST /write/a'])
})
