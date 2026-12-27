import { parseArgs } from 'node:util'
import { UsageError } from './command.js'

/** Reads paths, the named flags and the named options with a value, and refuses any other option. */
export function readPaths(
  args: string[],
  flagNames: readonly string[] = [],
  valueNames: readonly string[] = [],
) {
  try {
    const options = Object.fromEntries([
      ...flagNames.map((name) => [name, { type: 'boolean' as const }] as const),
      ...valueNames.map((name) => [name, { type: 'string' as const }] as const),
    ])
    const { positionals, values } = parseArgs({ args, allowPositionals: true, options })
    const texts = Object.entries(values).filter(([name]) => valueNames.includes(name))
    return {
      paths: positionals,
      flags: new Set(Object.keys(values)),
      values: Object.fromEntries(texts) as Record<string, string | undefined>,
    }
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
}

export function oneConfigPath([path, ...extra]: string[]): string {
  if (path === undefined || extra.length > 0)
    throw new UsageError('Give the path of one config file')
  return path
}
