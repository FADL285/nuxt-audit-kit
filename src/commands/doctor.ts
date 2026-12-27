import { createInterface } from 'node:readline'
import { type Finding, inspectMachine } from '../machine/machine.js'
import { exitCodeFor } from '../results/result.js'
import type { Tool } from '../tools/tool.js'
import { type Command, UsageError } from './command.js'

const LABELS: Record<Finding['level'], string> = { ok: 'ok', warn: 'warning', problem: 'problem' }

export function doctorCommand(tools: readonly Tool[]): Command {
  return {
    name: 'doctor',
    usage: '',
    summary: 'Look for missing tools and problems on this machine',
    async run(args) {
      if (args.length > 0) throw new UsageError('doctor takes no arguments')

      const findings = await inspectMachine()
      findings.forEach(print)
      for (const tool of tools) {
        const finding = await inspectTool(tool)
        print(finding)
        findings.push(finding)
      }

      const ready = findings.every(({ level }) => level !== 'problem')
      console.log(ready ? '\nReady to measure.' : '\nNot ready. Fix the problems above first.')
      return ready ? 0 : exitCodeFor('invalid')
    },
  }
}

/** Offers to install a missing tool when the kit can and someone is there to answer. */
async function inspectTool(tool: Tool): Promise<Finding> {
  let state = await tool.find()
  if (!state.found && state.install && process.stdin.isTTY && process.stdout.isTTY) {
    if (await confirm(`${tool.name}: ${state.problem}. Install it now? [y/N] `)) {
      state.install()
      state = await tool.find()
    }
  }
  if (state.found) return { level: 'ok', text: `${tool.name} ${state.version}` }
  return { level: 'problem', text: `${tool.name}: ${state.problem}`, fix: state.fix }
}

function print({ level, text, fix }: Finding): void {
  console.log(`${LABELS[level].padEnd(8)} ${text}`)
  if (fix) console.log(`${' '.repeat(8)} ${fix}`)
}

/** Anything but a yes, including Ctrl+C and Ctrl+D, is a no. */
function confirm(question: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  return new Promise((resolve) => {
    terminal.on('close', () => resolve(false))
    terminal.question(question, (answer) => {
      resolve(/^y(es)?$/i.test(answer.trim()))
      terminal.close()
    })
  })
}
