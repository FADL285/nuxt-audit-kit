import type { Config } from '../config/load.js'

/**
 * A short plain word or number, such as `true` or `3000`, is rarely a secret, and hiding it would
 * garble ordinary text.
 */
const isPlain = (value: string) => value.length < 4 || /^([a-z]{1,7}|\d{1,7})$/i.test(value)

/**
 * A message or a page address can quote a variable's value, so it is replaced by the name before
 * saving, in object keys too. The kit's own field names stay, because the report looks for them. They
 * are plain words, and the other keys are page addresses. Throws when the data can't be written as JSON.
 */
export function hideEnvValues<T>(data: T, names: readonly string[]): T {
  const secrets = names
    .map((name) => ({ name, value: process.env[name] ?? '' }))
    .filter(({ value }) => !isPlain(value))
    .sort((a, b) => b.value.length - a.value.length)
  const hide = (text: string) =>
    secrets.reduce((result, { name, value }) => result.replaceAll(value, `[${name}]`), text)
  const hideInKey = (key: string) => (/^[a-z]+$/i.test(key) ? key : hide(key))
  return JSON.parse(JSON.stringify(data), (_, value) => {
    if (typeof value === 'string') return hide(value)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [hideInKey(key), item]))
  })
}

/**
 * The variables whose values have to be hidden. A host that the config lists is written in the
 * config itself, and the developer needs to see it.
 */
export function secretNames({ env, allowedHosts }: Config): string[] {
  const listed = [...allowedHosts.browser, ...allowedHosts.server]
  const written = new Set(listed.flatMap((host) => [host, host.replace(/:\d+$/, '')]))
  return env.filter((name) => !written.has((process.env[name] ?? '').toLowerCase()))
}
