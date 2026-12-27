import type { Check } from './checks/check.js'
import { type Command, UsageError } from './commands/command.js'
import { createCommands } from './commands/index.js'
import { ConfigError } from './config/load.js'
import { exitCodeFor, USAGE_EXIT_CODE } from './results/result.js'
import type { Tool } from './tools/tool.js'
import { kitVersion } from './version.js'

/** The whole command line, for a given set of checks and tools. Returns the exit code. */
export async function main(
  args: string[],
  checks: readonly Check[],
  tools: readonly Tool[],
): Promise<number> {
  const commands = createCommands(checks, tools)
  const [name, ...rest] = args

  if (name === undefined || args.includes('--help') || args.includes('-h')) {
    process.stdout.write(help(commands))
    return 0
  }
  if (name === '--version' || name === '-v') {
    console.log(kitVersion())
    return 0
  }

  try {
    const command = commands.find((candidate) => candidate.name === name)
    if (!command) {
      throw new UsageError(`Unknown ${name.startsWith('-') ? 'option' : 'command'} '${name}'`)
    }
    return await command.run(rest)
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`${error.message}\nRun 'nuxt-audit-kit --help' for usage.`)
      return USAGE_EXIT_CODE
    }
    if (error instanceof ConfigError) {
      console.error(error.message)
      return USAGE_EXIT_CODE
    }
    // A fault in the kit says nothing about the app, and Node's own exit code would mean `fail`.
    console.error(error)
    return exitCodeFor('invalid')
  }
}

function help(commands: readonly Command[]): string {
  const rows = commands.map(({ name, usage, summary }) => [`${name} ${usage}`.trim(), summary])
  const width = Math.max(...rows.map(([left = '']) => left.length))
  return `Audits a locally running production build of a Nuxt app.

Usage
  nuxt-audit-kit <command>

Commands
${rows.map(([left = '', right]) => `  ${left.padEnd(width)}  ${right}`).join('\n')}

Options
  -h, --help     Show this help
  -v, --version  Show the version
  --no-open      Don't open the report page after a run

Exit codes
  0  pass or warn
  1  fail
  2  invalid: the measurement can't be trusted, or doctor found a problem
  3  a mistake in the config or the command
`
}
