import { spawnSync } from 'node:child_process'
import { freemem } from 'node:os'
import { findLeftovers } from './leftovers.js'
import { busyPorts } from './ports.js'

/** Nuxt's default port, and the next one it tries. */
const NUXT_PORTS = [3000, 3001]
const LOW_MEMORY_BYTES = 2 * 1024 ** 3

export interface Finding {
  /** `problem` means the kit can't be trusted to work here. `warn` means readings may suffer. */
  level: 'ok' | 'warn' | 'problem'
  text: string
  /** What the developer can do about it. */
  fix?: string
}

/**
 * Looks at the machine without changing anything. `expectedPort` is the port of an app that is
 * meant to be running.
 */
export async function inspectMachine(expectedPort?: number): Promise<Finding[]> {
  const ports = NUXT_PORTS.filter((port) => port !== expectedPort)
  return [
    nodeFinding(process.versions.node),
    memoryFinding(availableMemory()),
    portsFinding(ports, await busyPorts(ports)),
    leftoversFinding(findLeftovers()),
  ]
}

/** Keep it the same as `engines` in package.json. */
export function nodeFinding(version: string): Finding {
  const [major = 0, minor = 0] = version.split('.').map(Number)
  const supported = major >= 24 || (major === 22 && minor >= 13)
  if (supported) return { level: 'ok', text: `Node ${version}` }
  return {
    level: 'problem',
    text: `Node ${version} isn't supported`,
    fix: 'Install Node 24, or 22.13 or newer: https://nodejs.org/en/download',
  }
}

export function memoryFinding(bytes: number | undefined): Finding {
  if (bytes === undefined) return { level: 'warn', text: "Free memory couldn't be read" }
  const text = `${(bytes / 1024 ** 3).toFixed(1)} GB of memory is free`
  if (bytes >= LOW_MEMORY_BYTES) return { level: 'ok', text }
  return { level: 'warn', text: `Only ${text}`, fix: 'Close other apps before you measure.' }
}

/** Memory that apps can still get, including caches that the system would give up. */
export function availableMemory(): number | undefined {
  if (process.platform === 'darwin') {
    // Node counts only untouched pages on macOS, which are few even on an idle machine.
    return parseVmStat(spawnSync('vm_stat', { encoding: 'utf8' }).stdout ?? '')
  }
  // Older Node versions don't have it, and doctor has to run there to say they aren't supported.
  return process.availableMemory?.() ?? freemem()
}

/** Free pages, file caches and pages that apps marked as disposable. */
export function parseVmStat(text: string): number | undefined {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1])
  const pages = ['Pages free', 'File-backed pages', 'Pages purgeable'].map((name) =>
    Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)?.[1]),
  )
  const bytes = pages.reduce((sum, count) => sum + count, 0) * pageSize
  return Number.isNaN(bytes) ? undefined : bytes
}

function portsFinding(ports: readonly number[], busy: readonly number[]): Finding {
  if (busy.length === 0) return { level: 'ok', text: `Nothing is using port ${ports.join(' or ')}` }
  return {
    level: 'warn',
    text: `Something is using port ${busy.join(' and ')}`,
    fix: 'If it is a dev server or another app, stop it before you measure.',
  }
}

function leftoversFinding(leftovers: ReturnType<typeof findLeftovers>): Finding {
  if (leftovers === undefined) {
    return { level: 'warn', text: "Leftover processes couldn't be listed, because 'ps' failed" }
  }
  if (leftovers.length === 0) return { level: 'ok', text: 'No processes left from an earlier run' }
  const list = leftovers.map(({ pid, name }) => `${name} (${pid})`).join(', ')
  return {
    level: 'warn',
    text: `Processes from another run are still there: ${list}`,
    fix: `If that run is over, stop them with: kill ${leftovers.map(({ pid }) => pid).join(' ')}`,
  }
}
