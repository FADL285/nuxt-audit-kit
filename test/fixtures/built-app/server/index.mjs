// Stands in for a built Nuxt server. APP_MODE makes it misbehave.
import { spawn } from 'node:child_process'
import dns from 'node:dns'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'

const { APP_MODE: mode, HOST, PORT } = process.env

// Every made-up host is a server that the test started on this machine.
dns.lookup = (_host, options, done) =>
  options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)

if (mode === 'exits') {
  console.error('Starting\nError: Cannot find the database settings\n    at start.js')
  process.exit(7)
}

// Counts the starts, and lets another program answer on a port before this app can take it.
const starts = Number(existsSync('starts') ? readFileSync('starts', 'utf8') : 0) + 1
writeFileSync('starts', String(starts))
const takePort = async (port) => {
  const code = `require('http').createServer((_, r) => r.end('"not the app"'))
    .listen(${port}, '127.0.0.1', () => console.log('ready'))`
  // Without the environment, it isn't guarded, like a program that the app knows nothing about.
  const other = spawn(process.execPath, ['-e', code], { env: {} })
  await once(other.stdout, 'data')
}
if (mode === 'loses its port' || (mode === 'loses its port once' && starts === 1)) {
  await takePort(PORT)
  // Gives the kit time to be fooled by the answer.
  await sleep(300)
}
if (mode === 'needs another port') {
  const other = createServer().listen(0, HOST)
  await once(other, 'listening')
  createServer().listen(other.address().port, HOST)
}

const secret = process.env.DB_URL
const address = 'https://user:made-up-password@api.test/items?token=made-up name&more="made-up"'
const lastWords = {
  'prints a long line': `Error: ${'x'.repeat(270)} cannot open ${secret}`,
  'prints a lot': `cannot open ${secret}${'x'.repeat(3990)}`,
  'prints even more': `cannot open ${secret}${'x'.repeat(4010)}`,
  'prints several lines': `Error: cannot open ${secret}`,
  'prints an address': `Error: [GET] "${address}": 500 Server Error`,
  'prints an address in an address':
    'Error: [GET] "https://api.test/x?token=made-up name&next=http://b.test:80" refused me@c.test',
  'prints the end of an address': `[GET] "${address}${'x'.repeat(3980)}": 500 Server Error`,
}
if (lastWords[mode]) {
  console.error(lastWords[mode])
  process.exit(1)
}

if (mode === 'throws') {
  throw new TypeError('The shop has no name')
}

let helper
if (mode === 'stubborn') {
  process.on('SIGTERM', () => {})
  const code = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'
  helper = spawn(process.execPath, ['-e', code], { stdio: 'inherit' })
}
if (mode === 'leaves a helper') {
  const code = 'setTimeout(() => {}, 2000)'
  spawn(process.execPath, ['-e', code], { detached: true, stdio: 'inherit' }).unref()
}
if (mode === 'calls-on-start') {
  await fetch('http://unlisted.test:8443/')
}

const answers = {
  '/env': () => process.env,
  '/pids': () => [process.pid, helper?.pid].filter(Boolean),
  '/call': async (url) => {
    const response = await fetch(url.searchParams.get('to'))
    return `${response.status} ${await response.text()}`
  },
  '/call-from-worker': async (url) => {
    const code = `fetch(${JSON.stringify(url.searchParams.get('to'))}).catch(() => {})`
    const options = JSON.parse(url.searchParams.get('options'))
    await once(new Worker(code, { eval: true, ...options }), 'exit')
    return 'done'
  },
  '/exit': () => process.exit(3),
}

createServer(async (request, response) => {
  if (mode === 'silent') return
  const url = new URL(request.url, 'http://localhost')
  try {
    const answer = await answers[url.pathname]?.(url)
    response.statusCode = answer === undefined ? 404 : 200
    response.end(JSON.stringify(answer ?? null))
  } catch (error) {
    response.statusCode = 500
    response.end(JSON.stringify(String(error.cause ?? error)))
  }
})
  // Nuxt's own server also ends with code 0 here.
  .on('error', (error) => {
    console.error(error)
    process.exit(0)
  })
  .listen(Number(PORT), HOST)
