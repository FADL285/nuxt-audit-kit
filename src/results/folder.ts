import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Makes a new folder for one run. Earlier runs are never touched. */
export function createRunFolder(results: string, app: string, startedAt: Date): string {
  const parent = join(results, app)
  mkdirSync(parent, { recursive: true })
  // Windows doesn't allow ':' in names, and WSL users open these folders from there.
  const name = startedAt.toISOString().replace(/\.\d+/, '').replaceAll(':', '-')
  for (let attempt = 1; ; attempt++) {
    const folder = join(parent, attempt === 1 ? name : `${name}-${attempt}`)
    try {
      mkdirSync(folder)
      return folder
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

export function writeJson(folder: string, name: string, data: unknown): void {
  writeFileSync(join(folder, name), `${JSON.stringify(data, null, 2)}\n`)
}

/** True when the folder is inside a git repository that doesn't ignore every file of a run. */
export function wouldBeTracked(folder: string): boolean {
  // Inside a git hook these variables point at the hook's repository, not at this folder's.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  // 0: ignored. 1: not ignored. Anything else: no repository, or no git.
  return ['run.json', 'summary.json', 'report.html'].some(
    (name) =>
      spawnSync('git', ['check-ignore', '--quiet', name], { cwd: folder, env }).status === 1,
  )
}
