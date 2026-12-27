import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import type { z } from 'zod'
import { configSchema } from './schema.js'

type ParsedConfig = z.output<typeof configSchema>

export type Target = { readonly output: string } | { readonly url: string }

/** A valid config with absolute paths, and each allowed host written as `host:port`. */
export type Config = Omit<ParsedConfig, '$schema' | 'target' | 'results'> & {
  target: Target
  results: string
}

/** A mistake the developer has to fix in the config file. */
export class ConfigError extends Error {}

export function loadConfig(path: string): Config {
  const file = resolve(path)
  const parsed = configSchema.safeParse(readJson(file), { reportInput: true })
  if (!parsed.success) {
    const mistakes = parsed.error.issues.flatMap(describeIssue)
    throw new ConfigError([`${file} has mistakes:`, ...mistakes.map((m) => `  ${m}`)].join('\n'))
  }

  const { $schema: _, target, results = '~/nuxt-audit-kit-results', ...rest } = parsed.data
  const fromConfig = (value: string) => resolve(dirname(file), value.replace(/^~(?=\/|$)/, homedir))
  return {
    ...rest,
    target:
      target.url === undefined
        ? { output: fromConfig(target.output ?? '') }
        : { url: new URL(target.url).origin },
    results: fromConfig(results),
  }
}

function readJson(file: string): unknown {
  let text: string
  try {
    // Some editors start a file with a byte order mark, which JSON.parse refuses.
    text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  } catch (error) {
    throw new ConfigError(`Can't read the config ${file}: ${(error as Error).message}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    // Node's own message can quote the file, so only the place is taken from it.
    const [, place] = / \((line \d+ column \d+)\)$/.exec((error as Error).message) ?? []
    throw new ConfigError(`${file} isn't valid JSON${place ? `: see ${place}` : ''}.`)
  }
}

/** Never prints the value itself: someone may have pasted a secret into the wrong field. */
function describeIssue(issue: z.core.$ZodIssue): string[] {
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map((key) => `${fieldName([...issue.path, key])}: unknown field`)
  }
  const missing = issue.code === 'invalid_type' && issue.input === undefined
  return [`${fieldName(issue.path)}: ${missing ? 'is required' : issue.message}`]
}

function fieldName(path: readonly PropertyKey[]): string {
  const name = path
    .map((key) => (typeof key === 'number' ? `[${key}]` : `.${String(key)}`))
    .join('')
  return name.replace(/^\./, '') || 'config'
}
