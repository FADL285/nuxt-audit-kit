import assert from 'node:assert/strict'
import { once } from 'node:events'
import { after, before, describe, type TestContext, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { type Browser, chromium } from 'playwright'
import { changePage, readBrowser, spawnServer, startServer, visit } from './helpers.ts'

const FIXED = ['/en', '/en/about', '/en/shipping', '/en/contact', '/en/faq']

function products(from: number, count: number) {
  return Array.from(
    { length: count },
    (_, i) => `/en/products/${String(from + i).padStart(4, '0')}`,
  )
}

// Three parts, visited in this order once the first pages have been used for a while.
const PARTS = {
  // Ten new pages, as in a warm-up of 5 rounds with 2 fresh pages each.
  fill: products(100, 10),
  // The same ten again, four times.
  repeat: Array.from({ length: 4 }, () => products(100, 10)).flat(),
  // Forty new pages.
  fresh: products(200, 40),
}

type Side = 'server' | 'browser'
type Part = keyof typeof PARTS

// The parts in which each mode has to grow. Every other part has to stay flat.
const GROWS: Record<string, Partial<Record<Side, Part[]>>> = {
  clean: {},
  'browser-leak': { browser: ['fill', 'repeat', 'fresh'] },
  'browser-leak-fresh': { browser: ['fill', 'fresh'] },
  'server-leak': { server: ['fill', 'repeat', 'fresh'] },
  'server-leak-fresh': { server: ['fill', 'fresh'] },
  'bounded-cache': { browser: ['fill'], server: ['fill'] },
}

// What a planted leak keeps for one visit.
const PLANTED: Record<Side, Record<string, number>> = {
  server: { heap: 100_000, external: 100_000 },
  browser: { heap: 100_000, nodes: 21, listeners: 1 },
}

let browser: Browser
before(async () => {
  browser = await chromium.launch()
})
after(() => browser?.close())

async function start(t: TestContext, mode: string) {
  const server = await startServer(mode)
  t.after(() => server.stop())
  return server
}

async function get(url: string) {
  const response = await fetch(url, { headers: { accept: 'text/html' } })
  return { status: response.status, html: await response.text() }
}

async function openPage(origin: string, path = '/en') {
  const page = await browser.newPage()
  const requested: string[] = []
  page.on('request', (request) => requested.push(request.url()))
  await page.goto(origin + path, { waitUntil: 'networkidle' })
  return { page, requested }
}

/** Visits every part, and checks after each one that memory grew only where it should. */
async function checkGrowth(
  t: TestContext,
  side: Side,
  mode: string,
  walk: (paths: string[]) => Promise<Record<string, unknown>>,
) {
  const inUse = ['/en', '/en/about', '/en/products/0001']
  let earlier = await walk(Array.from({ length: 20 }, () => inUse).flat())
  for (const [part, paths] of Object.entries(PARTS)) {
    const now = await walk(paths)
    for (const [metric, perVisit] of Object.entries(PLANTED[side])) {
      const share = (Number(now[metric]) - Number(earlier[metric])) / (paths.length * perVisit)
      const message = `${mode}, ${side} ${metric}, ${part}: grew ${share.toFixed(2)} of a leak`
      t.diagnostic(message)
      // The cache already holds three pages when the filling part starts, so it grows by 0.7.
      if (GROWS[mode]?.[side]?.includes(part as Part)) assert.ok(share > 0.5, message)
      else assert.ok(share < 0.2, message)
    }
    earlier = now
  }
}

describe('memory', { concurrency: 4 }, () => {
  for (const mode of Object.keys(GROWS)) {
    test(`${mode} on the server`, async (t) => {
      const server = await start(t, mode)
      await checkGrowth(t, 'server', mode, async (paths) => {
        for (const path of paths) assert.equal((await get(server.origin + path)).status, 200, path)
        return server.read()
      })
      assert.deepEqual((await server.read()).connections, [], 'the server opened connections')
    })

    test(`${mode} in the browser`, async (t) => {
      const server = await start(t, mode)
      const { page, requested } = await openPage(server.origin)
      await checkGrowth(t, 'browser', mode, async (paths) => {
        for (const path of [...paths, '/en']) await visit(page, path)
        return readBrowser(page)
      })
      assert.ok(requested.length > 0)
      const remote = requested.filter((url) => new URL(url).origin !== server.origin)
      assert.deepEqual(remote, [], 'the browser made remote requests')
      assert.deepEqual((await server.read()).connections, [], 'the server opened connections')
    })
  }
})

test('clean mode serves every page, and the pages link to each other', async (t) => {
  const { origin } = await start(t, 'clean')
  assert.equal((await fetch(origin)).url, `${origin}/en`)

  const ids = products(1, 2000)
  const sizes: number[] = []
  for (const path of [...FIXED, ids[0], ids[999], ids[1999]] as string[]) {
    const { status, html } = await get(origin + path)
    assert.equal(status, 200, path)
    assert.ok(html.includes(`data-page="${path}"`), path)
    for (const link of [...FIXED, ids[0]]) assert.ok(html.includes(`href="${link}"`), path)
    if (path.includes('products')) sizes.push(html.length)
  }
  assert.ok(Math.max(...sizes) - Math.min(...sizes) < 200, `product page sizes: ${sizes}`)
  assert.equal((await get(`${origin}/en/products/2001`)).status, 404)

  const { page } = await openPage(origin)
  await page.click('main a[href="/en/products/0007"]')
  await page.locator('main[data-page="/en/products/0007"]').waitFor()
  await page.click('text=Next product')
  await page.locator('main[data-page="/en/products/0008"]').waitFor()
  for (const path of FIXED) await visit(page, path)
})

test('the menu, the note and the form work, and the list goes on', async (t) => {
  const { origin } = await start(t, 'clean')
  const { page } = await openPage(origin, '/en/actions')
  const link = page.getByRole('link', { name: 'Shipping costs' })
  assert.equal(await link.count(), 0)
  await page.getByRole('button', { name: 'Menu' }).click()
  await link.waitFor()
  await page.getByText('Read the note').click()
  await page.getByText('The note is open.').waitFor()
  await page.getByLabel('Name').fill('Ada')
  await page.getByLabel('Email').fill('ada@shop.test')
  await page.getByRole('button', { name: 'Send' }).click()
  await page.getByText('Message 1 was sent.').waitFor()

  const { page: list } = await openPage(origin, '/en/endless')
  for (const item of ['Item 20', 'Item 40', 'Item 60']) {
    await list.getByText(item, { exact: true }).scrollIntoViewIfNeeded()
  }
})

describe('broken mode', () => {
  test('has a server error on the about page', async (t) => {
    const { origin } = await start(t, 'broken')
    assert.equal((await get(`${origin}/en/about`)).status, 500)

    // The page itself opens, so only the failed request gives it away.
    const { page } = await openPage(origin)
    const failed: number[] = []
    page.on('response', (response) => response.status() >= 500 && failed.push(response.status()))
    await visit(page, '/en/about')
    // More than one, because Nuxt tries a failed request again.
    assert.ok(failed.length > 0)
  })

  test('has an error page in place of the FAQ', async (t) => {
    const { origin } = await start(t, 'broken')
    const { status, html } = await get(`${origin}/en/faq`)
    assert.equal(status, 404)
    assert.ok(html.includes('data-page="error"'))

    const { page } = await openPage(origin)
    const failed: number[] = []
    page.on('response', (response) => response.status() >= 400 && failed.push(response.status()))
    await changePage(page, '/en/faq').catch(() => {})
    await page.locator('main[data-page="error"]').waitFor()
    assert.deepEqual(failed, [], 'only the error page gives it away')
  })

  test('has a change to the contact page that never finishes', async (t) => {
    const { origin } = await start(t, 'broken')
    assert.equal((await get(`${origin}/en/contact`)).status, 200)

    const { page } = await openPage(origin)
    const change = changePage(page, '/en/contact').then(
      () => 'finished',
      () => 'failed',
    )
    assert.equal(await Promise.race([change, wait(3000, 'waiting')]), 'waiting')
    assert.equal(page.url(), `${origin}/en`)
    assert.equal(await page.locator('main').getAttribute('data-page'), '/en')
  })
})

test('an unknown mode stops the server', async () => {
  const child = spawnServer('cleen')
  let output = ''
  child.stderr?.on('data', (chunk) => {
    output += chunk
  })
  const [code] = await once(child, 'close')
  assert.equal(code, 1)
  assert.match(output, /Unknown NUXT_PUBLIC_SAMPLE_MODE "cleen"/)
})
