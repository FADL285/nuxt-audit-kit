import type { Page, Request } from 'playwright-core'
import { cleanAddress } from '../runner/hide-env-values.js'

/** What a page needs to look right, which says little about what a step did. */
const LOOKS = ['stylesheet', 'image', 'media', 'font', 'script', 'manifest', 'texttrack']

export interface Sent {
  method: string
  /** Without its query, which may hold a token. */
  address: string
  /** Missing when it was blocked, failed, or isn't done yet. */
  status?: number
}

/**
 * Follows what the page asks for. Each call returns what is new since the call before it. `secrets`
 * are the names of the variables to hide, because a value with a query can't be found without it.
 */
export function followRequests(page: Page, secrets: readonly string[]): () => Sent[] {
  let sent = new Map<Request, Sent>()
  page.on('request', (request) => {
    if (LOOKS.includes(request.resourceType())) return
    // It can also hold a user name and a password.
    const address = cleanAddress(request.url(), secrets)
    sent.set(request, { method: request.method(), address })
  })
  page.on('response', (response) => {
    const entry = sent.get(response.request())
    if (entry) entry.status = response.status()
  })
  return () => {
    const news = [...sent.values()]
    sent = new Map()
    return news
  }
}
