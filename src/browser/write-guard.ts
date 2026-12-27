import type { Browser, BrowserContext, Request } from 'playwright-core'
import type { GateWatch } from '../checks/browser-memory/gate.js'
import { cleanAddress } from '../runner/hide-env-values.js'
import { reportWhenLeaving } from './leaving.js'
import { findWrite, type SentRequest, type Write } from './writes.js'

/**
 * Ways to send data that Playwright doesn't show, so the browser starts without them. An app has to
 * do without some of them in other browsers too.
 */
export const GUARDED_BROWSER = [
  '--disable-blink-features=SharedWorker,FetchLaterAPI,WebSocketStream,WebTransport',
]

type Notes = Map<string, { write: Write; count: number }>

/** Never looked up: the gate knows it, and a page may ask for it from https as well. */
const REPORT_ADDRESS = 'http://nuxt-audit-kit.localhost/'

/**
 * Stops every request of the browser that may write. It works in three places, because none of them
 * sees everything:
 *
 * - Playwright's routing sees each page's requests, also inside HTTPS. It misses what a page sends
 *   while it is left, redirects, and a WebSocket in a worker.
 * - The gate sees all of those, but only in plain HTTP, as an app that the kit starts always uses.
 *   It also gives that app's pages and workers a policy without WebSockets, for those over TLS.
 * - A script in each page stops what is sent over HTTPS while the page is left.
 *
 * What is still missed: in an app that is itself on HTTPS, a WebSocket that a worker opens; and a
 * redirect of an allowed request inside HTTPS, which is only noticed.
 */
export class WriteGuard implements GateWatch {
  readonly #blocked: Notes = new Map()
  readonly #sent: Notes = new Map()
  readonly #secrets: readonly string[]

  readonly policy = `connect-src http: https: data: blob:; report-uri ${REPORT_ADDRESS}`

  /** `secrets` are the names of the variables whose values are hidden in the addresses. */
  constructor(secrets: readonly string[]) {
    this.#secrets = secrets
  }

  /** Each write once, with how often it was tried. */
  get blocked(): readonly { write: Write; count: number }[] {
    return [...this.#blocked.values()]
  }

  /**
   * Writes that got out, because an allowed request over HTTPS was redirected. Playwright only asks
   * about the first address, so this is known when it's too late.
   */
  get sent(): readonly { write: Write; count: number }[] {
    return [...this.#sent.values()]
  }

  stops(request: SentRequest): boolean {
    if (request.url === REPORT_ADDRESS) {
      this.#noteReport(request.body)
      return true
    }
    const write = findWrite(request, this.#secrets)
    if (write) this.#note(write)
    return write !== undefined
  }

  async newContext(browser: Browser, origin: string): Promise<BrowserContext> {
    const context = await browser.newContext({
      // A local app often has a certificate of its own making.
      ignoreHTTPSErrors: origin.startsWith('https:'),
      // Playwright doesn't show everything that these send.
      serviceWorkers: 'block',
      acceptDownloads: false,
    })
    await context.addInitScript(reportWhenLeaving, REPORT_ADDRESS)
    await context.routeWebSocket(
      () => true,
      (socket) => {
        this.#note({ method: 'WebSocket', address: cleanAddress(socket.url(), this.#secrets) })
        void socket.close({ code: 1001 })
      },
    )
    await context.route(
      () => true,
      async (route) => {
        const request = route.request()
        const stopped = this.stops(contentOf(request))
        // Otherwise a stopped form would replace the page with the browser's own error page.
        const reason = request.isNavigationRequest() ? 'aborted' : 'blockedbyclient'
        // The page may be gone by now, and then so is the request.
        await (stopped ? route.abort(reason) : route.continue()).catch(() => {})
      },
    )
    context.on('request', (request) => {
      // Over plain HTTP the gate looks at the new address, and still stops it.
      if (!request.redirectedFrom() || !request.url().startsWith('https:')) return
      const write = findWrite(contentOf(request), this.#secrets)
      if (write) this.#note(write, this.#sent)
    })
    return context
  }

  #note(write: Write, notes = this.#blocked): void {
    const key = JSON.stringify([write.method, write.address, write.kind, write.operation])
    const entry = notes.get(key) ?? { write, count: 0 }
    entry.count++
    notes.set(key, entry)
  }

  /** From the script in a page, or from the browser about the policy. Anything can be in it. */
  #noteReport(body: Buffer | null): void {
    try {
      const report = JSON.parse(String(body))
      const socket = report['csp-report']?.['blocked-uri']
      const { method, url } = socket ? { method: 'WebSocket', url: socket } : report
      this.#note({
        method: String(method).slice(0, 20),
        address: cleanAddress(String(url), this.#secrets),
      })
    } catch {
      this.#note({ method: 'POST', address: 'an address that the page kept to itself' })
    }
  }
}

function contentOf(request: Request): SentRequest {
  return {
    method: request.method(),
    url: request.url(),
    headers: request.headers(),
    body: request.postDataBuffer(),
  }
}
