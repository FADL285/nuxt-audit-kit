import { spawn, spawnSync } from 'node:child_process'

/** Only when a person is likely to be looking: a terminal, not CI, and a screen to open it on. */
export function shouldOpen(
  isTerminal: boolean,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): boolean {
  if (!isTerminal || (env.CI && env.CI !== 'false')) return false
  return platform !== 'linux' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY || env.WSL_DISTRO_NAME)
}

/** Never fails: the path was already printed, so the page can be opened by hand. */
export function openInBrowser(file: string): void {
  const [command, target] = opener(file)
  spawn(command, [target], { detached: true, stdio: 'ignore' })
    .on('error', () => {})
    .unref()
}

function opener(file: string): [command: string, target: string] {
  if (process.platform === 'darwin') return ['open', file]
  if (process.env.WSL_DISTRO_NAME) {
    // The browser is on the Windows side, which needs its own form of the path.
    const { stdout } = spawnSync('wslpath', ['-w', file], { encoding: 'utf8' })
    if (stdout) return ['explorer.exe', stdout.trim()]
  }
  return ['xdg-open', file]
}
