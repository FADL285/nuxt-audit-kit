import type { Config } from '../config/load.js'
import { withoutQueries } from '../pages/without-queries.js'

/**
 * A short plain word or number, such as `true` or `3000`, is rarely a secret, and hiding it would
 * garble ordinary text. The same goes for `production`, which the kit's own sentences use.
 */
const isPlain = (value: string) =>
  value.length < 4 || /^([a-z]{1,7}|\d{1,7})$/i.test(value) || value.trim() === 'production'

/**
 * A message or a page address can quote a variable's value, so it is replaced by the name before
 * saving, in object keys too. The kit's own field names stay, because the report looks for them. They
 * are plain words, and the other keys are page addresses. Throws when the data can't be written as JSON.
 */
export function hideEnvValues<T>(data: T, names: readonly string[]): T {
  const secrets = secretValues(names)
  const hide = (text: string) => hideRanges(text, findValues(text, secrets), (shown) => shown)
  const hideInKey = (key: string) => (/^[a-z]+$/i.test(key) ? key : hide(key))
  return JSON.parse(JSON.stringify(data), (_, value) => {
    if (typeof value === 'string') return hide(value)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
    const names = uniqueNames(Object.keys(value), hideInKey)
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [names.get(key), item]))
  })
}

/**
 * Two page addresses can look the same once their values are hidden, so they get a number. It
 * follows their alphabetical order, because the order in which pages answer changes between runs.
 */
function uniqueNames(keys: readonly string[], hide: (key: string) => string): Map<string, string> {
  const names = new Map<string, string>()
  const taken = new Set<string>()
  for (const key of keys.toSorted()) {
    const hidden = hide(key)
    let free = hidden
    for (let count = 2; taken.has(free); count++) free = `${hidden} (${count})`
    taken.add(free)
    names.set(key, free)
  }
  return names
}

/**
 * The same for a message that goes through `withoutQueries` next. A password before a host is removed
 * here already, because a value can hold a part of one. A value with a query keeps the start of it, so
 * that what the app added is removed too.
 */
export function hideInMessage(message: string, names: readonly string[]): string {
  const passwords = [...message.matchAll(/(?<=\/\/)[^\s/?#]*@/g)].map(({ index, 0: found }) => ({
    start: index,
    end: index + found.length,
    shown: '',
  }))
  const ranges = [...passwords, ...findValues(message, secretValues(names))]
  return hideRanges(message, ranges, (shown, hidden) =>
    /[?#]/.test(hidden) ? `${shown}?-` : shown,
  )
}

interface Range {
  start: number
  end: number
  /** What the reader sees instead. */
  shown: string
}

function findValues(text: string, secrets: ReturnType<typeof secretValues>): Range[] {
  const ranges: Range[] = []
  for (const { name, value } of secrets) {
    // One step at a time, because a value can also overlap itself.
    for (let start = text.indexOf(value); start !== -1; start = text.indexOf(value, start + 1)) {
      ranges.push({ start, end: start + value.length, shown: `[${name}]` })
    }
  }
  return ranges
}

/** Takes ranges of the original text, because hiding one of two that overlap would break the other. */
function hideRanges(
  text: string,
  ranges: readonly Range[],
  show: (shown: string, hidden: string) => string,
): string {
  const merged: Range[] = []
  for (const range of ranges.toSorted((a, b) => a.start - b.start || b.end - a.end)) {
    const last = merged.at(-1)
    if (!last || range.start >= last.end) merged.push({ ...range })
    else if (range.end > last.end) {
      last.end = range.end
      last.shown += range.shown
    }
  }
  let done = 0
  const parts = merged.flatMap(({ start, end, shown }) => {
    const before = text.slice(done, start)
    done = end
    return [before, show(shown, text.slice(start, end))]
  })
  return parts.join('') + text.slice(done)
}

/** Hides the values first: one with a '?' or '#' would lose its end, and then not be recognised. */
export function cleanMessage(message: string, names: readonly string[]): string {
  return withoutQueries(hideInMessage(message, names))
}

/**
 * For a text that is one address and nothing else. All of its query and its password go, also what
 * follows a space, which a message can't tell from its own words.
 */
export function cleanAddress(address: string, names: readonly string[]): string {
  const hidden = hideInMessage(address, names).replace(/[?#].*/s, '')
  // Before the host, only a name and a password can end with an `@`.
  return withoutQueries(hidden.replace(/^((?:[^/]*\/\/)?)[^/]*@/, '$1'))
}

/** The same, and only the path for an address of the app itself. */
export function cleanPath(address: string, origin: string, names: readonly string[]): string {
  const shown = cleanAddress(address, names)
  // A value can start right after the origin.
  const isInApp = shown.startsWith(`${origin}/`) || shown.startsWith(`${origin}[`)
  return isInApp ? shown.slice(origin.length) : shown
}

/** Also trimmed, because a message may be. */
function secretValues(names: readonly string[]) {
  return names
    .flatMap((name) => {
      const value = process.env[name] ?? ''
      return [...new Set([value, value.trim()])].map((written) => ({ name, value: written }))
    })
    .filter(({ value }) => !isPlain(value))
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
