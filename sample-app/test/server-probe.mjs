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
  for (let pass = 0; pass < 4; pass++) {
    globalThis.gc()
    await wait(50)
  }
  const { heapUsed, external } = process.memoryUsage()
  process.send({ heap: heapUsed, external, connections })
})
