// Stands in for a built Nuxt server in the tests of server-memory. APP_MODE makes it misbehave.
import cluster from 'node:cluster'
import dns from 'node:dns'
import { createServer } from 'node:http'

const { APP_MODE: mode, HOST, PORT } = process.env

dns.lookup = (_host, options, done) =>
  options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)

const page = (data) =>
  `<html><main>A page</main><script type="application/json" id="__NUXT_DATA__">${JSON.stringify(data)}</script></html>`
const fine = page([['ShallowReactive', 1], { serverRendered: 2 }, true])
const errorPage = page([['ShallowReactive', 1], { error: 2 }, { statusCode: 3 }, 404])

/** What Nuxt sends when a page's useFetch failed and the page shows something else instead. */
const withDataError = (status) =>
  page([
    { _errors: 1 },
    ['ShallowReactive', 2],
    { fine: -1, failed: 3 },
    ['NuxtError', 4],
    { statusCode: 5 },
    status,
  ])

let requests = 0
const kept = []

async function answer(request, response) {
  requests++
  response.setHeader('content-type', 'Text/HTML;charset=utf-8')
  if (request.url === '/odd') {
    if (mode === 'redirects') {
      response.writeHead(302, { location: '/login?token=made-up' })
      return response.end()
    }
    if (mode === 'redirects elsewhere') {
      response.writeHead(302, { location: 'https://user:made-up@login.test/?token=made-up' })
      return response.end()
    }
    if (mode === 'sends nothing') return response.end('\n')
    if (mode === 'hides errors') return response.end(errorPage)
    const [, dataStatus] = /^data request gets (\d+)$/.exec(mode) ?? []
    if (dataStatus) return response.end(withDataError(Number(dataStatus)))
    if (mode === 'hides its data') return response.end('<html><main>A page</main></html>')
    if (mode === 'garbles its data') {
      return response.end('<html><script id="__NUXT_DATA__">[{</script></html>')
    }
    if (mode === 'sends json') {
      response.setHeader('content-type', 'application/json')
      return response.end('{}')
    }
    if (mode === 'cuts off') {
      response.writeHead(200, { 'content-length': 5000 })
      return response.write('<html>', () => response.destroy())
    }
  }
  if (mode?.startsWith('leaks, then ')) {
    kept.push(Array.from({ length: 25_000 }, Math.random))
    if (request.url === '/enough/0009') {
      if (mode.endsWith('breaks')) response.statusCode = 500
      if (mode.endsWith('ends')) process.exit(4)
      if (mode.endsWith('calls a backend')) await fetch('http://backend.test:8443/').catch(() => {})
    }
  }
  if (mode === 'restarts' && requests > 20) process.exit(4)
  if (mode === 'calls a backend') await fetch('http://backend.test:8443/').catch(() => {})
  response.end(fine)
}

if (mode === 'cluster' && cluster.isPrimary) {
  cluster.fork()
} else {
  createServer(answer).listen(Number(PORT), HOST)
}
