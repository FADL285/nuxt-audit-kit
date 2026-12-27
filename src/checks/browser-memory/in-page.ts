/**
 * These functions run inside the audited page. Playwright sends each one as text, so it can't use
 * anything from outside its own body.
 */

interface NuxtError {
  status?: number
  statusCode?: number
  message?: string
}

interface NuxtApp {
  $router?: {
    push(to: string): Promise<unknown>
    options: { history: { base: string } }
  }
  isHydrating?: boolean
  payload: { error?: NuxtError | null; _errors?: Record<string, NuxtError | null | undefined> }
  hook(name: string, run: () => void): void
}

export interface PageWindow {
  useNuxtApp?: () => NuxtApp
  /** True while Nuxt shows the old page and waits for the new one. */
  __nuxtAuditKitPending?: boolean
  location: { href: string }
}

/** Says whether the app's router can be used, and starts to follow its page changes when it can. */
export function connectToRouter(): boolean {
  const page = globalThis as unknown as PageWindow
  const nuxt = page.useNuxtApp?.()
  if (!nuxt?.$router || nuxt.isHydrating) return false
  page.__nuxtAuditKitPending = false
  nuxt.hook('page:start', () => {
    page.__nuxtAuditKitPending = true
  })
  nuxt.hook('page:finish', () => {
    page.__nuxtAuditKitPending = false
  })
  return true
}

/** True until `connectToRouter` has reached the app in this document. */
export function isNewDocument(): boolean {
  return (globalThis as unknown as PageWindow).__nuxtAuditKitPending === undefined
}

/** Makes `isNewDocument` false for a document whose app never starts. The next one is new again. */
export function giveUpOnApp(): void {
  ;(globalThis as unknown as PageWindow).__nuxtAuditKitPending = false
}

/** What the server answered with, after redirects. A move inside the app doesn't change it. */
export function statusOfDocument(): number {
  const { performance } = globalThis as unknown as {
    performance: { getEntriesByType(type: string): { responseStatus?: number }[] }
  }
  return performance.getEntriesByType('navigation')[0]?.responseStatus ?? 0
}

/** Changes page and comes back when Nuxt shows the new page, or its error page. */
export async function changePage(path: string): Promise<void> {
  const page = globalThis as unknown as PageWindow
  const nuxt = page.useNuxtApp?.()
  if (!nuxt?.$router) throw new Error("the app's router is gone")
  // An app under /shop has that in its addresses, but not in its router's paths.
  const { base } = nuxt.$router.options.history
  const rest = path.slice(base.length)
  const inside = base !== '' && path.startsWith(base) && /^([/?]|$)/.test(rest)
  await nuxt.$router.push(inside ? (rest.startsWith('/') ? rest : `/${rest}`) : path)
  // The router is done before Vue starts to draw the page.
  do await new Promise((resolve) => setTimeout(resolve, 10))
  while (page.__nuxtAuditKitPending && !nuxt.payload.error)
}

export interface Sight {
  href: string
  /** The error page's status and message, when it is showing. */
  error: string | null
  /**
   * The statuses of failed data requests by Nuxt's key, also of those that the server made for the
   * first page. The page can show something else instead. An error without a status counts as 500.
   */
  dataErrors: Record<string, number>
}

export function look(): Sight {
  const page = globalThis as unknown as PageWindow
  const { error, _errors } = page.useNuxtApp?.().payload ?? {}
  return {
    href: page.location.href,
    error: error ? `${error.statusCode ?? error.status ?? ''} ${error.message ?? ''}`.trim() : null,
    dataErrors: Object.fromEntries(
      Object.entries(_errors ?? {}).flatMap(([key, failure]) =>
        failure ? [[key, failure.statusCode ?? failure.status ?? 500]] : [],
      ),
    ),
  }
}
