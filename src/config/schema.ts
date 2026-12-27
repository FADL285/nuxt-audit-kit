import { z } from 'zod'

const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/
const PLACEHOLDER = /\[([^\]]*)\]/g
const PARAM_NAME = /^[A-Za-z_]\w*$/
const HOST = /^(\[[0-9a-fA-F:.]+\]|[^\s:/?#@[\]*\\%]+)(?::(\d{1,5}))?$/

const pagePath = z
  .string()
  .regex(/^\/(?![/\\])[^\s#\\]*$/, "must be a path on the app that starts with one '/'")

const route = z
  .strictObject({
    path: pagePath.describe('A page, such as /en, or a page type, such as /en/products/[slug]'),
    params: z
      .record(
        z.string(),
        z.array(z.string().min(1, 'must not be empty')).min(1, 'must not be empty'),
      )
      .default({})
      .describe(
        'Values for each [name] in the path. With several names, the first values make the first page, the second values the second page, and so on.',
      ),
  })
  .superRefine(({ path, params }, context) => {
    const names = [...path.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '')
    const report = (field: string[], message: string) =>
      context.addIssue({ code: 'custom', path: field, message })

    if (/[[\]]/.test(path.replace(PLACEHOLDER, '')) || !names.every((n) => PARAM_NAME.test(n))) {
      report(['path'], 'must write each parameter as [name], with letters, digits and _ only')
      return
    }
    for (const name of names) {
      if (!Object.hasOwn(params, name)) report(['params', name], 'is required by the path')
    }
    for (const name of Object.keys(params)) {
      if (!names.includes(name)) report(['params', name], `isn't used in the path as [${name}]`)
    }
    if (new Set(Object.values(params).map((values) => values.length)).size > 1) {
      report(['params'], 'must have the same number of values for each name')
    }
  })

const target = z
  .strictObject({
    output: z
      .string()
      .min(1, 'must not be empty')
      .optional()
      .describe('The built output folder, usually .output. The kit starts the app itself.'),
    url: z
      .string()
      .optional()
      .describe('The address of an app already running on this machine. Browser check only.'),
  })
  .superRefine(({ output, url }, context) => {
    if ((output === undefined) === (url === undefined)) {
      context.addIssue({ code: 'custom', message: "must have either 'output' or 'url'" })
    }
    const problem = url === undefined ? undefined : addressProblem(url)
    if (problem) context.addIssue({ code: 'custom', path: ['url'], message: problem })
  })

/** The address is saved with the results, so it can't hold a password or a token either. */
function addressProblem(value: string): string | undefined {
  const url = URL.canParse(value) ? new URL(value) : undefined
  if (!url || !/^https?:$/.test(url.protocol)) return 'must be an http or https address'
  if (!LOCAL_HOST.test(url.hostname)) {
    return 'must be on this machine: localhost, 127.0.0.1 or [::1]'
  }
  if (url.href !== `${url.origin}/`) {
    return 'must hold only the host and port, such as http://localhost:3000'
  }
  return undefined
}

const allowedHost = z
  .string()
  .regex(HOST, "must be an exact host with an optional port, without 'https://', a path or a '*'")
  .transform((value, context) => {
    const [, host, port = '443'] = HOST.exec(value) ?? []
    const address = `https://${host}`
    if (!URL.canParse(address) || Number(port) < 1 || Number(port) > 65535) {
      context.addIssue({ code: 'custom', message: 'must be a valid host and port' })
      return z.NEVER
    }
    return `${new URL(address).hostname}:${Number(port)}`
  })

const hostList = z.array(allowedHost).default([])

/** The one definition of the config: it validates the file and produces the schema for editors. */
export const configSchema = z.strictObject({
  $schema: z.string().optional(),
  name: z
    .string()
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
      "must be up to 64 letters, digits, '.', '_' or '-', and start with a letter or digit",
    )
    .describe("The app's name. Results are grouped under it."),
  target: target.describe('The built app to measure: either output or url.'),
  routes: z.array(route).min(1, 'must have at least one route').describe('The pages to visit.'),
  skip: z.array(pagePath).default([]).describe('Exact pages that must never be visited.'),
  noFreshPages: z
    .boolean()
    .default(false)
    .describe('Set to true when the app has no page type with many different pages.'),
  env: z
    .array(z.string().regex(/^[A-Za-z_]\w*$/, 'must be a variable name only, without its value'))
    .default([])
    .describe('Names of the environment variables the app needs. Never write their values here.'),
  allowedHosts: z
    .strictObject({
      browser: hostList.describe(
        "Hosts the browser check may reach, including calls the app's own server makes during it.",
      ),
      server: hostList.describe(
        'Hosts the server check may reach. It repeats the same requests many times.',
      ),
    })
    .prefault({})
    .describe(
      'Remote hosts the app may reach, such as api.example.com or api.example.com:8443. Without a port, 443 is meant. Neither list includes the other.',
    ),
  results: z
    .string()
    .min(1, 'must not be empty')
    .optional()
    .describe('Folder for the results. The default is nuxt-audit-kit-results in your home folder.'),
})

export function configJsonSchema() {
  return z.toJSONSchema(configSchema, { io: 'input' })
}
