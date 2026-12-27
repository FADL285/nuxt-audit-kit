import { arch, cpus, platform, release, totalmem } from 'node:os'
import { resolve } from 'node:path'
import type { Check } from '../checks/check.js'
import { type Config, ConfigError } from '../config/load.js'
import { markProcessesOfThisRun } from '../machine/leftovers.js'
import { inspectMachine } from '../machine/machine.js'
import { planPages } from '../pages/plan.js'
import { writeReport } from '../report/write.js'
import {
  type CheckSummary,
  FORMAT_VERSION,
  type RunFile,
  type SummaryFile,
} from '../results/files.js'
import { createRunFolder, wouldBeTracked, writeJson } from '../results/folder.js'
import { worstResult } from '../results/result.js'
import { kitVersion } from '../version.js'
import { announce, type PlannedCheck } from './announce.js'
import { notRun, runCheck } from './run-check.js'

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

export interface RunRequest {
  command: string
  checks: readonly Check[]
  configFile: string
  config: Config
}

export interface FinishedRun {
  folder: string
  summary: SummaryFile
  /** The path of the report page, or nothing if it couldn't be written. */
  report: string | undefined
}

/** Runs the checks one after another and saves what happened, also when the run is stopped. */
export async function run(request: RunRequest): Promise<FinishedRun> {
  const { command, checks, configFile, config } = request
  refuseAddressWhereOutputIsNeeded(checks, config)
  const planned = checks.map((check) => ({ check, plan: planPages(config, check.workload) }))

  const interrupt = new AbortController()
  const onStopSignal = () => {
    if (!interrupt.signal.aborted) console.error('Stopping and saving what was measured...')
    interrupt.abort()
  }
  for (const name of STOP_SIGNALS) process.on(name, onStopSignal)

  try {
    const startedAt = new Date()
    const folder = openRunFolder(config, startedAt)
    writeJson(folder, 'run.json', {
      formatVersion: FORMAT_VERSION,
      command,
      startedAt: startedAt.toISOString(),
      configFile: resolve(configFile),
      config,
      versions: { kit: kitVersion(), node: process.versions.node },
      machine: {
        platform: platform(),
        release: release(),
        arch: arch(),
        cpu: cpus()[0]?.model ?? null,
        cores: cpus().length,
        memoryBytes: totalmem(),
      },
    } satisfies RunFile)

    await warnAboutMachine(config)
    warnAboutUnnamedVariables(config)
    markProcessesOfThisRun()
    for (const entry of planned) announce(entry, config)
    const results = await runInOrder(planned, config, interrupt.signal)
    const summary: SummaryFile = {
      formatVersion: FORMAT_VERSION,
      app: config.name,
      result: worstResult(results.map(({ result }) => result)),
      checks: results,
    }
    writeJson(folder, 'summary.json', summary)
    return { folder, summary, report: tryToWriteReport(folder) }
  } finally {
    for (const name of STOP_SIGNALS) process.off(name, onStopSignal)
  }
}

/** The results are already saved, so a fault in the page must not change the outcome. */
function tryToWriteReport(folder: string): string | undefined {
  try {
    return writeReport(folder)
  } catch (error) {
    console.error("Warning: the report page couldn't be written.", error)
    return undefined
  }
}

async function runInOrder(
  planned: readonly PlannedCheck[],
  config: Config,
  interrupted: AbortSignal,
) {
  const results: CheckSummary[] = []
  let blocked: string | undefined
  for (const { check, plan } of planned) {
    if (interrupted.aborted) blocked ??= 'Not run, because the run was stopped.'
    if (blocked) {
      results.push(notRun(check, config, blocked))
      continue
    }
    const { summary, abandoned } = await runCheck(check, plan, config, interrupted)
    results.push(summary)
    // It may still be working in the background, which would disturb the next measurement.
    if (abandoned) blocked = `Not run, because ${check.name} didn't stop when asked.`
  }
  return results
}

function refuseAddressWhereOutputIsNeeded(checks: readonly Check[], config: Config): void {
  const names = checks.filter((check) => check.needsBuiltOutput).map(({ name }) => name)
  if ('url' in config.target && names.length > 0) {
    throw new ConfigError(
      `target.url: ${names.join(', ')} can't measure an app by its address. Use target.output instead.`,
    )
  }
}

async function warnAboutMachine({ target }: Config): Promise<void> {
  const port = 'url' in target ? Number(new URL(target.url).port) : undefined
  for (const { level, text, fix } of await inspectMachine(port)) {
    if (level !== 'ok') console.error(`Warning: ${[text, fix].filter(Boolean).join('. ')}`)
  }
}

/** The app doesn't get them, so it may run in another way than the developer expects. */
function warnAboutUnnamedVariables({ target, env }: Config): void {
  // The kit didn't start an app at an address, so it can't know what that app got.
  if ('url' in target) return
  const unnamed = Object.keys(process.env)
    .filter((name) => /^NUXT_(?!AUDIT_KIT_)/.test(name) && !env.includes(name))
    .sort()
  if (unnamed.length === 0) return
  console.error(
    `Warning: the app won't get ${unnamed.join(', ')}, because the config doesn't name ${unnamed.length > 1 ? 'them' : 'it'} in env. Add what the app needs.`,
  )
}

function openRunFolder(config: Config, startedAt: Date): string {
  let folder: string
  try {
    folder = createRunFolder(config.results, config.name, startedAt)
  } catch (error) {
    throw new ConfigError(`results: can't create the folder: ${(error as Error).message}`)
  }
  if (wouldBeTracked(folder)) {
    console.error(`Warning: git would track the results in ${config.results}. Ignore that folder.`)
  }
  return folder
}
