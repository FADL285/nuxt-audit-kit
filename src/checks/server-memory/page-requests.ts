import http from 'node:http'

const TIMEOUT_MS = 30_000

export interface PageAnswer {
  page: string
  /** Missing when no complete answer came. */
  status?: number
  /** Why this can't count as an opened page, as the end of a sentence. */
  problem?: string
  /** The status of a data request that was refused, which some pages expect. */
  refusedData?: number
  /** True when the page doesn't tell whether its data requests worked. */
  unchecked?: true
}

/** Requests pages from one server, over connections that stay open between rounds. */
export class PageRequests {
  readonly #url: string
  readonly #concurrency: number
  readonly #agent: http.Agent

  constructor(url: string, concurrency: number) {
    this.#url = url
    this.#concurrency = concurrency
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
      const { errorPage = false, dataErrors = [] } = errors ?? {}
      const refused = dataErrors.find(isRefusal)
      const failed = dataErrors.find((dataStatus) => !isRefusal(dataStatus))
      const problem =
        problemWith(status, response.headers) ??
        (errorPage
          ? 'showed an error page with status 200'
          : failed && `couldn't load its data (status ${failed})`)
      return {
        page,
        status,
        ...(problem && { problem }),
        ...(refused && { refusedData: refused }),
        ...(!errors && !problem && { unchecked: true as const }),
      }
    } catch (error) {
      const { name, code, message } = error as NodeJS.ErrnoException
      const why =
        name === 'TimeoutError'
          ? `within ${TIMEOUT_MS / 1000} seconds`
          : `completely (${code ?? message})`
      return { page, problem: `didn't answer ${why}` }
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

function problemWith(status: number, headers: http.IncomingHttpHeaders): string | undefined {
  if (status >= 300 && status < 400 && headers.location) {
    // What follows the path can hold a token.
    const [to] = headers.location.split(/[?#]/)
    return `redirected to ${to} (status ${status}). Put the final address in the config`
  }
  if (status !== 200) return `answered with status ${status}`
  if (!headers['content-type']?.toLowerCase().includes('text/html'))
    return "didn't return an HTML page"
  return undefined
}

/**
 * What went wrong on a page, from the data that Nuxt writes into it. The status can hide it.
 * Nothing when that data can't be read, as with `experimental.renderJsonPayloads: false`.
 */
function readNuxtErrors(html: string): { errorPage: boolean; dataErrors: number[] } | undefined {
  const [, json] = /<script[^>]*\bid="__NUXT_DATA__"[^>]*>(.*?)<\/script>/s.exec(html) ?? []
  if (json === undefined) return undefined
  try {
    const values = JSON.parse(json)
    const { error, _errors } = Object(unpack(values, 0))
    const failed = Object.values(Object(unpack(values, _errors)))
      .map((position) => unpack(values, position))
      .filter((failure) => failure !== undefined && failure !== null)
    return {
      errorPage: (unpack(values, error) ?? null) !== null,
      // An error that Nuxt didn't make has no status, and counts as the server's fault.
      dataErrors: failed.map((failure) => {
        const { statusCode, status } = failure as Record<string, unknown>
        return Number(unpack(values, statusCode ?? status)) || 500
      }),
    }
  } catch {
    return undefined
  }
}

/**
 * Reads one value of Nuxt's page data. It is a flat list in which objects hold the positions of
 * their values, and a value with a type is written as in `["ShallowReactive", 1]`.
 */
function unpack(values: readonly unknown[], position: unknown): unknown {
  // Undefined and a few other values have a negative position.
  const value = values[Number(position)]
  if (!Array.isArray(value) || typeof value[0] !== 'string') return value
  const [type, ...rest] = value
  if (type !== 'null') return unpack(values, rest[0])
  // An object without a prototype: its keys and positions follow each other.
  return Object.fromEntries(
    rest.flatMap((key, i) => (i % 2 === 0 ? [[key, rest[i + 1]] as const] : [])),
  )
}

/** The backend said no, as it does for optional data. Too slow or too many isn't such an answer. */
function isRefusal(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429
}
