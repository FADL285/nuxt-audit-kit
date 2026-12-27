/**
 * Runs in every page before its own scripts. Playwright sends it as text, so it can't use anything
 * from outside its own body.
 *
 * Once a page is being left, its requests no longer go through Playwright. The gate reads those over
 * plain HTTP. Those over HTTPS are stopped here, and the gate is told about them.
 */
export function reportWhenLeaving(reportAddress: string): void {
  /** Another frame can use this one's functions, so each frame can ask those around it. */
  const isLeaving = Symbol.for('nuxt-audit-kit.leaving')
  interface PageEvent {
    isTrusted: boolean
    composedPath(): {
      getAttribute?(name: string): string | null
      setAttribute(name: string, value: string): void
    }[]
  }
  interface Scope {
    document?: { baseURI: string }
    Navigator: { prototype: { sendBeacon(url: string | URL, data?: unknown): boolean } }
    parent: Scope
    [isLeaving]?: () => boolean
    fetch: typeof fetch
    addEventListener(name: string, run: (event: PageEvent) => void, capture: boolean): void
  }
  const page = globalThis as unknown as Scope
  let leaving = false
  // This listener is the first one, so the page's own ones already find it true.
  for (const name of ['pagehide', 'pageshow']) {
    page.addEventListener(
      name,
      ({ isTrusted }) => {
        if (isTrusted) leaving = name === 'pagehide'
      },
      true,
    )
  }

  page[isLeaving] = () => {
    if (leaving || page.parent === page) return leaving
    try {
      return page.parent[isLeaving]?.() ?? false
    } catch {
      // A page of another site can't call this one's functions.
      return false
    }
  }

  const { prototype } = page.Navigator
  const { sendBeacon } = prototype
  const send = page.fetch.bind(globalThis)

  const isStopped = (method: string, address: unknown) => {
    if (!page[isLeaving]?.() || /^(GET|HEAD|OPTIONS)$/i.test(method)) return false
    // The browser doesn't send anything to a broken address.
    if (!URL.canParse(String(address), page.document?.baseURI)) return false
    const url = new URL(String(address), page.document?.baseURI)
    if (url.protocol !== 'https:') return false
    sendBeacon.call(
      navigator,
      reportAddress,
      JSON.stringify({ method, url: url.origin + url.pathname }),
    )
    return true
  }

  prototype.sendBeacon = function (url, data) {
    return isStopped('POST', url) || sendBeacon.call(this, url, data)
  }
  page.fetch = (input, init) => {
    // Not `instanceof`, because it can come from another frame.
    const request = typeof input === 'object' && 'method' in input ? input : undefined
    const method = init?.method ?? request?.method ?? 'GET'
    if (isStopped(method, request?.url ?? input)) {
      return Promise.reject(new TypeError('Failed to fetch'))
    }
    return send(input, init)
  }
  // The browser sends a link's pings itself, so the link loses the stopped ones before it acts.
  page.addEventListener(
    'click',
    (event) => {
      for (const element of event.composedPath()) {
        const pings =
          element
            .getAttribute?.('ping')
            ?.split(/[\t\n\f\r ]+/)
            .filter(Boolean) ?? []
        const kept = pings.filter((ping) => !isStopped('POST', ping))
        if (kept.length < pings.length) element.setAttribute('ping', kept.join(' '))
      }
    },
    true,
  )
}
