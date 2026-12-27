import { setTimeout as sleep } from 'node:timers/promises'
import type { Browser, Page, Request } from 'playwright-core'
import { type Gate, openGate } from '../checks/browser-memory/gate.js'
import {
  connectToRouter,
  giveUpOnApp,
  isNewDocument,
  look,
  statusOfDocument,
} from '../checks/browser-memory/in-page.js'
import { launch } from '../checks/browser-memory/index.js'
import type { Config } from '../config/load.js'
import { isSkipped } from '../pages/plan.js'
import { cleanPath, secretNames } from '../runner/hide-env-values.js'
import { TargetStarter } from '../target/start.js'
import { GUARDED_BROWSER, WriteGuard } from './write-guard.js'

const TOTAL_TIMEOUT_MS = 180_000
const OPEN_TIMEOUT_MS = 30_000
export const ACTION_TIMEOUT_MS = 10_000
const READY_TIMEOUT_MS = 10_000
const QUIET_MS = 500
const LONGEST_SETTLE_MS = 5000
const POLL_MS = 20
/** These stay open for as long as the page likes. */
const ENDLESS = ['eventsource', 'websocket', 'media', 'ping']
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/**
 * Lets a page offer tools through WebMCP, which is a draft that Chromium keeps behind this flag. A
 * tool runs in the page like any other script, so the write guard sees what it sends.
 */
export const WEBMCP_BROWSER = '--enable-features=WebMCP'

/** What the guards saw, also when the work failed. */
export interface Guarded<T> {
  /** Missing when `problem` says why. */
  value?: T
  problem?: string
  blockedWrites: WriteGuard['blocked']
  /** Writes that a redirect let through. */
  sentWrites: WriteGuard['sent']
  blockedHosts: string[]
}

/**
 * Starts the app and a browser that can't write, gives one tab to `work`, and stops everything
 * again. It never throws for something that the app or the page did.
 */
export async function withGuardedPage<T>(
  config: Config,
  work: (tab: GuardedTab) => Promise<T>,
): Promise<Guarded<T>> {
  const stopper = new AbortController()
  const { signal } = stopper
  const stop = (reason: string) => stopper.abort(new Error(reason))
  const onStopSignal = () => stop('Stopped before it was done.')
  for (const name of STOP_SIGNALS) process.on(name, onStopSignal)
  const timer = setTimeout(
    () => stop(`This wasn't done within ${TOTAL_TIMEOUT_MS / 1000} seconds.`),
    TOTAL_TIMEOUT_MS,
  )

  const secrets = secretNames(config)
  const guard = new WriteGuard(secrets)
  const targets = new TargetStarter({ config, list: 'browser', signal, onProblem: stop })
  let gate: Gate | undefined
  let browser: Browser | undefined
  // Everything that waits for the browser then ends at once.
  const close = async () => void (await browser?.close().catch(() => {}))
  signal.addEventListener('abort', close, { once: true })

  let value: T | undefined
  let problem: string | undefined
  try {
    const { url } = await targets.start()
    gate = await openGate(config.allowedHosts.browser, guard)
    browser = await launch(gate, [...GUARDED_BROWSER, WEBMCP_BROWSER])
    signal.throwIfAborted()
    const { origin } = new URL(url)
    const context = await guard.newContext(browser, origin)
    context.setDefaultTimeout(ACTION_TIMEOUT_MS)
    const tab = new GuardedTab(await context.newPage(), origin, config.skip, secrets)
    await tab.refuseSkipped()
    value = await work(tab)
  } catch (error) {
    problem = messageOf(error)
  } finally {
    await close()
    gate?.close()
    clearTimeout(timer)
    await targets.stopAll().catch((error) => stop(messageOf(error)))
    for (const name of STOP_SIGNALS) process.off(name, onStopSignal)
  }
  // These are the reasons behind whatever failed in the page.
  if (signal.aborted) problem = messageOf(signal.reason)
  else problem = gate?.problem ?? problem
  return {
    ...(problem === undefined ? { value: value as T } : { problem }),
    blockedWrites: guard.blocked,
    sentWrites: guard.sent,
    blockedHosts: [...(gate?.blocked ?? [])].sort(),
  }
}

/** One tab, with what a step needs around Playwright's own page. */
export class GuardedTab {
  readonly page: Page
  readonly #origin: string
  readonly #skip: readonly string[]
  readonly #secrets: readonly string[]
  /** The skipped page that something tried to open. */
  #refused: string | undefined
  readonly #open = new Set<Request>()
  #lastRequestAt = 0
  #patienceMs = LONGEST_SETTLE_MS

  constructor(page: Page, origin: string, skip: readonly string[], secrets: readonly string[]) {
    this.page = page
    this.#secrets = secrets
    this.#origin = origin
    this.#skip = skip
    page.on('request', (request) => {
      if (ENDLESS.includes(request.resourceType())) return
      this.#open.add(request)
      this.#lastRequestAt = Date.now()
    })
    const end = (request: Request) => {
      if (this.#open.delete(request)) this.#lastRequestAt = Date.now()
    }
    page.on('requestfinished', end)
    page.on('requestfailed', end)
  }

  /**
   * Stops a link to a skipped page before anything is sent, also in a new tab. The app's own router
   * and a redirect can still get there. `#address` notices those afterwards.
   */
  async refuseSkipped(): Promise<void> {
    await this.page.context().route(
      ({ origin, pathname, search }) =>
        origin === this.#origin && isSkipped(this.#skip, pathname + search),
      async (route, request) => {
        // Anything but a GET is for the write guard, which names it.
        if (!request.isNavigationRequest() || request.method() !== 'GET') return route.fallback()
        if (!isInFrame(request)) this.#refused = this.shown(request.url())
        await route.abort('aborted').catch(() => {})
      },
    )
  }

  /** Opens a page of the app. Throws when it doesn't show what a visitor should see. */
  async open(path: string): Promise<OpenedPage> {
    const response = await this.page
      .goto(this.#origin + path, { timeout: OPEN_TIMEOUT_MS })
      .catch((error) => {
        throw new Error(`${path} didn't open: ${messageOf(error)}`)
      })
    const status = response?.status() ?? 0
    if (status !== 200) throw new Error(`${path} answered with status ${status}.`)

    const isReady = await this.#waitForApp()
    await this.settle()
    const { pathname } = await this.#address(path)
    return { pathname, shown: this.shown(), isReady }
  }

  /** An address as it may be printed: without secret values, its query, and the app's own origin. */
  shown(address = this.page.url()): string {
    return cleanPath(address, this.#origin, this.#secrets)
  }

  /**
   * Looks at where the visitor is now. Throws when that is outside the app, a skipped page or one
   * that shows an error. `what` led there. In a new document, such as after a plain link, it waits
   * for the app to start again, and returns true.
   */
  async check(what: string): Promise<boolean> {
    await this.#address(what)
    if (!(await this.#evaluate(isNewDocument))) return false
    await this.#waitForApp()
    await this.settle()
    await this.#address(what)
    return true
  }

  async #address(what: string): Promise<URL> {
    const url = new URL(this.page.url())
    const skipped = isSkipped(this.#skip, url.pathname + url.search)
      ? this.shown(url.href)
      : this.#refused
    this.#refused = undefined
    if (skipped !== undefined) {
      throw new Error(`${what} leads to ${skipped}, which is in the skip list.`)
    }
    if (url.protocol === 'chrome-error:')
      throw new Error(`${what} leads to a page that didn't open.`)
    if (url.origin !== this.#origin) {
      throw new Error(`${what} leads to another site, ${url.origin}.`)
    }
    const { error } = await this.#evaluate(look)
    if (error !== null) throw new Error(`${what} showed the error page: ${error}`)
    // Not every error page is Nuxt's own. The browser says 0 when it doesn't know.
    const status = await this.#evaluate(statusOfDocument)
    if (status !== 200 && status !== 0) {
      throw new Error(`${what} leads to a page that answered with status ${status}.`)
    }
    return url
  }

  /** Waits until no request has been open for a moment. Returns false for a page that never rests. */
  async settle(): Promise<boolean> {
    const start = Date.now()
    while (this.#open.size > 0 || Date.now() - Math.max(start, this.#lastRequestAt) < QUIET_MS) {
      if (Date.now() - start > this.#patienceMs) {
        // It won't rest the next time either, and that shouldn't cost as much again.
        this.#patienceMs = QUIET_MS * 2
        return false
      }
      await sleep(POLL_MS)
    }
    return true
  }

  /** For a page that can move on at any time. */
  async #evaluate<T>(run: () => T): Promise<T> {
    const deadline = Date.now() + READY_TIMEOUT_MS
    for (;;) {
      try {
        return (await this.page.evaluate(run)) as T
      } catch (error) {
        if (!isMoving(error) || Date.now() > deadline) throw error
        await sleep(POLL_MS)
      }
    }
  }

  /**
   * The page's controls do nothing before the app's scripts have taken over. A document whose app
   * never starts is waited for once.
   */
  async #waitForApp(): Promise<boolean> {
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (!(await this.#evaluate(connectToRouter))) {
      if (Date.now() > deadline) {
        await this.#evaluate(giveUpOnApp)
        return false
      }
      await sleep(POLL_MS)
    }
    return true
  }
}

export interface OpenedPage {
  /** Where the visitor ended up, which is another page after a redirect. */
  pathname: string
  /** The same, as it may be printed. */
  shown: string
  /** False when the app's scripts didn't take over, so that its controls may do nothing. */
  isReady: boolean
}

/** An embedded page. The visitor doesn't leave the page around it. */
function isInFrame(request: Request): boolean {
  try {
    return request.frame().parentFrame() !== null
  } catch {
    // A tab that is still opening has no frame yet.
    return false
  }
}

/** True for an error that only means that another document came in the meantime. */
export function isMoving(error: unknown): boolean {
  return /context was destroyed|because of a navigation/i.test(messageOf(error))
}

/** Playwright adds its own call log below the first line. */
export function messageOf(error: unknown): string {
  const [line = ''] = String(error instanceof Error ? error.message : error).split('\n')
  return line.replace(/^\w+\.\w+: /, '')
}
