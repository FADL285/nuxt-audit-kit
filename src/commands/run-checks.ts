import { parseArgs } from 'node:util'
import type { Check } from '../checks/check.js'
import { loadConfig } from '../config/load.js'
import { openInBrowser, shouldOpen } from '../report/open.js'
import { exitCodeFor } from '../results/result.js'
import { run } from '../runner/run.js'
import { type Command, UsageError } from './command.js'

/** The command of one check, or of several under one name. */
export function runChecksCommand(name: string, summary: string, checks: readonly Check[]): Command {
  return {
    name,
    usage: '<config> [--no-open]',
    summary,
    async run(args) {
      const { configFile, open } = readArguments(args)
      if (checks.length === 0) throw new UsageError('This version has no checks yet')

      const config = loadConfig(configFile)
      const { folder, summary, report } = await run({ command: name, checks, configFile, config })
      for (const check of summary.checks) {
        console.log(`${check.name}: ${check.result}`)
        for (const reason of check.reasons) console.log(`  ${reason}`)
      }
      console.log(`Results: ${folder}`)
      if (report) {
        console.log(`Report: ${report}`)
        if (open && shouldOpen(process.stdout.isTTY, process.env, process.platform)) {
          openInBrowser(report)
        }
      }
      return exitCodeFor(summary.result)
    },
  }
}

function readArguments(args: string[]): { configFile: string; open: boolean } {
  let parsed: { positionals: string[]; values: { 'no-open'?: boolean } }
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: { 'no-open': { type: 'boolean' } },
    })
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
  const [configFile, ...extra] = parsed.positionals
  if (configFile === undefined || extra.length > 0)
    throw new UsageError('Give the path of one config file')
  return { configFile, open: !parsed.values['no-open'] }
}
