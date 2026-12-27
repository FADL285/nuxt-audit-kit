import { parseArgs } from 'node:util'
import type { Check } from '../checks/check.js'
import { loadConfig } from '../config/load.js'
import { exitCodeFor } from '../results/result.js'
import { run } from '../runner/run.js'
import { type Command, UsageError } from './command.js'

/** The command of one check, or of several under one name. */
export function runChecksCommand(name: string, summary: string, checks: readonly Check[]): Command {
  return {
    name,
    usage: '<config>',
    summary,
    async run(args) {
      const configFile = readConfigPath(args)
      if (checks.length === 0) throw new UsageError('This version has no checks yet')

      const config = loadConfig(configFile)
      const { folder, summary } = await run({ command: name, checks, configFile, config })
      for (const check of summary.checks) {
        console.log(`${check.name}: ${check.result}`)
        for (const reason of check.reasons) console.log(`  ${reason}`)
      }
      console.log(`Results: ${folder}`)
      return exitCodeFor(summary.result)
    },
  }
}

function readConfigPath(args: string[]): string {
  let positionals: string[]
  try {
    positionals = parseArgs({ args, allowPositionals: true, options: {} }).positionals
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
  const [path, ...extra] = positionals
  if (path === undefined || extra.length > 0)
    throw new UsageError('Give the path of one config file')
  return path
}
