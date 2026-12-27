// Loaded into the built server by the tests. It reports memory after garbage collection, and
// every connection the server opens.
import { Socket } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'

const connections = []
const connect = Socket.prototype.connect
Socket.prototype.connect = function (...args) {
  connections.push(JSON.stringify(args[0]))
  return connect.apply(this, args)
}

process.on('message', async () => {
  const heap = []
  const external = []
  for (let pass = 0; pass < 4; pass++) {
    globalThis.gc()
    await wait(50)
    const usage = process.memoryUsage()
    heap.push(usage.heapUsed)
    external.push(usage.external)
  }
  // Node 24 sometimes reports about 260 KB too much for a single reading. Memory that is really
  // kept is in all of them, so the lowest one still shows it.
  process.send({ heap: Math.min(...heap), external: Math.min(...external), connections })
})
