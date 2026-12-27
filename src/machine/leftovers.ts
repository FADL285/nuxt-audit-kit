import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'

/** Every process a run starts inherits it, so it can be recognised after the run is gone. */
const MARKER = 'NUXT_AUDIT_KIT_RUN'
/** `ps` prints all variables as one text. No other text has a value like this by accident. */
const MARKED = new RegExp(`(^|\\s)${MARKER}=[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}(\\s|$)`)

export interface Leftover {
  pid: number
  name: string
}

/** Call it before starting anything. A process that gets its own environment needs it passed on. */
export function markProcessesOfThisRun(): void {
  process.env[MARKER] = randomUUID()
}

/**
 * Processes that another run started. Call it before this run is marked. Returns `undefined` when
 * they can't be listed.
 */
export function findLeftovers(): Leftover[] | undefined {
  // `e` adds each process's environment, for the user's own processes only. It can hold secrets,
  // so nothing but the pid and the name leaves this function.
  const all = ps(['axeww', '-o', 'pid=,command='])
  if (!all?.length) return undefined
  const marked = all.filter(({ text }) => MARKED.test(text)).map(({ pid }) => String(pid))
  if (marked.length === 0) return []

  // A shell whose command line only mentions the marker looks the same above. Here it still does.
  const only = ['-p', marked.join(',')]
  const mentions = ps(['ww', '-o', 'pid=,command=', ...only])
  const names = ps(['-o', 'pid=,ucomm=', ...only])
  if (!mentions || !names) return undefined
  const wrong = new Set(mentions.filter(({ text }) => MARKED.test(text)).map(({ pid }) => pid))
  return names.filter(({ pid }) => !wrong.has(pid)).map(({ pid, text }) => ({ pid, name: text }))
}

/**
 * Each process as its pid and the text of the other column. Returns `undefined` when `ps` fails, and
 * an empty list when the processes it was asked about have ended.
 */
function ps(args: string[]): { pid: number; text: string }[] | undefined {
  const { error, stdout, stderr } = spawnSync('ps', args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 ** 2,
  })
  if (error || stderr) return undefined
  return stdout.split('\n').flatMap((line) => {
    const [, pid, text] = /^\s*(\d+)\s+(.*?)\s*$/.exec(line) ?? []
    return pid && text ? [{ pid: Number(pid), text }] : []
  })
}
