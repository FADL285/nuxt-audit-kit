import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import pkg from '../package.json' with { type: 'json' }

const bin = fileURLToPath(new URL(`../${pkg.bin['nuxt-audit-kit']}`, import.meta.url))

function run(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [bin, ...args], {
    encoding: 'utf8',
  })
  return { status, stdout, stderr }
}

test.each([[['--help']], [['-h']], [[]]])('%j prints the help', (args) => {
  const result = run(...args)
  expect(result.status).toBe(0)
  expect(result.stdout).toContain('Usage\n  nuxt-audit-kit')
})

test.each(['--version', '-v'])('%s prints the package version', (flag) => {
  expect(run(flag)).toEqual({ status: 0, stdout: `${pkg.version}\n`, stderr: '' })
})

test.each(['nope', '--nope'])('%s is refused with exit code 3', (arg) => {
  const result = run(arg)
  expect(result.status).toBe(3)
  expect(result.stdout).toBe('')
  expect(result.stderr).toContain(arg)
})
