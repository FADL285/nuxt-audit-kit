import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { StartOptions } from '../../target/start.js'

const PROBE = fileURLToPath(new URL('probe.cjs', import.meta.url))
const TIMEOUT_MS = 30_000

/** Given to the probe in an environment variable, as JSON. */
export interface ProbeOptions {
  /** Where the probe writes its port. The system picks it, so another program can't have it. */
  portFile: string
  /** Made for one server process. The probe answers nothing without it. */
  key: string
}

/** What the probe answers. Sizes are in bytes. */
export interface MemoryReading {
  jsHeap: number
  external: number
  rss: number
  /** False when garbage collection didn't run as often as it was asked to. */
  collected: boolean
  /** How many HTTP requests this process got since it started. */
  served: number
  /** How many of them were still open when the memory was read. */
  open: number
}

export interface MemoryReader {
  /** What `startTarget` needs so that the app answers. Good for one process. */
  startOptions: StartOptions
  read(signal: AbortSignal): Promise<MemoryReading>
  close(): void
}

export function createMemoryReader(): MemoryReader {
  const folder = mkdtempSync(join(tmpdir(), 'nuxt-audit-kit-probe-'))
  const options: ProbeOptions = {
    portFile: join(folder, 'port'),
    key: randomBytes(32).toString('hex'),
  }
  return {
    startOptions: {
      nodeArgs: ['--expose-gc', '--require', PROBE],
      env: { NUXT_AUDIT_KIT_PROBE: JSON.stringify(options) },
    },
    read: (signal) => ask(options, signal),
    close: () => rmSync(folder, { recursive: true, force: true }),
  }
}

async function ask({ portFile, key }: ProbeOptions, signal: AbortSignal): Promise<MemoryReading> {
  const port = Number(readFileSync(portFile, 'utf8'))
  const socket = connect({ port, host: '127.0.0.1' })
  const either = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])
  const stop = () => socket.destroy(either.reason)
  either.addEventListener('abort', stop)
  try {
    socket.setEncoding('utf8').write(key)
    let answer = ''
    for await (const chunk of socket) answer += chunk
    return JSON.parse(answer) as MemoryReading
  } finally {
    either.removeEventListener('abort', stop)
    socket.destroy()
  }
}
