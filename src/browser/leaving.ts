/**
 * Runs in every page before its own scripts. Playwright sends it as text, so it can't use anything
 * from outside its own body.
 *
 * Once a page is being left, its requests no longer go through Playwright. The gate reads those over
 * plain HTTP. Those over HTTPS are stopped here, and the gate is told about them.
 */
export function reportWhenLeaving(reportAddress: string): void {
  interface Scope {
    document?: { baseURI: string }
    navigator: { sendBeacon(url: string | URL, data?: unknown): boolean }
    fetch: typeof fetch
    addEventListener(
      name: string,
      run: (event: { isTrusted: boolean }) => void,
      capture: boolean,
    ): void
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

  const { navigator } = page
  const sendBeacon = navigator.sendBeacon.bind(navigator)
  const send = page.fetch.bind(globalThis)

  const isStopped = (method: string, address: unknown) => {
    if (!leaving || /^(GET|HEAD|OPTIONS)$/i.test(method)) return false
    const url = new URL(String(address), page.document?.baseURI)
    if (url.protocol !== 'https:') return false
    sendBeacon(reportAddress, JSON.stringify({ method, url: url.origin + url.pathname }))
    return true
  }

  navigator.sendBeacon = (url, data) => isStopped('POST', url) || sendBeacon(url, data)
  page.fetch = (input, init) => {
    const request = input instanceof Request ? input : undefined
    const method = init?.method ?? request?.method ?? 'GET'
    if (isStopped(method, request?.url ?? input)) {
      return Promise.reject(new TypeError('Failed to fetch'))
    }
    return send(input, init)
  }
}
