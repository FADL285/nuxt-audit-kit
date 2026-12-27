import type { Check } from '../checks/check.js'
import type { Tool } from '../tools/tool.js'
import type { Command } from './command.js'
import { doctorCommand } from './doctor.js'
import { initCommand } from './init.js'
import { runChecksCommand } from './run-checks.js'
import { tryCommand } from './try.js'
import { validateCommand } from './validate.js'

export function createCommands(checks: readonly Check[], tools: readonly Tool[]): Command[] {
  return [
    initCommand,
    validateCommand,
    tryCommand,
    ...checks.map((check) => runChecksCommand(check.name, check.summary, [check])),
    runChecksCommand('all', 'Run every check, one after another', checks),
    doctorCommand(tools),
  ]
}
