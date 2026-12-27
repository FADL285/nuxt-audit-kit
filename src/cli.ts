#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const USAGE_ERROR = 3

const HELP = `Audits a locally running production build of a Nuxt app.

Usage
  nuxt-audit-kit [options]

Options
  -h, --help     Show this help
  -v, --version  Show the version
`

function readVersion(): string {
  const file = new URL('../package.json', import.meta.url)
  return JSON.parse(readFileSync(file, 'utf8')).version
}

function main(args: string[]): number {
  let parsed: ReturnType<typeof parse>
  try {
    parsed = parse(args)
  } catch (error) {
    return usageError((error as Error).message)
  }

  const [command] = parsed.positionals
  if (parsed.values.version) {
    process.stdout.write(`${readVersion()}\n`)
    return 0
  }
  if (command !== undefined && !parsed.values.help) {
    return usageError(`Unknown command '${command}'`)
  }
  process.stdout.write(HELP)
  return 0
}

function parse(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  })
}

function usageError(message: string): number {
  process.stderr.write(`${message}\nRun 'nuxt-audit-kit --help' for usage.\n`)
  return USAGE_ERROR
}

process.exitCode = main(process.argv.slice(2))
