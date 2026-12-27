import { execFile } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { beforeAll, describe, expect, test } from 'vitest'
import type { Connection } from '../src/target/connection.js'
import { startBackend, tempFolder } from './stand-ins.js'

type Guard = typeof import('../src/target/guard.cjs')

const fixture = (name: string) => fileURLToPath(new URL(`fixtures/${name}`, import.meta.url))
const guard = fileURLToPath(new URL('../dist/target/guard.cjs', import.meta.url))

let port: number
beforeAll(async () => {
  const backend = await startBackend()
  port = backend.port
  return backend.close
})

/** Makes one connection in a process that has the guard and a made-up network. */
async function connect(way: string, options: { to?: string; allowed: string[]; port?: number }) {
  const folder = tempFolder()
  const log = join(folder, 'log')
  const preload = join(folder, 'preload.cjs')
  writeFileSync(log, '')
  writeFileSync(
    preload,
    `require(${JSON.stringify(guard)}).guardConnections(${JSON.stringify({ allowed: options.allowed, log, preload })})`,
  )
  const required = ['--require', fixture('fake-network.cjs'), '--require', preload]
  // Loaded in both ways, as the kit does.
  const env = { ...process.env, NODE_OPTIONS: required.map((arg) => JSON.stringify(arg)).join(' ') }
  const args = [
    ...required,
    fixture('client.mjs'),
    way,
    options.to ?? 'api.test',
    String(options.port ?? port),
  ]
  const { stdout } = await promisify(execFile)(process.execPath, args, { env })
  const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean)
  return { said: stdout.trim(), log: lines.map((line) => JSON.parse(line) as Connection) }
}

const tcp = ['fetch', 'http', 'http2', 'net', 'worker', 'child process']
const ownAddress = ['lookup', 'resolve4', 'resolveAny', 'promised lookup', 'own resolver']

describe.each([...tcp, ...ownAddress])('%s', (way) => {
  test('reaches a listed host', async () => {
    const { said, log } = await connect(way, { allowed: [`api.test:${port}`] })
    expect(said).toBe('connected')
    expect(log).toEqual([{ host: `api.test:${port}`, blocked: false }])
  })

  test('is stopped at an unlisted host, by name', async () => {
    const { said, log } = await connect(way, { allowed: [`other.test:${port}`] })
    expect(said).toContain(`blocked a connection to api.test:${port}`)
    expect(log).toEqual([{ host: `api.test:${port}`, blocked: true }])
  })

  test('is stopped at another port of a listed host', async () => {
    const { log } = await connect(way, { allowed: ['api.test:443'] })
    expect(log).toEqual([{ host: `api.test:${port}`, blocked: true }])
  })
})

const udp = ['udp', 'udp, part of a message', 'connected udp']

test.each(['tls', ...udp])('%s is stopped at an unlisted host', async (way) => {
  const { said, log } = await connect(way, { allowed: [] })
  expect(said).toContain('blocked a connection')
  expect(log).toEqual([{ host: `api.test:${port}`, blocked: true }])
})

test('a redirect to an unlisted host is stopped', async () => {
  const { said, log } = await connect('fetch, following redirects', {
    allowed: [`api.test:${port}`],
  })
  expect(said).toContain('blocked a connection to elsewhere.test')
  expect(log).toEqual([
    { host: `api.test:${port}`, blocked: false },
    { host: `elsewhere.test:${port}`, blocked: true },
  ])
})

test.each([
  ['203.0.113.10', '203.0.113.10'],
  ['::ffff:203.0.113.10', '203.0.113.10'],
  ['API.test', 'api.test'],
])('%s is known as %s', async (to, name) => {
  const { log } = await connect('net', { to, allowed: [] })
  expect(log).toEqual([{ host: `${name}:${port}`, blocked: true }])
})

test.each(['net', ...udp])('%s: an address written as one number is recognised', async (way) => {
  const { log } = await connect(way, { to: '3405803786', allowed: [] })
  expect(log).toEqual([{ host: `203.0.113.10:${port}`, blocked: true }])
})

test('udp to this machine is open', async () => {
  for (const way of udp) {
    expect(await connect(way, { to: '127.0.0.1', allowed: [] })).toEqual({
      said: 'connected',
      log: [],
    })
  }
})

test('a bare address that nobody looked up needs its own entry', async () => {
  const to = '203.0.113.10'
  expect((await connect('net', { to, allowed: [`api.test:${port}`] })).log[0]?.blocked).toBe(true)
  expect((await connect('net', { to, allowed: [`${to}:${port}`] })).said).toBe('connected')
})

test('a server that listens keeps no listener of the guard', async () => {
  const folder = tempFolder()
  const options = JSON.stringify({ allowed: [], log: join(folder, 'log'), preload: '' })
  const code = `require(${JSON.stringify(guard)}).guardConnections(${options})
    const server = require('net').createServer()
    const count = () => server.listenerCount(require('events').errorMonitor)
    server.listen(0, '127.0.0.1', () => {
      console.log(count())
      server.close()
    })
    console.log(count())`
  const { stdout } = await promisify(execFile)(process.execPath, ['-e', code])
  expect(stdout).toBe('1\n0\n')
})

test.each(['127.0.0.1', 'localhost'])('%s is always open', async (to) => {
  expect(await connect('net', { to, allowed: [] })).toEqual({ said: 'connected', log: [] })
})

test('a private address is another machine, and every way to write this one is local', () => {
  const { isLocalHost, normalizeHost } = createRequire(import.meta.url)(guard) as Guard
  const isLocal = (host?: string) => isLocalHost(normalizeHost(host))
  for (const host of ['::1', '::ffff:127.0.0.1', '0.0.0.0', '::', '127.1.2.3', undefined]) {
    expect(isLocal(host), String(host)).toBe(true)
  }
  for (const host of ['192.168.1.5', '10.0.0.1', 'localhost.test', '127.0.0.1.test', 'fe80::1']) {
    expect(isLocal(host), host).toBe(false)
  }
})
