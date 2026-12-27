import { execFile, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { networkInterfaces, totalmem } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, onTestFinished, test } from 'vitest'
import { availableMemory, memoryFinding, nodeFinding, parseVmStat } from '../src/machine/machine.js'
import { busyPorts } from '../src/machine/ports.js'
import { explainFailure } from '../src/tools/chromium.js'
import { runCommand, tempFolder } from './stand-ins.js'

const standIns = fileURLToPath(new URL('fixtures/stand-ins.mjs', import.meta.url))
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))

describe('doctor', () => {
  test('reports the machine and every tool, and exits with 0 when ready', async () => {
    const folder = tempFolder()
    writeFileSync(join(folder, 'tool.txt'), '')
    const { status, stdout } = await runCommand({ args: ['doctor'], folder })
    expect(stdout).toContain(`Node ${process.versions.node}`)
    expect(stdout).toMatch(/\d GB of memory is free/)
    expect(stdout).toContain('port 3000')
    expect(stdout).toMatch(/processes left from an earlier run|Processes from another run/)
    expect(stdout).toContain('Stand-in tool 1.0')
    expect(stdout).toContain('Ready to measure.')
    expect(status).toBe(0)
  })

  test('without a terminal, a missing tool gives the command and installs nothing', async () => {
    const { folder, status, stdout } = await runCommand({ args: ['doctor'] })
    expect(stdout).toContain("Stand-in tool: it isn't installed")
    expect(stdout).toContain('Run: get-tool')
    expect(stdout).not.toContain('[y/N]')
    expect(existsSync(join(folder, 'tool.txt'))).toBe(false)
    expect(status).toBe(2)
  })

  // Side by side, because each one waits for a terminal.
  test.concurrent.for([
    ['y', true],
    ['yes', true],
    ['n', false],
    ['', false],
  ] as const)(
    'in a terminal, the answer %j installs: %s',
    async ([answer, installs], { onTestFinished }) => {
      const folder = tempFolder(onTestFinished)
      const output = await doctorInTerminal(answer, folder)
      expect(output).toContain('Install it now? [y/N]')
      expect(existsSync(join(folder, 'tool.txt'))).toBe(installs)
      expect(output).toContain(installs ? 'Ready to measure.' : 'Run: get-tool')
    },
  )

  test('takes no arguments', async () => {
    expect((await runCommand({ args: ['doctor', 'config.json'] })).status).toBe(3)
  })

  test('the real command looks for Chromium, and names the exact version to install', () => {
    const { status, stdout } = spawnSync(process.execPath, [cli, 'doctor'], {
      encoding: 'utf8',
      env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: tempFolder() },
    })
    expect(stdout).toContain("Chromium for Playwright: it isn't installed")
    expect(stdout).toMatch(/npx playwright-core@\d+\.\d+\.\d+ install chromium/)
    expect(status).toBe(2)
  })
})

describe('before a check', () => {
  test('only the tools it declared are required', async () => {
    const result = await runCommand({ checks: 'warn,pass', env: { NEEDS_TOOL: 'warn' } })
    expect(result.summary().checks).toMatchObject([
      {
        name: 'warn',
        result: 'invalid',
        reasons: ["Stand-in tool: it isn't installed. Run: get-tool"],
      },
      { name: 'pass', result: 'pass' },
    ])
    expect(result.status).toBe(2)
    expect(existsSync(join(result.folder, 'tool.txt'))).toBe(false)
  })

  test('a check runs when its tool is there', async () => {
    const folder = tempFolder()
    writeFileSync(join(folder, 'tool.txt'), '')
    const result = await runCommand({ folder, env: { NEEDS_TOOL: 'pass' } })
    expect(result.summary().result).toBe('pass')
  })
})

test('a process left by a killed run is listed and never stopped', async () => {
  const killed = await runCommand({ checks: 'orphans', signal: 'SIGKILL' })
  const pid = Number(/child (\d+)/.exec(killed.stdout)?.[1])
  onTestFinished(() => void process.kill(pid, 'SIGKILL'))

  const secret = 'made-up-value'
  const doctor = await runCommand({ args: ['doctor'], env: { API_TOKEN: secret } })
  expect(doctor.stdout).toMatch(new RegExp(`Processes from another run.*\\(${pid}\\)`))
  expect(doctor.stdout).toMatch(new RegExp(`kill .*\\b${pid}\\b`))
  expect(doctor.stdout).not.toContain(secret)

  const next = await runCommand({})
  expect(next.stderr).toMatch(new RegExp(`Warning: Processes from another run.*\\(${pid}\\)`))
  expect(next.status).toBe(0)
  expect(() => process.kill(pid, 0)).not.toThrow()
})

const mark = 'NUXT_AUDIT_KIT_RUN=0b7e6c1a-52d4-4f0e-9a53-3c8f1f6f2d10'

test.each([
  ['its command', `setTimeout(() => {}, 60_000) // ${mark} `, {}],
  ['another variable', 'setTimeout(() => {}, 60_000)', { NOTE: 'try NUXT_AUDIT_KIT_RUN=1 here' }],
])('a process that mentions the marker in %s is not a leftover', async (_, code, env) => {
  const child = spawn(process.execPath, ['-e', code], {
    stdio: 'ignore',
    env: { ...process.env, ...env },
  })
  onTestFinished(() => void child.kill('SIGKILL'))
  await once(child, 'spawn')
  expect((await runCommand({ args: ['doctor'] })).stdout).not.toContain(`(${child.pid})`)
})

test.each([
  ['the first look', '*'],
  ['the commands', '*ww*-p*'],
  ['the names', '*ucomm*'],
])('a ps that fails at %s is reported, not taken for no leftovers', async (_, failing) => {
  const folder = tempFolder()
  const script = `#!/bin/sh\ncase "$*" in ${failing}) echo broken >&2; exit 1;; esac\necho "1 app ${mark}"\n`
  writeFileSync(join(folder, 'ps'), script, { mode: 0o755 })
  const { stdout } = await runCommand({
    args: ['doctor'],
    folder,
    env: { PATH: `${folder}:${process.env.PATH}` },
  })
  expect(stdout).toContain("Leftover processes couldn't be listed")
  expect(stdout).not.toContain('kill ')
})

const addresses = Object.values(networkInterfaces()).flatMap((list = []) =>
  list.map(({ address }) => address),
)

test.for(['127.0.0.1', '::1'])('a port in use on %s is found', async (host, { skip }) => {
  skip(!addresses.includes(host), `this machine has no ${host}`)
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, host, resolve))
  const { port } = server.address() as { port: number }
  try {
    expect(await busyPorts([port])).toEqual([port])
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
  // Not the port from above: another test may have taken it by now. Nothing listens on port 1.
  expect(await busyPorts([1])).toEqual([])
})

test('low or unknown memory is a warning', () => {
  expect(memoryFinding(8 * 1024 ** 3).level).toBe('ok')
  expect(memoryFinding(1024 ** 3)).toMatchObject({
    level: 'warn',
    text: 'Only 1.0 GB of memory is free',
  })
  expect(memoryFinding(undefined).level).toBe('warn')
})

test('available memory is read on this system', () => {
  expect(availableMemory()).toBeGreaterThan(0)
  expect(availableMemory()).toBeLessThanOrEqual(totalmem())
})

test('on macOS, memory in use by apps does not count as available', () => {
  const text = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               10000.
Pages active:                            300000.
Pages inactive:                          290000.
Pages speculative:                         1000.
Pages purgeable:                           2000.
File-backed pages:                       100000.
Anonymous pages:                         491000.
`
  expect(parseVmStat(text)).toBe(112_000 * 16384)
  expect(parseVmStat('')).toBeUndefined()
})

test('the supported Node versions are the ones in package.json', () => {
  const { engines } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  expect(engines.node).toBe('^22.13.0 || >=24')
  const level = (version: string) => nodeFinding(version).level
  expect(['22.13.0', '24.0.0', '26.1.0'].map(level)).toEqual(['ok', 'ok', 'ok'])
  expect(['20.19.0', '22.12.0', '23.5.0'].map(level)).toEqual(['problem', 'problem', 'problem'])
})

describe('a browser that is installed but cannot start', () => {
  const message = 'browserType.launch: \nHost system is missing dependencies to run browsers.'

  test('gives the command on systems that have one, and a link elsewhere', () => {
    expect(explainFailure(message, 'ubuntu debian').fix).toMatch(
      /with: npx playwright-core@[\d.]+ install-deps chromium/,
    )
    expect(explainFailure(message, 'fedora').fix).toContain('https://playwright.dev/')
  })

  test('is never offered an install that would not help', () => {
    expect(explainFailure(message, 'ubuntu debian').install).toBeUndefined()
    expect(explainFailure('Timeout 30000ms exceeded', '').problem).toContain('Timeout 30000ms')
  })
})

/** Runs doctor in a real terminal, made by the system's `script` command. */
async function doctorInTerminal(answer: string, folder: string) {
  const command = `'${process.execPath}' '${standIns}' doctor`
  const terminal =
    process.platform === 'darwin'
      ? `script -q /dev/null ${command}`
      : `script -qec "${command}" /dev/null`
  // The terminal has to stay open until the answer is read. Its exit code differs per system.
  const { stdout } = await promisify(execFile)(
    'sh',
    ['-c', `(sleep 1; echo '${answer}'; sleep 1) | ${terminal} || true`],
    { cwd: folder },
  )
  return stdout
}
