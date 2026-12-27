import { setTimeout as sleep } from 'node:timers/promises'
import type { Browser, BrowserContext, CDPSession, Page, Request } from 'playwright-core'
import { isRefusal, noteRefusal, type RefusedData } from '../../pages/data-requests.js'
import { readNuxtErrors } from '../../pages/nuxt-errors.js'
import { pageKey } from '../../pages/plan.js'
import { cleanMessage } from '../../runner/hide-env-values.js'
import type { Gate } from './gate.js'
import { changePage, connectToRouter, look } from './in-page.js'

const OPEN_TIMEOUT_MS = 30_000
const VISIT_TIMEOUT_MS = 15_000
/** A script that never ends keeps the page from answering anything. */
const ANSWER_TIMEOUT_MS = 15_000
const POLL_MS = 20
/** How long no request may be open after a visit, and before a reading. */
const QUIET_MS = { visit: 100, reading: 500 }
const COLLECTIONS = 4
const COLLECTION_PAUSE_MS = 100
const READ_ATTEMPTS = 3
/** These stay open for as long as the page likes, so they say nothing about whether it is ready. */
const ENDLESS = ['eventsource', 'websocket', 'media', 'ping']
/** What a page asks for in order to show something, unlike images and outside scripts. */
const DATA = ['fetch', 'xhr']

export type BrowserReading = Record<'jsHeap' | 'domNodes' | 'eventListeners', number>

/** What happened to the pages' data without making the run invalid. */
export class DataNotes {
  /** Hosts that weren't allowed, although a page asked them for data. */
  readonly blocked = new Set<string>()
  /** Pages whose data failed in the browser, perhaps only because a request was blocked. */
  readonly unclear = new Set<string>()
  readonly refused: RefusedData = {}
}

/** One tab in a browser context of its own. Everything it does throws when it can't be trusted. */
const pageOf = (url: string) => {
  const { origin, pathname, search } = new URL(url)
  return origin + pageKey(pathname + search)
}

export class Tab {
  readonly #origin: string
  readonly #gate: Gate
  readonly #data: DataNotes
  readonly #secrets: readonly string[]
  /** The address that first led to each page. */
  readonly #firstPaths = new Map<string, string>()
  readonly #context: BrowserContext
  readonly #page: Page
  readonly #devtools: CDPSession
  readonly #open = new Set<Request>()
  #requests = 0
  #lastRequestAt = 0
  #lastRequest: Request | undefined
  #path = ''
  /** True when a data request was blocked since the current page was asked for. */
  #blockedHere = false
  /** Failed data that a blocked request may explain. Nuxt keeps it while something still uses it. */
  #excused = new Set<string>()
  #opened = false
  #problem: string | undefined

  private constructor(
    origin: string,
    gate: Gate,
    data: DataNotes,
    secrets: readonly string[],
    page: Page,
    devtools: CDPSession,
  ) {
    this.#origin = origin
    this.#gate = gate
    this.#data = data
    this.#secrets = secrets
    this.#context = page.context()
    this.#page = page
    this.#devtools = devtools
    this.#watch()
  }

  /** Opens the first page the ordinary way, and waits for the app to take over. */
  static async open(
    browser: Browser,
    origin: string,
    path: string,
    gate: Gate,
    data: DataNotes,
    secrets: readonly string[],
  ): Promise<Tab> {
    // A local app often has a certificate of its own making.
    const context = await browser.newContext({ ignoreHTTPSErrors: origin.startsWith('https:') })
    const page = await context.newPage()
    const tab = new Tab(origin, gate, data, secrets, page, await context.newCDPSession(page))
    await tab.#start(path)
    return tab
  }

  /** Moves to a page with the app's own router, and confirms that it really opened. */
  async visit(path: string): Promise<void> {
    this.#path = path
    this.#blockedHere = false
    const before = pageOf(this.#page.url())
    try {
      await within(VISIT_TIMEOUT_MS, this.#page.evaluate(changePage, path))
    } catch (error) {
      this.#check()
      throw error instanceof TimeoutError
        ? new Error(`${path} didn't open within ${VISIT_TIMEOUT_MS / 1000} seconds.`)
        : new Error(`${path} didn't open: ${this.#firstLine(error)}`)
    }
    await this.#settle(QUIET_MS.visit)
    await this.#confirm()
    // The order of the visits never asks for the same page twice in a row.
    if (pageOf(this.#page.url()) === before) {
      throw new Error(
        `${path} didn't open: the app stayed on the page that was already open. If two addresses in the config lead to that page, remove one of them.`,
      )
    }
    this.#noteOpened()
  }

  /** A page that also opens under another address of the config would be counted as two. */
  #noteOpened(): void {
    const opened = pageOf(this.#page.url())
    const first = this.#firstPaths.get(opened) ?? this.#path
    this.#firstPaths.set(opened, first)
    if (pageKey(first) === pageKey(this.#path)) return
    throw new Error(
      `${this.#path} leads to the same page as ${first}. Remove one of them from the config.`,
    )
  }

  async read(): Promise<BrowserReading> {
    const deadline = Date.now() + VISIT_TIMEOUT_MS
    for (let attempt = 1; ; attempt++) {
      await this.#settle(QUIET_MS.reading)
      const requestsBefore = this.#requests
      const reading = await this.#measure()
      // Something may have gone wrong while waiting, or the app may have added a query only now.
      await this.#confirm()
      this.#noteOpened()
      // A request that came in meanwhile leaves memory behind, so try again when it's done. A page
      // that asks for something all the time never gets quiet, so that is only tried a few times.
      if (this.#open.size === 0) {
        if (this.#requests === requestsBefore || attempt >= READ_ATTEMPTS) return reading
      } else if (Date.now() > deadline) {
        throw new Error(`${this.#path} was still making requests when its memory was read.`)
      }
    }
  }

  async #measure(): Promise<BrowserReading> {
    // Chromium keeps what the app logs for its developer tools, which a visitor doesn't have open.
    await this.#answer(this.#devtools.send('Runtime.discardConsoleEntries'))
    // One pass can free what kept other things alive, so a single one isn't enough.
    for (let pass = 0; pass < COLLECTIONS; pass++) {
      await this.#answer(this.#devtools.send('HeapProfiler.collectGarbage'))
      await sleep(COLLECTION_PAUSE_MS)
    }
    const { usedSize } = await this.#answer(this.#devtools.send('Runtime.getHeapUsage'))
    const { nodes, jsEventListeners } = await this.#answer(
      this.#devtools.send('Memory.getDOMCounters'),
    )
    return { jsHeap: usedSize, domNodes: nodes, eventListeners: jsEventListeners }
  }

  close(): Promise<void> {
    return this.#context.close()
  }

  async #start(path: string): Promise<void> {
    this.#path = path
    const response = await this.#page
      .goto(this.#origin + path, { timeout: OPEN_TIMEOUT_MS })
      .catch((error) => {
        throw new Error(`${path} didn't open: ${this.#firstLine(error)}`)
      })
    this.#check()
    const status = response?.status() ?? 0
    if (status !== 200) throw new Error(`${path} answered with status ${status}.`)

    // Judged here, because the app can clear these later, and no blocked request explains them.
    const html = response ? await this.#answer(response.text().catch(() => '')) : ''
    const errors = readNuxtErrors(html)
    if (errors?.errorPage) throw new Error(`${path} showed the error page.`)
    for (const status of Object.values(errors?.dataErrors ?? {})) {
      if (!isRefusal(status)) throw this.#failedData(status)
      noteRefusal(this.#data.refused, path, status)
    }

    const deadline = Date.now() + VISIT_TIMEOUT_MS
    while (!(await this.#answer(this.#page.evaluate(connectToRouter)))) {
      if (Date.now() > deadline) {
        throw new Error(
          `${path} opened, but the app's router can't be reached. Check that this is a Nuxt 4 app with pages, and that its scripts run in the browser.`,
        )
      }
      await sleep(POLL_MS)
    }
    this.#opened = true
    await this.#settle(QUIET_MS.visit)
    await this.#confirm()
    this.#noteOpened()
  }

  #watch(): void {
    const page = this.#page
    page.on('request', (request) => {
      if (this.#opened && request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        this.#problem ??= `${this.#path} loaded a new document instead of changing page inside the tab.`
      }
    })
    // Only the context also reports what the app's service worker asks for.
    const context = this.#context
    context.on('request', (request) => {
      if (ENDLESS.includes(request.resourceType())) return
      this.#requests++
      this.#open.add(request)
      this.#lastRequest = request
      this.#lastRequestAt = Date.now()
    })
    const end = (request: Request) => {
      if (this.#open.delete(request)) this.#lastRequestAt = Date.now()
    }
    context.on('requestfinished', end)
    context.on('requestfailed', (request) => {
      end(request)
      const { origin, pathname, protocol, hostname, port } = new URL(request.url())
      const host = `${hostname}:${port || (protocol === 'http:' ? 80 : 443)}`
      const forData = DATA.includes(request.resourceType())
      if (this.#gate.blocked.has(host)) {
        if (!forData) return
        this.#data.blocked.add(host)
        this.#blockedHere = true
        return
      }
      const reason = request.failure()?.errorText ?? ''
      // The browser itself drops requests when a page is left. That isn't a failure.
      if (!/^net::(?!ERR_(ABORTED|BLOCKED|CACHE))/.test(reason)) return
      if (origin !== this.#origin && !forData) return
      const from = origin === this.#origin ? `${pathname} from the app` : origin + pathname
      this.#problem ??= `${this.#path} couldn't load ${from}: ${reason}.`
    })
    context.on('response', (response) => {
      const status = response.status()
      const forData = DATA.includes(response.request().resourceType())
      if (forData && isRefusal(status)) noteRefusal(this.#data.refused, this.#path, status)
      if (status < 400 || isRefusal(status)) return
      // Without the query, which may hold a token.
      const { origin, pathname } = new URL(response.url())
      if (origin !== this.#origin && !forData) return
      const from = origin === this.#origin ? pathname : origin + pathname
      this.#problem ??= `${this.#path} couldn't load ${from}: it answered with status ${status}.`
    })
    page.on('crash', () => {
      this.#problem ??= `The tab crashed on ${this.#path}.`
    })
  }

  /** Waits until no request has been open for a while. */
  async #settle(quietMs: number): Promise<void> {
    const start = Date.now()
    while (this.#open.size > 0 || Date.now() - Math.max(start, this.#lastRequestAt) < quietMs) {
      this.#check()
      if (Date.now() - start > VISIT_TIMEOUT_MS) {
        // A script that never ends also keeps requests open, and is then the real reason.
        await this.#answer(this.#page.evaluate(() => true))
        // The one that never ends, or else the latest of many.
        const [request = this.#lastRequest] = this.#open
        const { origin, pathname } = new URL(request?.url() ?? this.#origin)
        throw new Error(
          `${this.#path} didn't settle: it was still making requests after ${VISIT_TIMEOUT_MS / 1000} seconds, such as one to ${origin + pathname}.`,
        )
      }
      await sleep(POLL_MS)
    }
  }

  async #confirm(): Promise<void> {
    this.#check()
    const { href, error, dataErrors } = await this.#answer(this.#page.evaluate(look))
    if (error !== null) {
      throw new Error(`${this.#path} showed the error page: ${cleanMessage(error, this.#secrets)}`)
    }
    const failed = Object.entries(dataErrors)
    const excused = new Set<string>()
    for (const [key, status] of failed) {
      if (isRefusal(status)) {
        noteRefusal(this.#data.refused, this.#path, status)
        continue
      }
      // A blocked request fails here too, and has its own effect on the result. It got no answer,
      // which Nuxt writes as 500.
      const wasExcused = this.#excused.has(key)
      if (status !== 500 || !(this.#blockedHere || wasExcused)) throw this.#failedData(status)
      excused.add(key)
      if (!wasExcused) this.#data.unclear.add(this.#path)
    }
    this.#excused = excused

    const { origin, pathname, search } = new URL(href)
    // An app may add its own query, such as a default sort order.
    const address = pathname + (this.#path.includes('?') ? search : '')
    if (origin !== this.#origin || pageKey(address) !== pageKey(this.#path)) {
      const isSamePath =
        origin === this.#origin && pageKey(pathname) === pageKey(this.#path.replace(/\?.*/, ''))
      const shown = cleanMessage(href, this.#secrets).replace(/[?#].*/s, '')
      const instead =
        (shown.startsWith(`${this.#origin}/`) || shown.startsWith(`${this.#origin}[`)
          ? shown.slice(this.#origin.length)
          : shown) + (isSamePath ? ' with another query' : '')
      throw new Error(
        `${this.#path} didn't open: the address is ${instead} instead. If it redirects, put the final address in the config.`,
      )
    }
  }

  /**
   * Playwright adds its own call log below, and says where in the page the error came from. The
   * queries go first, because one in quotes can go on after a new line.
   */
  #firstLine(error: unknown): string {
    const text = cleanMessage(String(error instanceof Error ? error.message : error), this.#secrets)
    const [line = ''] = text.split('\n')
    return line.replace(/^(page|browser|browserContext)\.\w+: /, '')
  }

  #failedData(status: number): Error {
    return new Error(`${this.#path} couldn't load its data (status ${status}).`)
  }

  /** Waits for something that only the page itself can answer. */
  async #answer<T>(work: Promise<T>): Promise<T> {
    try {
      return await within(ANSWER_TIMEOUT_MS, work)
    } catch (error) {
      this.#check()
      throw new Error(
        error instanceof TimeoutError
          ? `${this.#path} stopped answering for ${ANSWER_TIMEOUT_MS / 1000} seconds. One of its scripts probably never ends.`
          : `${this.#path} can't be confirmed: ${this.#firstLine(error)}`,
      )
    }
  }

  #check(): void {
    // The gate knows better why a host couldn't be reached.
    const problem = this.#gate.problem ?? this.#problem
    if (problem) throw new Error(problem)
  }
}

class TimeoutError extends Error {}

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  const done = new AbortController()
  const timeout = sleep(ms, undefined, { signal: done.signal }).then(() => {
    throw new TimeoutError()
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    timeout.catch(() => {})
    work.catch(() => {})
    done.abort()
  }
}
