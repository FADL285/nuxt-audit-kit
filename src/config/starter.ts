import { realpathSync } from 'node:fs'
import { basename, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { z } from 'zod'
import type { configSchema } from './schema.js'

const SCHEMA_FILE = fileURLToPath(new URL('../../config.schema.json', import.meta.url))

/** A valid config for the app in `folder`, with every field that a developer may need to fill in. */
export function starterConfig(folder: string): z.input<typeof configSchema> {
  const realFolder = realpathSync(folder)
  return {
    $schema: schemaLink(realFolder),
    name: appName(realFolder),
    target: { output: '.output' },
    routes: [{ path: '/' }],
    skip: [],
    noFreshPages: false,
    env: [],
    allowedHosts: { browser: [], server: [] },
  }
}

/** Relative, so that it works offline and matches this version of the kit. */
function schemaLink(folder: string): string {
  const path = relative(folder, SCHEMA_FILE).split(sep).map(encodeURIComponent).join('/')
  return path.startsWith('../') ? path : `./${path}`
}

function appName(folder: string): string {
  const name = basename(folder)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 64)
  return name || 'my-app'
}
