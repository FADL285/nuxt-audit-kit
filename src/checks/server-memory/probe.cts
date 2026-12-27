// Loaded into the audited app before its own code. It reads the memory of the app's process when the
// kit asks for it. CommonJS, because `--require` also comes before the app's own preloads.
import diagnostics = require('node:diagnostics_channel')
import fs = require('node:fs')
import type http = require('node:http')
import net = require('node:net')
import perf = require('node:perf_hooks')
import timers = require('node:timers/promises')
import threads = require('node:worker_threads')

import type { MemoryReading, ProbeOptions } from './memory-reader.js'

const PASSES = 4
const PAUSE_MS = 50
const DRAIN_MS = 5000
const ATTEMPTS = 3

const { NUXT_AUDIT_KIT_PROBE: text } = process.env
// The app has no use for the key, and a process that it starts must not answer in its place.
delete process.env.NUXT_AUDIT_KIT_PROBE
if (text && threads.isMainThread) answerReadings(JSON.parse(text) as ProbeOptions)

function answerReadings({ portFile, key }: ProbeOptions): void {
  const { gc } = globalThis
  let served = 0
  let open = 0

  diagnostics.subscribe('http.server.request.start', (message) => {
    const { response } = message as { response: http.ServerResponse }
    served++
    open++
    response.once('close', () => open--)
  })

  async function read(): Promise<MemoryReading> {
    const deadline = Date.now() + DRAIN_MS
    for (let attempt = 1; ; attempt++) {
      while (open > 0 && Date.now() < deadline) await timers.setTimeout(10)
      const servedBefore = served
      const collected = await collectGarbage()
      // A request that came in meanwhile leaves memory behind, so try again when it's done. An app
      // that keeps calling itself never gets quiet, so that is only tried a few times.
      if (open > 0 ? Date.now() < deadline : served > servedBefore && attempt < ATTEMPTS) continue
      const { heapUsed, external, rss } = process.memoryUsage()
      return { jsHeap: heapUsed, external, rss, collected, served, open }
    }
  }

  /** Returns whether it really ran each time. */
  async function collectGarbage(): Promise<boolean> {
    let collections = 0
    const observer = new perf.PerformanceObserver((list) => {
      collections += list.getEntries().filter(isForcedFullCollection).length
    })
    observer.observe({ entryTypes: ['gc'] })
    // Several times, because what one pass finalizes can only be collected by a later one.
    for (let pass = 0; pass < PASSES; pass++) {
      gc?.()
      await timers.setTimeout(PAUSE_MS)
    }
    observer.disconnect()
    return collections >= PASSES
  }

  // Plain TCP, so that nothing the app does to `http` can touch it.
  const server = net.createServer((socket) => {
    let received = ''
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.on('data', (chunk: string) => {
      received += chunk
      if (received.length < key.length) return
      if (received !== key) {
        socket.destroy()
        return
      }
      void read().then((reading) => socket.end(JSON.stringify(reading)))
    })
  })
  server.listen(0, '127.0.0.1', () => {
    fs.writeFileSync(portFile, String((server.address() as net.AddressInfo).port))
  })
  server.unref()
}

function isForcedFullCollection(entry: perf.PerformanceEntry): boolean {
  const { NODE_PERFORMANCE_GC_MAJOR, NODE_PERFORMANCE_GC_FLAGS_FORCED } = perf.constants
  // Node's types leave out what only entries of this kind have.
  const { kind, flags } = (entry as unknown as { detail: { kind: number; flags: number } }).detail
  return kind === NODE_PERFORMANCE_GC_MAJOR && (flags & NODE_PERFORMANCE_GC_FLAGS_FORCED) !== 0
}
