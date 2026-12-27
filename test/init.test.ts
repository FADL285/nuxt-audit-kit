import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { loadConfig } from '../src/config/load.js'
import { tempFolder, validConfig } from './stand-ins.js'

const bin = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const schemaFile = fileURLToPath(new URL('../config.schema.json', import.meta.url))

function run(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8' })
}

function appFolder(name = 'shop') {
  const folder = join(tempFolder(), name)
  mkdirSync(folder)
  return folder
}

test('init writes a valid config, linked to the schema', () => {
  const folder = appFolder('my shop')
  const { status, stdout } = run(folder, 'init')
  expect(status).toBe(0)
  expect(stdout).toContain('Wrote nuxt-audit-kit.json')

  const file = join(folder, 'nuxt-audit-kit.json')
  expect(loadConfig(file)).toMatchObject({
    name: 'my-shop',
    target: { output: join(folder, '.output') },
  })
  const { $schema } = JSON.parse(readFileSync(file, 'utf8'))
  expect($schema).toMatch(/^\.\.\//)
  expect(run(folder, 'validate', 'nuxt-audit-kit.json').status).toBe(0)
})

test.each(['audit.json', 'audit draft.json', "the shop's $HOME.json"])(
  'the next command can be copied when the file is %s',
  (name) => {
    const folder = appFolder()
    const command = /Run: nuxt-audit-kit (.*)$/m.exec(run(folder, 'init', name).stdout)?.[1]
    const shell = spawnSync('sh', ['-c', `"$0" "$1" ${command}`, process.execPath, bin], {
      cwd: folder,
    })
    expect(shell.status, String(shell.stderr)).toBe(0)
  },
)

test('the schema link leads to the schema', () => {
  const folder = appFolder()
  run(folder, 'init', 'audit.json')
  const { $schema } = JSON.parse(readFileSync(join(folder, 'audit.json'), 'utf8'))
  expect(join(realpathSync(folder), decodeURIComponent($schema))).toBe(schemaFile)
})

test('the guide that init names is there', () => {
  const path = /^ +(\/.*config-guide\.md)$/m.exec(run(appFolder(), 'init').stdout)?.[1]
  expect(readFileSync(path ?? '', 'utf8')).toContain('nuxt-audit-kit validate')
})

test.each(['---', '日本'])("a folder named '%s' still gives a valid name", (name) => {
  const folder = appFolder(name)
  run(folder, 'init')
  expect(loadConfig(join(folder, 'nuxt-audit-kit.json')).name).toBe('my-app')
})

test('init leaves an existing file alone when nobody can answer', () => {
  const folder = appFolder()
  writeFileSync(join(folder, 'nuxt-audit-kit.json'), 'mine')
  const { status, stderr } = run(folder, 'init')
  expect(status).toBe(3)
  expect(stderr).toContain('nuxt-audit-kit.json already exists')
  expect(readFileSync(join(folder, 'nuxt-audit-kit.json'), 'utf8')).toBe('mine')
})

test.each([
  ['a link to a file', 'other.json'],
  ['a link to nothing', 'missing.json'],
])('init refuses %s before asking', (_, target) => {
  const folder = appFolder()
  writeFileSync(join(folder, 'other.json'), 'mine')
  symlinkSync(target, join(folder, 'nuxt-audit-kit.json'))
  const { status, stderr } = run(folder, 'init')
  expect(status).toBe(3)
  expect(stderr).toContain('is a link or a folder')
  expect(readFileSync(join(folder, 'other.json'), 'utf8')).toBe('mine')
  expect(readdirSync(folder)).toEqual(['nuxt-audit-kit.json', 'other.json'])
})

test("the guide's command prints names from .env and no part of a value", () => {
  const guide = readFileSync(new URL('../docs/config-guide.md', import.meta.url), 'utf8')
  const command = /^node -p .*$/m.exec(guide)?.[0] ?? ''
  const key = '-----BEGIN KEY-----\nMIIfirst\nbGFzdA==\n-----END KEY-----'
  const folder = appFolder()
  writeFileSync(
    join(folder, '.env'),
    `API_TOKEN=made-up\nexport BASE = x # y\n#OFF=1\nQUOTED="${key}"\nSINGLE='${key}'\nBARE=${key}\nLAST=1\n`,
  )
  const { stdout } = spawnSync('sh', ['-c', command], { cwd: folder, encoding: 'utf8' })
  expect(stdout.trim().split('\n').sort()).toEqual([
    'API_TOKEN',
    'BARE',
    'BASE',
    'LAST',
    'QUOTED',
    'SINGLE',
  ])
})

// `script` gives the command a real terminal. macOS has another version of it.
test.runIf(process.platform === 'linux').each([
  ['y', true],
  ['yes', true],
  ['n', false],
  ['', false],
  ['\u0004', false],
  ['\u0003', false],
])('in a terminal, the answer %j replaces the file: %s', (answer, replaced) => {
  const folder = appFolder()
  const file = join(folder, 'nuxt-audit-kit.json')
  writeFileSync(file, 'mine')
  const command = `(timeout 5 sh -c "until grep -q 'Replace it' out; do sleep 0.05; done"; printf '%b' "$ANSWER"; sleep 1) | script -qefc "'$NODE' '$BIN' init" out`
  const { stdout } = spawnSync('sh', ['-c', `touch out; ${command}`], {
    cwd: folder,
    encoding: 'utf8',
    env: { ...process.env, NODE: process.execPath, BIN: bin, ANSWER: `${answer}\n` },
  })
  expect(stdout).toContain('Replace it? [y/N]')
  expect(readFileSync(file, 'utf8') !== 'mine').toBe(replaced)
  expect(stdout).toContain(replaced ? 'Wrote' : 'Nothing was changed.')
})

test.each([['no/such/folder.json'], ['a.json', 'b.json'], ['--force']])(
  'init %s is refused with exit code 3',
  (...args) => {
    const folder = appFolder()
    expect(run(folder, 'init', ...args).status).toBe(3)
    expect(readdirSync(folder)).toEqual([])
  },
)

test('validate names each mistake, exits with 3 and starts nothing', () => {
  const folder = appFolder()
  writeFileSync(join(folder, 'bad.json'), JSON.stringify({ ...validConfig, rotues: [] }))
  const { status, stdout, stderr } = run(folder, 'validate', 'bad.json')
  expect({ status, stdout }).toEqual({ status: 3, stdout: '' })
  expect(stderr).toContain('rotues: unknown field')
  expect(readdirSync(folder)).toEqual(['bad.json'])
})
