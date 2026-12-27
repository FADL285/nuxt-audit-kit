import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withoutQueries } from '../pages/without-queries.js'
import { hideEnvValues } from '../runner/hide-env-values.js'
import type { Connection, GuardOptions, LogEntry } from './connection.js'

const GUARD = fileURLToPath(new URL('guard.cjs', import.meta.url))
const STOP_MS = 2000
const OUTPUT_TAIL = 4000
const OUTPUT_WAIT_MS = 500

/**
 * What an app gets besides the variables its config names. Passing everything would hide a variable
 * that the config forgot. Doctor finds leftover processes by NUXT_AUDIT_KIT_RUN.
 */
const BASE_ENV = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'NUXT_AUDIT_KIT_RUN']

export interface AppProcess {
  readonly url: string
  readonly pid: number
  /** Resolves with a sentence for the developer when the app ends, whoever ended it. */
  readonly exited: Promise<string>
  /** True a moment before `exited` resolves, while its last output is read. */
  hasEnded(): boolean
  /** Whether it got its port, or found another program there. `undefined` until one is known. */
  port(): 'open' | 'taken' | undefined
  /** The remote hosts it connected to, or tried to, until now. */
  connections(): Connection[]
  stop(): Promise<void>
}

export interface AppOptions {
  /** The server's entry file. */
  entry: string
  cwd: string
  /** Names of the environment variables to pass on. */
  env: readonly string[]
  /** The ones whose values must not be shown. */
  secrets: readonly string[]
  allowedHosts: readonly string[]
  extraEnv?: Record<string, string>
  nodeArgs?: readonly string[]
}

/** Starts the built app on a free local port. It may not answer yet when this returns. */
export async function spawnApp(options: AppOptions): Promise<AppProcess> {
  const missing = options.env.filter((name) => process.env[name] === undefined)
  if (missing.length > 0) {
    throw new Error(`Set these environment variables first: ${missing.join(', ')}.`)
  }

  const port = String(await freePort())
  const folder = mkdtempSync(join(tmpdir(), 'nuxt-audit-kit-target-'))
  const log = join(folder, 'connections.log')
  const preload = join(folder, 'preload.cjs')
  writeFileSync(log, '')
  const guardOptions: GuardOptions = { allowed: [...options.allowedHosts], log, preload }
  writeFileSync(
    preload,
    `require(${JSON.stringify(GUARD)}).guardConnections(${JSON.stringify(guardOptions)})\n`,
  )

  const named = pick([...BASE_ENV, ...options.env])
  // Twice, because each way misses something: a worker given its own environment only gets the
  // command line's options, and a new process only gets NODE_OPTIONS. It still loads once.
  const nodeArgs = ['--require', preload, ...(options.nodeArgs ?? [])]
  const child = spawn(process.execPath, [...nodeArgs, options.entry], {
    cwd: options.cwd,
    env: {
      ...named,
      ...options.extraEnv,
      NODE_ENV: 'production',
      // First, so that nothing the app preloads can connect before the guard is in place.
      NODE_OPTIONS: `--require ${JSON.stringify(preload)} ${named.NODE_OPTIONS ?? ''}`.trim(),
      HOST: '127.0.0.1',
      NITRO_HOST: '127.0.0.1',
      PORT: port,
      NITRO_PORT: port,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Its own process group, so that stopping it also stops the processes it started.
    detached: true,
  })
  const output = collectOutput(child, options.secrets)

  let ended = false
  const kill = (signal: NodeJS.Signals) => {
    // Once it has ended, the system may give its number to a process that isn't ours.
    if (!ended) signalGroup(child, signal)
  }
  const cleanUp = () => {
    kill('SIGKILL')
    rmSync(folder, { recursive: true, force: true })
  }
  // The last resort, for when the kit itself ends without stopping the app.
  process.once('exit', cleanUp)

  const exited = new Promise<string>((resolve) => {
    child.once('error', (error) => resolve(`The app couldn't be started: ${error.message}`))
    child.once('exit', (code, signal) => {
      kill('SIGKILL')
      ended = true
      const report = (said: string) => {
        const how = signal ? `signal ${signal}` : `exit code ${code}`
        resolve(`The app ended by itself (${how}). ${said}`.trim())
      }
      // Output that is still arriving could end in half a secret, so it is left out.
      const timer = setTimeout(report, OUTPUT_WAIT_MS, '')
      child.once('close', () => {
        clearTimeout(timer)
        report(usefulLine(output()))
      })
    })
  })

  let entries: LogEntry[] = []
  let stopping: Promise<void> | undefined
  const readLog = () => {
    // A line that is still being written has no newline yet.
    const lines = readText(log).split('\n').slice(0, -1)
    entries = lines.map((line) => JSON.parse(line) as LogEntry)
  }
  const readEntries = () => {
    if (!stopping) readLog()
    return entries
  }

  return {
    url: `http://127.0.0.1:${port}`,
    pid: child.pid ?? 0,
    exited,
    hasEnded: () => ended,
    port() {
      const own = readEntries().filter((entry) => 'port' in entry && entry.port === Number(port))
      if (own.length === 0) return undefined
      return own.some((entry) => 'taken' in entry && !entry.taken) ? 'open' : 'taken'
    },
    connections: () => readEntries().filter((entry) => 'host' in entry),
    stop() {
      stopping ??= (async () => {
        kill('SIGTERM')
        const timer = setTimeout(() => kill('SIGKILL'), STOP_MS)
        await exited
        clearTimeout(timer)
        try {
          readLog()
        } finally {
          process.off('exit', cleanUp)
          cleanUp()
        }
      })()
      return stopping
    },
  }
}

function readText(log: string): string {
  try {
    return readFileSync(log, 'utf8')
  } catch (error) {
    throw new Error(
      `The list of hosts the app connected to can't be read any more: ${(error as Error).message}`,
    )
  }
}

function pick(names: readonly string[]): NodeJS.ProcessEnv {
  const entries = names.map((name) => [name, process.env[name]] as const)
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined))
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return
  try {
    process.kill(-child.pid, signal)
  } catch (error) {
    // Nothing is left to stop. macOS says EPERM when only ended processes remain in the group.
    const { code } = error as NodeJS.ErrnoException
    if (code !== 'ESRCH' && code !== 'EPERM') throw error
  }
}

/**
 * Keeps the end of what the app prints, and hides the values of its variables in it. A value is
 * only recognised when it is whole, so this happens before the text is shortened or split.
 */
function collectOutput(child: ChildProcess, secrets: readonly string[]): () => string[] {
  const longest = Math.max(0, ...secrets.map((name) => process.env[name]?.length ?? 0))
  const limit = OUTPUT_TAIL + longest
  // Kept apart, so that one stream can't break up a value in the other.
  const readers = [child.stderr, child.stdout].map((stream) => {
    let text = ''
    let isCut = false
    stream?.setEncoding('utf8').on('data', (chunk: string) => {
      text += chunk
      isCut ||= text.length > limit
      text = text.slice(-limit)
    })
    return () => {
      const hidden = hideEnvValues(text, secrets)
      // The cut may have gone through a value, or left an address's query without its start. What
      // is left of a value is shorter than the longest one, and a query ends with its line.
      return isCut ? hidden.slice(longest).replace(/^.*/, '…') : hidden
    }
  })
  return () => readers.map((read) => read())
}

/**
 * The first line that starts as an error message, or else one that mentions an error, or else the
 * last line. Node prints the code that threw before the message, and that also says `Error`.
 */
function usefulLine(outputs: readonly string[]): string {
  const lines = outputs.map((output) => output.split('\n').flatMap((line) => line.trim() || []))
  const line =
    lines.flat().find((candidate) => /^[\w.]*error( \[\w+\])?:/i.test(candidate)) ??
    lines.flat().find((candidate) => /error\b/i.test(candidate)) ??
    lines.find((some) => some.length > 0)?.at(-1)
  return line === undefined ? '' : `It said: ${withoutQueries(line).slice(0, 300)}`
}

/** Another program can still take the port before the app does. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
    })
  })
}
