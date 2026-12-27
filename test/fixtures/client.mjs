// Connects in the way named by its first argument, and prints `connected` or the error.
import { execFileSync } from 'node:child_process'
import dgram from 'node:dgram'
import { lookup, promises, resolve4, resolveAny } from 'node:dns'
import { once } from 'node:events'
import http from 'node:http'
import http2 from 'node:http2'
import net from 'node:net'
import tls from 'node:tls'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { isMainThread, Worker } from 'node:worker_threads'

const file = fileURLToPath(import.meta.url)
const [way, host, port] = process.argv.slice(2)
const open = async (socket, event = 'connect') => {
  await once(socket, event)
  socket.destroy()
}
const openAddress = (address) => open(net.connect({ host: address, port: Number(port) }))

const ways = {
  fetch: () => fetch(`http://${host}:${port}/`),
  'fetch, following redirects': () => fetch(`http://${host}:${port}/redirect`),
  http: async () => (await once(http.get({ host, port }), 'response'))[0].resume(),
  http2: () => open(http2.connect(`http://${host}:${port}`)),
  net: () => open(net.connect(Number(port), host)),
  tls: () => open(tls.connect({ host, port: Number(port) }), 'secureConnect'),
  udp: () => promisify((done) => dgram.createSocket('udp4').send('x', Number(port), host, done))(),
  'udp, part of a message': () =>
    promisify((done) => dgram.createSocket('udp4').send('xyz', 1, 1, Number(port), host, done))(),
  'connected udp': async () => dgram.createSocket('udp4').connect(Number(port), host),
  lookup: async () => openAddress((await promisify(lookup)(host)).address),
  resolve4: async () => openAddress((await promisify(resolve4)(host))[0]),
  resolveAny: async () => openAddress((await promisify(resolveAny)(host))[0].address),
  'promised lookup': async () => openAddress((await promises.lookup(host)).address),
  'own resolver': async () => openAddress((await new promises.Resolver().resolve4(host))[0]),
  worker: async () => {
    const worker = new Worker(file, { argv: ['net', host, port], env: {}, stdout: true })
    const [chunk] = await once(worker.stdout, 'data')
    if (String(chunk).trim() !== 'connected') throw new Error(String(chunk))
  },
  'child process': async () => {
    const output = String(execFileSync(process.execPath, [file, 'net', host, port])).trim()
    if (output !== 'connected') throw new Error(output)
  },
}

try {
  await ways[way]()
  console.log('connected')
} catch (error) {
  console.log(String(error.cause ?? error))
}
// An open UDP socket would keep it running.
if (isMainThread) process.exit()
