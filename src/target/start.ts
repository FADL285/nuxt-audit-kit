import { existsSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Config } from '../config/load.js'
import { hideEnvValues, secretNames } from '../runner/hide-env-values.js'
import { type AppProcess, spawnApp } from './process.js'

const START_TIMEOUT_MS = 30_000
const START_ATTEMPTS = 4
const RETRY_MS = 100
const WATCH_MS = 1000
const SETTLE_MS = 200
// Nuxt answers a missing asset without rendering a page, so asking for one warms nothing up.
const READY_PATH = '/_nuxt/nuxt-audit-kit-ready'

export interface RunningTarget {
  /** Where the app answers, without a slash at the end. */
  readonly url: string
  /** The server's process. Missing when the target is an address. */
  readonly pid?: number
}

export interface StartOptions {
  /** Added to the app's environment. */
  env?: Record<string, string>
  /** Options for Node itself, such as `--expose-gc`. */
  nodeArgs?: string[]
  timeoutMs?: number
}

export interface RemoteHosts {
  used: string[]
  blocked: string[]
}

/** Starts targets for one check, and stops them all when it ends. */
export class TargetStarter {
  readonly #config: Config
  readonly #list: keyof Config['allowedHosts']
  readonly #signal: AbortSignal
  readonly #onProblem: (reason: string) => void
  readonly #starts: Promise<AppProcess>[] = []
  readonly #answered = new Set<AppProcess>()
  readonly #watched = new Set<AppProcess>()
  readonly #seen = { used: new Set<string>(), blocked: new Set<string>() }
  #closed = false

  constructor(options: {
    config: Config
    list: keyof Config['allowedHosts']
    signal: AbortSignal
    /** Called when the check can't be trusted any more. */
    onProblem: (reason: string) => void
  }) {
    this.#config = options.config
    this.#list = options.list
    this.#signal = options.signal
    this.#onProblem = options.onProblem
  }

  /** Comes back once the app answers. Every call makes a new server process. */
  async start(options: StartOptions = {}): Promise<RunningTarget> {
    if (this.#closed) throw new Error("The check has ended, so it can't start the app.")
    this.#signal.throwIfAborted()
    const { target } = this.#config
    const timeoutMs = options.timeoutMs ?? START_TIMEOUT_MS
    if ('url' in target) {
      await waitForAnswer(target.url, { timeoutMs, signal: this.#signal })
      return { url: target.url }
    }

    const entry = join(target.output, 'server', 'index.mjs')
    if (!existsSync(entry)) {
      throw new Error(
        `${target.output} is not a built Nuxt app for Node: it has no server/index.mjs. Build the app, then check target.output.`,
      )
    }
    for (let attempt = 1; ; attempt++) {
      const { app, failure } = await this.#startApp(entry, dirname(target.output), options)
      if (!failure) return { url: app.url, pid: app.pid }
      if (!lostItsPort(app) || attempt === START_ATTEMPTS || this.#signal.aborted)
        throw failure.error
      await app.stop()
    }
  }

  async #startApp(entry: string, cwd: string, options: StartOptions) {
    const starting = spawnApp({
      entry,
      cwd,
      env: this.#config.env,
      secrets: secretNames(this.#config),
      allowedHosts: this.#config.allowedHosts[this.#list],
      extraEnv: options.env ?? {},
      nodeArgs: options.nodeArgs ?? [],
    })
    this.#starts.push(starting)
    const app = await starting
    this.#watch(app)

    const ended = app.exited.then((reason) => {
      throw new Error(reason)
    })
    const answered = new AbortController()
    try {
      await Promise.race([
        ended,
        waitForAnswer(app.url, {
          timeoutMs: options.timeoutMs ?? START_TIMEOUT_MS,
          signal: AbortSignal.any([this.#signal, answered.signal]),
          // Until then, whatever answers there is another program.
          isListening: () => app.port() === 'open',
        }),
      ])
      this.#answered.add(app)
      return { app }
    } catch (error) {
      return { app, failure: { error } }
    } finally {
      answered.abort()
    }
  }

  /**
   * Reports a blocked connection or an ended app now, and not a moment later, so that it counts for
   * the right walk. What an ended app said may still be on its way, and is reported after this.
   */
  checkNow(): void {
    for (const app of this.#watched) this.#look(app)
    this.#reportBlocked()
    for (const app of this.#watched) {
      if (this.#answered.has(app) && app.hasEnded()) throw new Error('The app ended by itself.')
    }
  }

  /** True when an app that already answered has ended, whoever ended it. */
  hasEndedApp(): boolean {
    return [...this.#answered].some((app) => app.hasEnded())
  }

  /**
   * Stops every app this check started, and says which remote hosts they reached.
   * `null` means unknown: an app at an address doesn't run under the guard.
   */
  async stopAll(): Promise<RemoteHosts | null> {
    // An app that just crashed breaks the check a moment before its exit is known.
    if (this.#starts.length > 0) await sleep(SETTLE_MS)
    const started = await Promise.allSettled(this.#starts)
    const apps = started.flatMap((start) => (start.status === 'fulfilled' ? start.value : []))
    for (const app of apps) if (app.hasEnded()) await app.exited
    this.#closed = true
    const stops = await Promise.allSettled(apps.map((app) => app.stop()))
    // Reported only now, so that one app's problem never leaves another one running.
    for (const stop of stops) if (stop.status === 'rejected') throw stop.reason
    for (const app of apps) this.#look(app)
    this.#reportBlocked()
    if ('url' in this.#config.target) return null
    return { used: [...this.#seen.used].sort(), blocked: this.#blockedHosts() }
  }

  #watch(app: AppProcess): void {
    this.#watched.add(app)
    const timer = setInterval(() => {
      this.#look(app)
      this.#reportBlocked()
    }, WATCH_MS)
    void app.exited.then((reason) => {
      clearInterval(timer)
      this.#watched.delete(app)
      if (this.#closed) return
      // `start` tries again on another port.
      if (!this.#answered.has(app) && lostItsPort(app)) return
      // The blocked host is the likelier cause, so it goes first.
      this.#look(app)
      this.#reportBlocked()
      this.#onProblem(reason)
    })
  }

  #look(app: AppProcess): void {
    for (const { host, blocked } of app.connections()) {
      this.#seen[blocked ? 'blocked' : 'used'].add(host)
    }
  }

  #reportBlocked(): void {
    const hosts = this.#blockedHosts()
    if (hosts.length === 0) return
    const variables = secretNames(this.#config).filter((name) =>
      hosts.some((host) => host.includes(`[${name}]`)),
    )
    const hidden = variables.map((name) => ` [${name}] is the value of your variable ${name}.`)
    this.#onProblem(
      `The app's server tried to connect to ${hosts.join(', ')}, and the connection was blocked. If this check may use it, add it to allowedHosts.${this.#list} in the config.${hidden.join('')}`,
    )
  }

  /** A host that isn't in the config may be known only from a variable, so its value is hidden. */
  #blockedHosts(): string[] {
    return hideEnvValues([...this.#seen.blocked].sort(), secretNames(this.#config))
  }
}

function lostItsPort(app: AppProcess): boolean {
  return app.hasEnded() && app.port() === 'taken'
}

/** Any answer counts, also an error page: each check judges its own pages. */
async function waitForAnswer(
  url: string,
  options: {
    timeoutMs: number
    signal: AbortSignal
    /** For an app that is still starting. Without it, one refused request is final. */
    isListening?: () => boolean
  },
): Promise<void> {
  const timeout = AbortSignal.timeout(options.timeoutMs)
  const signal = AbortSignal.any([options.signal, timeout])
  while (true) {
    try {
      if (options.isListening?.() === false) throw new Error('It is still starting')
      return await request(url + READY_PATH, signal)
    } catch (error) {
      if (timeout.aborted) {
        throw new Error(
          `The app didn't answer at ${url} within ${options.timeoutMs / 1000} seconds.`,
        )
      }
      signal.throwIfAborted()
      if (!options.isListening) {
        const { code, message } = error as NodeJS.ErrnoException
        throw new Error(
          `No app answers at ${url} (${code ?? message}). Start it, or check target.url.`,
        )
      }
    }
    await sleep(RETRY_MS)
  }
}

/** Not `fetch`: a local certificate is often self-signed, and this closes its connection. */
function request(url: string, signal: AbortSignal): Promise<void> {
  const client = url.startsWith('https:') ? https : http
  return new Promise((resolve, reject) => {
    const options = { agent: false, rejectUnauthorized: false, signal }
    client
      .get(url, options, (response) => {
        response.on('error', reject).on('end', resolve).resume()
      })
      .on('error', reject)
  })
}
