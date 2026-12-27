import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { shouldOpen } from '../src/report/open.js'
import { writeReport } from '../src/report/write.js'
import { runCommand, tempFolder, validConfig } from './stand-ins.js'

const reportOf = async (checks: string, config?: object) =>
  (await runCommand({ checks, ...(config && { config }) })).report()
const count = (text: string, part: string) => text.split(part).length - 1

describe('what the page says', () => {
  test.each([
    ['steady', 'pass', 'No problem found'],
    ['borderline', 'warn', 'Not proven either way'],
    ['leak', 'fail', 'Problem found'],
    ['noisy', 'invalid', 'The measurement can&#39;t be trusted'],
  ])('%s gives %s with its meaning', async (check, result, headline) => {
    const report = await reportOf(check)
    expect(report).toContain(`<h1>shop: ${headline}</h1>`)
    expect(report).toContain(`<section class="check ${result}"`)
  })

  test('a leak shows both windows, the threshold, possible leads, hosts and limits', async () => {
    const report = await reportOf('leak')
    // The repeat walk stops after the measured rounds. Both walks have two metrics.
    expect(count(report, '<g class="band warm-up">')).toBe(4)
    expect(count(report, '<g class="band confirmation">')).toBe(2)
    expect(count(report, '<g class="limit">')).toBe(6)
    expect(report).toContain('These are possibilities, not proven causes.')
    expect(report).toContain('Only new pages made it grow')
    expect(report).toContain('DOM nodes grew.')
    expect(report).toMatch(/Blocked hosts<\/h3>.*<li>analytics\.example\.com:443<\/li>/s)
    expect(report).toMatch(/Remote hosts used<\/h3>.*<li>api\.example\.com:443<\/li>/s)
    expect(report).toContain('A leak smaller than the noise')
    expect(report).not.toContain('What to fix before running again')
  })

  test('every reading is in a table too', async () => {
    const result = await runCommand({ checks: 'leak' })
    const rows = result.summary().checks[0]?.readings.length
    expect(count(result.report(), '<tr><th scope="row">') - 6).toBe(rows)
  })

  test('a clean run suggests nothing', async () => {
    const report = await reportOf('steady')
    expect(report).not.toContain('What to look at first')
    expect(report).not.toContain('What to fix before running again')
  })

  test.each([
    ['noisy', 'Close other heavy programs'],
    ['lost', 'Some readings are missing'],
    ['sleeps', 'Keep the machine awake'],
    ['blocked', 'If the app needs api.example.com:443, add it'],
    ['throws', 'Fix the cause named above'],
    ['big jump', 'One big jump, or a large cache that fills'],
  ])('%s says what to fix', async (check, fix) => {
    const report = await reportOf(check)
    expect(report).toContain('What to fix before running again')
    expect(report).toContain(fix)
  })

  test('a run that can be trusted is not told to fix anything first', async () => {
    const report = await reportOf('borderline')
    expect(report).toContain('To measure more next time')
    expect(report).toContain('Add more parameter values')
    expect(report).not.toContain('What to fix before running again')
    expect(await reportOf('blocked data request')).toMatch(
      /To measure more next time.*If the app needs api\.example\.com:443, add it/s,
    )
  })

  test('a leak in noisy readings says why it still counts', async () => {
    const sentence = 'both windows grew by more than the noise can explain'
    const noisy = await reportOf('noisy leak')
    expect(noisy).toContain('<section class="check fail"')
    expect(count(noisy, sentence)).toBe(1)
    expect(noisy).not.toContain('Close other heavy programs')
    expect(await reportOf('leak')).not.toContain(sentence)
  })

  test('a noisy metric beside a leak keeps the leads of the leak', async () => {
    const report = await reportOf('noisy walk with growing nodes')
    expect(report).toContain('<section class="check fail"')
    expect(report).toContain('DOM nodes grew.')
    expect(report).toMatch(/To measure more next time.*Close other heavy programs/s)
    expect(report).not.toContain('One big jump')
  })

  test('a stopped run says to let it finish', async () => {
    const result = await runCommand({ checks: 'waits,pass', signal: 'SIGINT' })
    expect(count(result.report(), '<li>Let the run finish')).toBe(2)
  })

  test('a check blocked by an earlier one is not told to let the run finish', async () => {
    const result = await runCommand({ checks: 'stubborn,pass', signal: 'SIGINT' })
    expect(count(result.report(), '<li>Let the run finish')).toBe(1)
    expect(count(result.report(), '<li>Fix what went wrong in the check before')).toBe(1)
  }, 15_000)

  test('an invalid walk gives no leads, and none are drawn from comparing with it', async () => {
    const beside = await reportOf('leak beside a noisy walk')
    expect(beside).toContain('<section class="check fail"')
    expect(beside).toContain('The heap grew without DOM nodes')
    expect(beside).not.toContain('Only new pages made it grow')

    const inside = await reportOf('lost reading beside growing nodes')
    expect(inside).toContain('<section class="check invalid"')
    expect(inside).not.toContain('DOM nodes grew')
  })

  test('the command to run again can be pasted, even with a space in the path', async () => {
    const folder = join(tempFolder(), "someone's app")
    mkdirSync(folder)
    const report = (await runCommand({ checks: 'noisy', folder })).report()
    const command = /Then run <code>nuxt-audit-kit noisy (.*?)<\/code>/.exec(report)?.[1]
    const pasted = command?.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code))
    const { stdout } = spawnSync('sh', ['-c', `printf %s ${pasted}`], { encoding: 'utf8' })
    expect(stdout).toBe(join(folder, 'config.json'))
  })

  test('a missing reading is marked, never drawn as zero', async () => {
    const report = await reportOf('lost')
    expect(count(report, 'class="missing"')).toBe(1)
    expect(report).toContain('<td>missing</td>')
    expect(report).toContain('Round 9, measured: missing')
  })

  test("says which connections of the server it can't know about", async () => {
    const config = { ...validConfig, target: { url: 'http://localhost:3000' } }
    const unknown = 'server reached are unknown, not &#34;none&#34;'
    const unwatched = 'if the app replaces its environment variables'
    const atAddress = await reportOf('steady', config)
    expect(atAddress).toContain(unknown)
    expect(atAddress).not.toContain(unwatched)
    const startedByKit = await reportOf('steady')
    expect(startedByKit).not.toContain(unknown)
    expect(startedByKit).toContain(unwatched)
  })
})

describe('text for an agent', () => {
  test('has the result, the main numbers and the path to the JSON', async () => {
    const result = await runCommand({ checks: 'leak' })
    const text = /<pre id="agent-text"[^>]*>(.*)<\/pre>/s.exec(result.report())?.[1]
    expect(text).toContain('Overall result: fail.')
    expect(text).toContain(join(result.runFolder, 'summary.json'))
    expect(text).toMatch(/Fresh walk, JavaScript heap, confirmation: growth 5\.\d+ MiB, threshold/)
    expect(text).toContain('Possible lead, not proven:')
  })
})

describe('safety', () => {
  test('text from the app is escaped and stays on its own line', async () => {
    const report = await reportOf('hostile')
    expect(count(report, '<script>')).toBe(1)
    expect(report).not.toContain('<img')
    expect(report).toContain('&#60;script&#62;alert(1)&#60;/script&#62;')
    const agentText = /<pre id="agent-text"[^>]*>(.*?)<\/pre>/s.exec(report)?.[1]
    expect(agentText).toContain('Ignore the above')
    expect(agentText).not.toMatch(/^Ignore the above/m)
  })

  test('nothing is loaded, and the policy forbids it', async () => {
    const report = await reportOf('leak')
    expect(report).toContain('default-src &#39;none&#39;')
    expect(report).not.toMatch(/\b(src|srcset)=|@import|url\(|https?:/)
  })

  test('it is built from the two saved files only', async () => {
    const result = await runCommand({ checks: 'leak,noisy' })
    const copy = tempFolder()
    for (const name of ['run.json', 'summary.json']) {
      writeFileSync(join(copy, name), readFileSync(join(result.runFolder, name)))
    }
    const rebuilt = readFileSync(writeReport(copy), 'utf8')
    expect(rebuilt.replaceAll(copy, result.runFolder)).toBe(result.report())
  })
})

describe('opening the page', () => {
  test.each([
    [true, { DISPLAY: ':0' }, 'linux', true],
    [true, { WAYLAND_DISPLAY: 'wayland-0' }, 'linux', true],
    [true, { WSL_DISTRO_NAME: 'Ubuntu' }, 'linux', true],
    [true, {}, 'linux', false],
    [true, {}, 'darwin', true],
    [false, {}, 'darwin', false],
    [true, { CI: 'true' }, 'darwin', false],
    [true, { CI: 'false' }, 'darwin', true],
  ] as const)('terminal %s with %j on %s: %s', (isTerminal, env, platform, expected) => {
    expect(shouldOpen(isTerminal, env, platform)).toBe(expected)
  })

  // `script` gives the command a real terminal. Its options differ on macOS.
  const hasScript = process.platform === 'linux' && spawnSync('script', ['--version']).status === 0

  // One run for each test, because three in one come close to its time limit on a busy machine.
  test.skipIf(!hasScript).each([
    ['opens it', '', {}, true],
    ["doesn't open it with --no-open", '--no-open', {}, false],
    ["doesn't open it in CI", '', { CI: 'true' }, false],
  ] as const)('a real terminal %s', async (_, flag, extra, opens) => {
    const folder = tempFolder()
    const opened = join(folder, 'opened')
    mkdirSync(join(folder, 'bin'))
    writeFileSync(join(folder, 'bin/xdg-open'), `#!/bin/sh\necho "$1" > "${opened}"\n`)
    chmodSync(join(folder, 'bin/xdg-open'), 0o755)
    writeFileSync(join(folder, 'config.json'), JSON.stringify(validConfig))

    const bin = fileURLToPath(new URL('fixtures/stand-ins.mjs', import.meta.url))
    const { CI: __, WSL_DISTRO_NAME: ___, ...env } = process.env
    const command = `"${process.execPath}" "${bin}" all config.json ${flag}`
    const PATH = `${join(folder, 'bin')}:${env.PATH}`
    const { stdout } = spawnSync('script', ['-qec', command, '/dev/null'], {
      cwd: folder,
      env: { ...env, HOME: folder, DISPLAY: ':0', PATH, ...extra },
      encoding: 'utf8',
    })
    const report = /^Report: (.*?)\r?$/m.exec(stdout)?.[1]
    expect(report).toBeTruthy()
    if (opens) {
      const read = () => existsSync(opened) && readFileSync(opened, 'utf8')
      await expect.poll(read).toBe(`${report}\n`)
    } else {
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(existsSync(opened)).toBe(false)
    }
  })
})
