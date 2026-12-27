// Loaded into the audited app before any of its own code, and into its workers. Node processes that
// it starts load it too, as long as they get its NODE_OPTIONS: one started with a replaced
// environment isn't guarded, and neither is any other program.
// CommonJS, because only `--require` runs early enough to come before the app's own preloads.
import dgram = require('node:dgram')
import dns = require('node:dns')
import events = require('node:events')
import fs = require('node:fs')
import nodeModule = require('node:module')
import net = require('node:net')
import workerThreads = require('node:worker_threads')

import type { GuardOptions, LogEntry } from './connection.js'

/** Every way to ask for an address. */
const LOOKUPS = ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny']

type AnyFunction = (this: unknown, ...args: unknown[]) => unknown
type Methods = Record<string, AnyFunction>

/**
 * Refuses every connection to another machine that isn't in the list. It also notes which ports the
 * app gets, so that the kit can tell the app from another program that answers on the same port.
 */
function guardConnections({ allowed, log, preload }: GuardOptions): void {
  const allowedHosts = new Set(allowed)
  const namesByAddress = new Map<string, Set<string>>()
  const reported = new Set<string>()

  /** Returns the error to fail with, or `undefined` when the connection may go ahead. */
  function check(rawHost: unknown, port: unknown): Error | undefined {
    const host = normalizeHost(rawHost)
    if (isLocalHost(host)) return undefined
    // A client that resolves names itself connects with a bare address. It gets the permission of
    // the names it asked for, and all of them must be allowed when several share the address.
    const known = [...(namesByAddress.get(host) ?? [])]
    const names = allowedHosts.has(`${host}:${port}`) || known.length === 0 ? [host] : known
    const targets = names.map((name) => `${name}:${port}`)
    const refused = targets.find((target) => !allowedHosts.has(target))
    for (const target of refused === undefined ? targets : [refused]) {
      report({ host: target, blocked: refused !== undefined })
    }
    if (refused === undefined) return undefined
    return Object.assign(new Error(`Nuxt Audit Kit blocked a connection to ${refused}`), {
      code: 'ERR_AUDIT_HOST_BLOCKED',
    })
  }

  function report(entry: LogEntry): void {
    const line = `${JSON.stringify(entry)}\n`
    if (reported.has(line)) return
    reported.add(line)
    fs.appendFileSync(log, line)
  }

  function remember(name: unknown, answer: unknown): void {
    for (const entry of [answer].flat()) {
      const address = typeof entry === 'string' ? entry : (entry as { address?: unknown })?.address
      if (typeof address !== 'string' || !net.isIP(address)) continue
      const key = normalizeHost(address)
      const names = namesByAddress.get(key) ?? new Set()
      namesByAddress.set(key, names.add(normalizeHost(name)))
    }
  }

  // Everything that speaks TCP in Node ends here: http, https, http2, tls, fetch and WebSocket.
  replace(
    net.Socket.prototype,
    'connect',
    (connect) =>
      function (this: unknown, ...args) {
        const { host, port, path } = connectTarget(args)
        const error = path === undefined ? check(host, port) : undefined
        if (!error) return connect.apply(this, args)
        // A name lookup that fails is the one error every client already handles at this point.
        const lookup = (_: string, __: unknown, done: (error: Error) => void) => done(error)
        return connect.call(this, { host: 'blocked.invalid', port: 1, lookup })
      },
  )

  replace(
    net.Server.prototype,
    'listen',
    (listen) =>
      function (this: unknown, ...args) {
        const server = this as net.Server
        const emitter: events.EventEmitter = server
        // Only watches. A normal listener would keep the error from ending the app.
        const onError = (error: NodeJS.ErrnoException & { port?: number }) => {
          if (error.code === 'EADDRINUSE' && error.port) report({ port: error.port, taken: true })
        }
        emitter.once(events.errorMonitor, onError)
        server.once('listening', () => {
          emitter.off(events.errorMonitor, onError)
          const address = server.address()
          if (typeof address === 'object' && address) report({ port: address.port, taken: false })
        })
        return listen.apply(this, args)
      },
  )

  replace(
    dgram.Socket.prototype,
    'connect',
    (connect) =>
      function (this: unknown, ...args) {
        const [port, host] = args
        const error = check(typeof host === 'string' ? host : undefined, Number(port))
        if (error) throw error
        return connect.apply(this, args)
      },
  )
  replace(
    dgram.Socket.prototype,
    'send',
    (send) =>
      function (this: unknown, ...args) {
        // send(message, [port, address]) or send(message, offset, length, [port, address]), told
        // apart as Node does. A connected socket has no address here: `connect` was checked.
        const [, second, third, fourth, fifth] = args
        const isLong = fifth || (fourth && typeof fourth !== 'function')
        const [port, host] = isLong ? [fourth, fifth] : [second, third]
        const error = typeof host === 'string' ? check(host, Number(port)) : undefined
        if (!error) return send.apply(this, args)
        const done = args.at(-1)
        if (typeof done !== 'function') throw error
        process.nextTick(done as () => void, error)
        return undefined
      },
  )

  for (const api of [dns, dns.Resolver.prototype]) {
    for (const name of LOOKUPS) {
      replace(
        api,
        name,
        (resolve) =>
          function (this: unknown, ...args) {
            const done = args.at(-1)
            if (typeof done !== 'function') return resolve.apply(this, args)
            return resolve.call(
              this,
              ...args.slice(0, -1),
              (error: unknown, ...answer: unknown[]) => {
                if (!error) remember(args[0], answer[0])
                done(error, ...answer)
              },
            )
          },
      )
    }
  }
  for (const api of [dns.promises, dns.promises.Resolver.prototype]) {
    for (const name of LOOKUPS) {
      replace(
        api,
        name,
        (resolve) =>
          async function (this: unknown, ...args) {
            const answer = await resolve.apply(this, args)
            remember(args[0], answer)
            return answer
          },
      )
    }
  }

  // A worker given its own Node options and environment inherits neither way of loading the guard.
  workerThreads.Worker = class Worker extends workerThreads.Worker {
    constructor(file: string | URL, options?: workerThreads.WorkerOptions) {
      const { execArgv } = options ?? {}
      const guarded = Array.isArray(execArgv)
        ? { ...options, execArgv: ['--require', preload, ...execArgv] }
        : options
      super(file, guarded)
    }
  }

  // Without this, `import { lookup } from 'node:dns'` would still give the original.
  nodeModule.syncBuiltinESMExports()
}

/** True for this machine only. A private address on the network is another machine. */
function isLocalHost(host: string): boolean {
  return /^(|localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\])$/.test(host)
}

/** Writes a host the way the config loader does, so that the two can be compared. */
function normalizeHost(host: unknown): string {
  if (host === undefined || host === null) return ''
  const text = String(host)
  let name: string
  try {
    name = new URL(`https://${net.isIPv6(text) ? `[${text}]` : text}`).hostname
  } catch {
    return text
  }
  // ::ffff:a.b.c.d reaches the same machine as a.b.c.d.
  const [, high, low] = /^\[::ffff:([0-9a-f]+):([0-9a-f]+)\]$/.exec(name) ?? []
  if (high === undefined || low === undefined) return name
  const bytes = [high, low].flatMap((part) => {
    const value = Number.parseInt(part, 16)
    return [value >> 8, value & 255]
  })
  return bytes.join('.')
}

/** Reads the arguments of `socket.connect`, which net also calls with an already parsed list. */
function connectTarget(args: unknown[]): { host?: unknown; port?: unknown; path?: unknown } {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args
  if (typeof first === 'object' && first !== null) {
    const { host, port, path } = first as Record<string, unknown>
    return path ? { path } : { host, port: Number(port) }
  }
  if (typeof first === 'string' && !(Number(first) >= 0)) return { path: first }
  return { host: typeof second === 'string' ? second : undefined, port: Number(first) }
}

/** Keeps the original's own properties: `util.promisify` depends on one that `dns.lookup` has. */
function replace(owner: object, name: string, wrap: (original: AnyFunction) => AnyFunction): void {
  const methods = owner as Methods
  const original = methods[name]
  if (!original) return
  const wrapped = wrap(original)
  Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(original))
  methods[name] = wrapped
}

export = { guardConnections, isLocalHost, normalizeHost }
