import type { Reading } from '../checks/check.js'
import type { Config } from '../config/load.js'
import type { Result } from './result.js'

/** Raise it when a change to either file could break someone who reads it. */
export const FORMAT_VERSION = 1

/** `run.json`: what was run, with which settings, and where. */
export interface RunFile {
  formatVersion: typeof FORMAT_VERSION
  command: string
  startedAt: string
  configFile: string
  /** Holds the names of environment variables, never their values. */
  config: Config
  versions: { kit: string; node: string }
  machine: {
    platform: string
    release: string
    arch: string
    cpu: string | null
    cores: number
    memoryBytes: number
  }
}

/** `summary.json`: the results and every reading. */
export interface SummaryFile {
  formatVersion: typeof FORMAT_VERSION
  app: string
  /** The worst result of all checks. */
  result: Result
  checks: CheckSummary[]
}

export interface CheckSummary {
  name: string
  result: Result
  reasons: string[]
  startedAt: string
  durationMs: number
  readings: Reading[]
  details: Record<string, unknown>
}
