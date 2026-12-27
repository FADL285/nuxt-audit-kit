export const MODES = [
  'clean',
  'browser-leak',
  'server-leak',
  'browser-leak-fresh',
  'server-leak-fresh',
  'bounded-cache',
  'broken',
] as const

export type Mode = (typeof MODES)[number]

/** Small enough that a warm-up of 5 rounds with 2 fresh pages each fills it. */
const CACHE_LIMIT = 10

/**
 * Returns a function to call on every page visit. In clean and broken mode it keeps nothing.
 * In the other modes it keeps what `make` returns, which is the planted behaviour.
 */
export function createKeeper(side: 'browser' | 'server', mode: Mode, make: () => unknown) {
  const kept = new Map<string | number, unknown>()

  return (path: string) => {
    if (mode === `${side}-leak`) {
      kept.set(kept.size, make())
    } else if (mode === `${side}-leak-fresh`) {
      if (!kept.has(path)) kept.set(path, make())
    } else if (mode === 'bounded-cache') {
      const entry = kept.get(path) ?? make()
      // Adding it again moves it to the end, so the first key is the least recently used.
      kept.delete(path)
      kept.set(path, entry)
      if (kept.size > CACHE_LIMIT) kept.delete(kept.keys().next().value as string)
    }
  }
}

/** About 100 KB on the JavaScript heap: fractions take 8 bytes each. */
export function heapFiller() {
  return Array.from({ length: 12_500 }, () => Math.random())
}
