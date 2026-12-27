import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'

/**
 * How long one address of a host may take before the next one is tried. Node's own 250 ms is too short
 * for a distant host: it then gives up on the only address that works. This also covers one lost packet.
 */
const ADDRESS_TIMEOUT_MS = 2000

export interface Gate {
  /** The address to give Chromium as its proxy. */
  readonly url: string
  readonly used: ReadonlySet<string>
  readonly blocked: ReadonlySet<string>
  /** Set when an allowed host couldn't be reached. Pages may be missing content then. */
  readonly problem: string | undefined
  close(): void
}

/**
 * A proxy on this machine that every connection of the browser to another machine goes through. It
 * sees what page events don't: redirects, preconnects, workers and WebSockets.
 */
export async function openGate(allowedHosts: readonly string[]): Promise<Gate> {
  const used = new Set<string>()
  const blocked = new Set<string>()
  const sockets = new Set<Duplex>()
  let problem: string | undefined

  const mayPass = (host: string) => {
    const allowed = allowedHosts.includes(host)
    ;(allowed ? used : blocked).add(host)
    return allowed
  }
  const unreachable = (host: string, { code, message }: NodeJS.ErrnoException) => {
    problem ??= `The browser couldn't reach ${host} (${code ?? message}).`
  }

  // Plain HTTP. Closing without an answer, so that the page doesn't take it for the host's own.
  const server = http.createServer((request, response) => {
    if (!URL.canParse(request.url ?? '')) return void request.socket.destroy()
    const url = new URL(request.url ?? '')
    const host = `${url.hostname}:${url.port || 80}`
    if (!mayPass(host)) return void request.socket.destroy()

    const { 'proxy-connection': _, ...headers } = request.headers
    const options = {
      method: request.method,
      headers,
      autoSelectFamilyAttemptTimeout: ADDRESS_TIMEOUT_MS,
    }
    const onward = http.request(url, options, (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.rawHeaders)
      answer.on('error', () => response.destroy())
      answer.pipe(response)
    })
    onward.on('error', (error) => {
      if (!response.headersSent && !response.destroyed) unreachable(host, error)
      response.destroy()
    })
    // The page may leave before the answer is complete.
    response.on('close', () => onward.destroy())
    request.pipe(onward)
  })

  // HTTPS and every kind of WebSocket.
  server.on('connect', (request, socket: Duplex, head: Buffer) => {
    if (!URL.canParse(`https://${request.url}`)) return void socket.destroy()
    const url = new URL(`https://${request.url}`)
    const host = `${url.hostname}:${url.port || 443}`
    socket.on('error', () => socket.destroy())
    if (!mayPass(host)) return void socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')

    const onward = net.connect({
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(url.port || 443),
      autoSelectFamilyAttemptTimeout: ADDRESS_TIMEOUT_MS,
    })
    let connected = false
    onward.on('connect', () => {
      connected = true
      socket.write('HTTP/1.1 200 Connection established\r\n\r\n')
      onward.write(head)
      onward.pipe(socket).pipe(onward)
    })
    onward.on('error', (error) => {
      if (!connected && !socket.destroyed) unreachable(host, error)
      socket.destroy()
    })
    socket.on('close', () => onward.destroy())
    onward.on('close', () => socket.destroy())
  })

  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', resolve)
  })

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    used,
    blocked,
    get problem() {
      return problem
    },
    close() {
      server.close()
      for (const socket of sockets) socket.destroy()
    },
  }
}
