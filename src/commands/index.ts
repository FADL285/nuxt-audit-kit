import type { Check } from '../checks/check.js'
import type { Command } from './command.js'
import { runChecksCommand } from './run-checks.js'

export function createCommands(checks: readonly Check[]): Command[] {
  return [
    ...checks.map((check) => runChecksCommand(check.name, check.summary, [check])),
    runChecksCommand('all', 'Run every check, one after another', checks),
  ]
}
