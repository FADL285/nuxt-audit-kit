import http from 'node:http'
import { isRefusal } from '../../pages/data-requests.js'
import { readNuxtErrors } from '../../pages/nuxt-errors.js'
import { cleanMessage } from '../../runner/hide-env-values.js'

const TIMEOUT_MS = 30_000

export interface PageAnswer {
  page: string
  /** Missing when no complete answer came. */
  status?: number
  /** Why this can't count as an opened page, as the end of a sentence. */
  problem?: string
  /** The statuses of data requests that were refused. */
  refusedData: number[]
  /** True when the page doesn't tell whether its data requests worked. */
  unchecked?: true
}

/** Requests pages from one server, over connections that stay open between rounds. */
export class PageRequests {
  readonly #url: string
  readonly #concurrency: number
  readonly #secrets: readonly string[]
  readonly #agent: http.Agent

  /** `secrets` names the variables whose values must not be shown. */
  constructor(url: string, concurrency: number, secrets: readonly string[]) {
    this.#url = url
    this.#concurrency = concurrency
    this.#secrets = secrets
    this.#agent = new http.Agent({ keepAlive: true, maxSockets: concurrency })
  }

  /** Comes back when every page has been read to the end. */
  async round(pages: readonly string[], signal: AbortSignal): Promise<PageAnswer[]> {
    const answers: PageAnswer[] = []
    const waiting = pages.values()
    const worker = async () => {
      for (const page of waiting) answers.push(await this.#open(page, signal))
    }
    await Promise.all(Array.from({ length: this.#concurrency }, worker))
    signal.throwIfAborted()
    return answers
  }

  close(): void {
    this.#agent.destroy()
  }

  async #open(page: string, signal: AbortSignal): Promise<PageAnswer> {
    try {
      const { response, body } = await this.#get(page, signal)
      const status = response.statusCode ?? 0
      const errors = readNuxtErrors(body)
      const errorPage = errors?.errorPage ?? false
      const dataErrors = Object.values(errors?.dataErrors ?? {})
      const failed = dataErrors.find((dataStatus) => !isRefusal(dataStatus))
      const problem =
        problemWith(status, response.headers, this.#secrets) ??
        (body.trim() === '' ? 'returned an empty page' : undefined) ??
        (errorPage
          ? 'showed an error page with status 200'
          : failed && `couldn't load its data (status ${failed})`)
      return {
        page,
        status,
        ...(problem && { problem }),
        refusedData: dataErrors.filter(isRefusal),
        ...(!errors && !problem && { unchecked: true as const }),
      }
    } catch (error) {
      const { name, code, message } = error as NodeJS.ErrnoException
      const why =
        name === 'TimeoutError'
          ? `within ${TIMEOUT_MS / 1000} seconds`
          : `completely (${code ?? message})`
      return { page, refusedData: [], problem: `didn't answer ${why}` }
    }
  }

  #get(page: string, signal: AbortSignal) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    const options: http.RequestOptions = {
      agent: this.#agent,
      headers: { accept: 'text/html', 'user-agent': 'nuxt-audit-kit' },
      signal: AbortSignal.any([signal, timeout]),
    }
    return new Promise<{ response: http.IncomingMessage; body: string }>((resolve, reject) => {
      const fail = (error: Error) => reject(timeout.aborted ? timeout.reason : error)
      http
        .get(this.#url + page, options, (response) => {
          let body = ''
          response
            .setEncoding('utf8')
            .on('data', (chunk) => {
              body += chunk
            })
            .on('error', fail)
            .on('end', () => resolve({ response, body }))
        })
        .on('error', fail)
    })
  }
}

function problemWith(
  status: number,
  headers: http.IncomingHttpHeaders,
  secrets: readonly string[],
): string | undefined {
  if (status >= 300 && status < 400 && headers.location) {
    // What follows the path can hold a token, and what comes before the host a password.
    const to = cleanMessage(headers.location, secrets).replace(/[?#].*/s, '')
    return `redirected to ${to} (status ${status}). Put the final address in the config`
  }
  if (status !== 200) return `answered with status ${status}`
  if (!headers['content-type']?.toLowerCase().includes('text/html'))
    return "didn't return an HTML page"
  return undefined
}
