import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import type { Page } from 'playwright'

const SERVER = fileURLToPath(new URL('../.output/server/index.mjs', import.meta.url))
const PROBE = new URL('./server-probe.mjs', import.meta.url).href

export interface ServerReading {
  heap: number
  external: number
  connections: string[]
}

export interface BrowserReading {
  heap: number
  nodes: number
  listeners: number
}

export function spawnServer(mode: string, port = 0) {
  return spawn(process.execPath, ['--expose-gc', '--import', PROBE, SERVER], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      NUXT_PUBLIC_SAMPLE_MODE: mode,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as { port: number }
  server.close()
  await once(server, 'close')
  return port
}

export async function startServer(mode: string) {
  const port = await freePort()
  const child = spawnServer(mode, port)
  let output = ''
  child.stderr?.on('data', (chunk) => {
    output += chunk
  })
  // The server prints its address once it accepts connections.
  await Promise.race([
    once(child.stdout as NodeJS.ReadableStream, 'data'),
    once(child, 'exit').then(() => Promise.reject(new Error(`The server stopped: ${output}`))),
  ])
  child.stdout?.resume()

  return {
    origin: `http://127.0.0.1:${port}`,
    async read(): Promise<ServerReading> {
      const reply = once(child, 'message', { signal: AbortSignal.timeout(10_000) })
      child.send('read')
      return (await reply)[0]
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return
      const exited = once(child, 'exit')
      child.kill('SIGKILL')
      await exited
    },
  }
}

/** Asks the app's own router for another page, in the same tab. Settles when the router does. */
export async function changePage(page: Page, path: string) {
  await page.evaluate(async (to) => {
    const root = document.querySelector('#__nuxt') as Element & {
      __vue_app__: { config: { globalProperties: { $router: { push(to: string): unknown } } } }
    }
    await root.__vue_app__.config.globalProperties.$router.push(to)
  }, path)
}

/** Changes page and waits until the new page is on screen. */
export async function visit(page: Page, path: string) {
  await changePage(page, path)
  // Not waitForSelector: it returns a handle that keeps the page's elements in memory.
  await page.locator(`main[data-page="${path}"]`).waitFor({ timeout: 10_000 })
}

export async function readBrowser(page: Page): Promise<BrowserReading> {
  const client = await page.context().newCDPSession(page)
  for (let pass = 0; pass < 4; pass++) {
    await client.send('HeapProfiler.collectGarbage')
    await page.waitForTimeout(50)
  }
  const { usedSize } = await client.send('Runtime.getHeapUsage')
  const { nodes, jsEventListeners } = await client.send('Memory.getDOMCounters')
  await client.detach()
  return { heap: usedSize, nodes, listeners: jsEventListeners }
}
