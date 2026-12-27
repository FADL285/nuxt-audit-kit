import { parseArgs } from 'node:util'
import { UsageError } from './command.js'

/** Reads paths and the named flags, and refuses any other option. */
export function readPaths(args: string[], flagNames: readonly string[] = []) {
  try {
    const options = Object.fromEntries(
      flagNames.map((name) => [name, { type: 'boolean' as const }]),
    )
    const { positionals, values } = parseArgs({ args, allowPositionals: true, options })
    return { paths: positionals, flags: new Set(Object.keys(values)) }
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
}

export function oneConfigPath([path, ...extra]: string[]): string {
  if (path === undefined || extra.length > 0)
    throw new UsageError('Give the path of one config file')
  return path
}
