import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { chromium as playwright } from 'playwright-core'
import type { Missing, Tool } from './tool.js'

const REQUIREMENTS = 'https://playwright.dev/docs/intro#system-requirements'

/** The browser that Playwright drives. Each Playwright version needs its own build of it. */
export const chromium: Tool = {
  name: 'Chromium for Playwright',
  async find() {
    try {
      const browser = await playwright.launch({
        // Otherwise Playwright ends the whole process on Ctrl+C, before the run is saved.
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      })
      const version = browser.version()
      await browser.close()
      return { found: true, version }
    } catch (error) {
      return explainFailure((error as Error).message, linuxFamily())
    }
  },
}

/** Turns Playwright's message into what is wrong and how to fix it. */
export function explainFailure(message: string, family: string): Missing {
  if (message.includes("Executable doesn't exist")) {
    return {
      found: false,
      problem: "it isn't installed",
      fix: `Install it with: npx ${playwrightPackage().spec} install chromium`,
      install,
    }
  }
  if (/missing dependencies|shared libraries/.test(message)) {
    return {
      found: false,
      problem: 'system libraries it needs are missing',
      // Playwright's own installer only knows apt. It asks for root itself.
      fix: /\b(debian|ubuntu)\b/.test(family)
        ? `Install them with: npx ${playwrightPackage().spec} install-deps chromium`
        : `Install the libraries it needs with your package manager: ${REQUIREMENTS}`,
    }
  }
  const [firstLine = ''] = message.split('\n')
  return { found: false, problem: `it can't start: ${firstLine}`, fix: `See ${REQUIREMENTS}` }
}

function install(): void {
  const { folder } = playwrightPackage()
  spawnSync(process.execPath, [join(folder, 'cli.js'), 'install', 'chromium'], { stdio: 'inherit' })
}

/** The exact version, because another one would install a browser that this one can't find. */
function playwrightPackage() {
  const file = createRequire(import.meta.url).resolve('playwright-core/package.json')
  const { version } = JSON.parse(readFileSync(file, 'utf8'))
  return { folder: dirname(file), spec: `playwright-core@${version}` }
}

/** Such as `ubuntu debian`. Empty where there is no such file, as on macOS. */
function linuxFamily(): string {
  try {
    const release = readFileSync('/etc/os-release', 'utf8')
    return [...release.matchAll(/^ID(?:_LIKE)?="?([^"\n]*)/gm)].map((match) => match[1]).join(' ')
  } catch {
    return ''
  }
}
