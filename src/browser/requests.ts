import type { Page, Request } from 'playwright-core'

/** What a page needs to look right, which says little about what a step did. */
const LOOKS = ['stylesheet', 'image', 'media', 'font', 'script', 'manifest', 'texttrack']

export interface Sent {
  method: string
  /** Without its query, which may hold a token. */
  address: string
  /** Missing when it was blocked, failed, or isn't done yet. */
  status?: number
}

/** Follows what the page asks for. Each call returns what is new since the call before it. */
export function followRequests(page: Page): () => Sent[] {
  let sent = new Map<Request, Sent>()
  page.on('request', (request) => {
    if (LOOKS.includes(request.resourceType())) return
    const address = request.url().replace(/[?#].*/s, '')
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
