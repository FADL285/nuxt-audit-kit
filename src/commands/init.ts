import { lstatSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { starterConfig } from '../config/starter.js'
import { readPaths } from './arguments.js'
import { type Command, UsageError } from './command.js'
import { confirm } from './confirm.js'

const DEFAULT_FILE = 'nuxt-audit-kit.json'

export const initCommand: Command = {
  name: 'init',
  usage: '[file]',
  summary: `Write a starter config, by default ${DEFAULT_FILE}`,
  async run(args) {
    const [path = DEFAULT_FILE, ...extra] = readPaths(args).paths
    if (extra.length > 0) throw new UsageError('Give the path of one file')

    const file = resolve(path)
    try {
      const text = `${JSON.stringify(starterConfig(dirname(file)), null, 2)}\n`
      if (!createFile(file, text)) {
        // Writing through a link would replace a file that the question didn't name.
        if (!lstatSync(file).isFile()) {
          throw new UsageError(`${path} is a link or a folder, and was left as it is`)
        }
        if (!(await confirmReplacing(path))) {
          console.log('Nothing was changed.')
          return 0
        }
        writeFileSync(file, text)
      }
    } catch (error) {
      if (error instanceof UsageError) throw error
      throw new UsageError(`Can't write ${path}: ${(error as Error).message}`)
    }

    console.log(`Wrote ${path}. Next:
  1. Fill in the app's pages. An agent can do it by following
     ${resolve(import.meta.dirname, '../../docs/config-guide.md')}
  2. Run: nuxt-audit-kit validate ${quote(path)}`)
    return 0
  },
}

/** Writes a path so that it can be copied into a shell. */
function quote(path: string): string {
  return /^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`
}

/** Returns false when something is already there, which is then left as it is. */
function createFile(file: string, text: string): boolean {
  try {
    writeFileSync(file, text, { flag: 'wx' })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

async function confirmReplacing(path: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new UsageError(
      `${path} already exists and was left as it is. Give another path, or run this in a terminal to replace it`,
    )
  }
  return confirm(`${path} already exists. Replace it? [y/N] `)
}
