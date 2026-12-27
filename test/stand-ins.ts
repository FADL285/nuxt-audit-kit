import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { onTestFinished } from 'vitest'
import type { CheckDetails } from '../src/checks/check.js'
import type { RunFile, SummaryFile } from '../src/results/files.js'

const standIns = fileURLToPath(new URL('fixtures/stand-ins.mjs', import.meta.url))

export const validConfig = {
  name: 'shop',
  target: { output: '.output' },
  routes: [{ path: '/en' }],
  noFreshPages: true,
  results: 'results',
}

/** What came of one walk. */
export const walkOf = ({ walks }: CheckDetails, name: string) =>
  walks?.find((walk) => walk.name === name)

/** A test that runs beside others in its file has to pass its own `onTestFinished`. */
export function tempFolder(onFinished = onTestFinished): string {
  // On macOS the temporary folder is a link, and a process reports the real path.
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'nuxt-audit-kit-')))
  onFinished(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

/** For a local server on HTTPS. No browser trusts it by itself. */
export function makeCertificate(folder: string): { key: Buffer; cert: Buffer } {
  const [key, cert] = [join(folder, 'key.pem'), join(folder, 'cert.pem')]
  const made = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2']
  execFileSync('openssl', [...made, '-subj', '/CN=localhost', '-keyout', key, '-out', cert], {
    stdio: 'ignore',
  })
  return { key: readFileSync(key), cert: readFileSync(cert) }
}

/** Runs the command in its own folder, which holds `config.json` and serves as the home folder. */
export async function runCommand(options: {
  /** The command line to run. By default the one with stand-in checks. */
  bin?: string
  args?: string[]
  checks?: string
  config?: object | string
  env?: Record<string, string>
  folder?: string
  /** Sent once the check prints `waiting`. */
  signal?: NodeJS.Signals
}) {
  const { args = ['all', 'config.json'], checks = 'pass', config = validConfig } = options
  const folder = options.folder ?? tempFolder()
  const text = typeof config === 'string' ? config : JSON.stringify(config)
  writeFileSync(join(folder, 'config.json'), text)

  // The kit warns about these, so the developer's own ones would change what it prints.
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith('NUXT_'))
  const child = spawn(process.execPath, [options.bin ?? standIns, ...args], {
    cwd: folder,
    env: { ...Object.fromEntries(inherited), HOME: folder, STAND_INS: checks, ...options.env },
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    stdout += chunk
    if (options.signal && !child.killed && stdout.includes('waiting')) child.kill(options.signal)
  })
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr += chunk
  })
  const status = await new Promise((resolve) => child.on('close', resolve))

  const runFolder = /^Results: (.*)$/m.exec(stdout)?.[1] ?? ''
  const read = (name: string) => JSON.parse(readFileSync(join(runFolder, name), 'utf8'))
  return {
    folder,
    runFolder,
    status,
    stdout,
    stderr,
    runs: (root = 'results') =>
      existsSync(join(folder, root, 'shop')) ? readdirSync(join(folder, root, 'shop')) : [],
    runFile: () => read('run.json') as RunFile,
    report: () => readFileSync(join(runFolder, 'report.html'), 'utf8'),
    summary: () => read('summary.json') as SummaryFile,
  }
}

/** A server on this machine that plays a remote backend. */
export async function startBackend() {
  const requests: string[] = []
  const server = createServer((request, response) => {
    requests.push(request.url ?? '')
    const { port } = server.address() as AddressInfo
    if (request.url === '/redirect') {
      response.writeHead(302, { location: `http://elsewhere.test:${port}/` })
    }
    response.end('hello')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    port,
    requests,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
