import { type Config, ConfigError } from '../config/load.js'

export interface PlanSettings {
  /** Every round a walk could need: warm-up, measured and confirmation. */
  rounds: number
  /** How many pages of each type one round visits. */
  pagesPerType: number
}

export interface PagePlan {
  /** The pages of each round, in order. Every round visits the same ones. */
  repeat: string[][]
  /** The same, with pages that never come back. Empty when the config has too few of them. */
  fresh: string[][]
  /**
   * Why the fresh walk is missing, or misses a page type. The check can't do better than `warn`
   * then. Empty when all is well, or when the config says that the app has no fresh pages.
   */
  freshProblems: string[]
}

interface PageType {
  path: string
  pages: string[]
}

export function planPages(config: Config, { rounds, pagesPerType }: PlanSettings): PagePlan {
  const types = pageTypes(config)
  const visited = types.filter(({ pages }) => pages.length > 0)
  if (visited.length === 0) {
    throw new ConfigError('routes: every page is in the skip list, so there is nothing to visit')
  }

  const everyRound = <T>(pagesOfRound: (round: number) => T) =>
    Array.from({ length: rounds }, (_, round) => pagesOfRound(round))

  const plan: PagePlan = {
    // A type with fewer pages repeats them, so that every type gets the same number of visits.
    repeat: everyRound(() => visited.flatMap(({ pages }) => cycle(pages, pagesPerType))),
    fresh: [],
    freshProblems: [],
  }
  if (config.noFreshPages) return plan

  const needed = rounds * pagesPerType
  const varied = types.filter(({ path }) => path.includes('['))
  const enough = varied.filter(({ pages }) => pages.length >= needed)
  if (enough.length > 0) {
    plan.fresh = everyRound((round) => {
      const start = round * pagesPerType
      return enough.flatMap(({ pages }) => pages.slice(start, start + pagesPerType))
    })
  }
  plan.freshProblems =
    varied.length === 0
      ? [
          `No route has a [parameter], so new pages can't be measured. Add one with ${needed} values, or set noFreshPages if the app has no such pages.`,
        ]
      : varied
          .filter((type) => !enough.includes(type))
          .map(
            ({ path, pages }) =>
              `${path} has ${pages.length} different pages and needs ${needed}, so new pages of this type won't be measured. Add more values.`,
          )
  return plan
}

/** Each page once, under the first route that has it, without the skipped ones. */
function pageTypes({ routes, skip }: Config): PageType[] {
  const seen = new Set(skip.map(pageKey))
  return routes.map(({ path, params }) => {
    const pages: string[] = []
    const count = Math.max(1, ...Object.values(params).map((values) => values.length))
    for (let i = 0; i < count; i++) {
      const page = toPage(
        path.replace(/\[(\w+)\]/g, (_, name: string, position: number) => {
          // After the '?', '&' and '+' would change what the app reads. A '%' stays, because the value
          // can come from an address, where it's encoded already.
          const special = path.slice(0, position).includes('?') ? /[?#&+]/g : /[?#]/g
          return (params[name]?.[i] ?? '').replace(special, encodeURIComponent)
        }),
      )
      if (seen.has(pageKey(page))) continue
      seen.add(pageKey(page))
      pages.push(page)
    }
    return { path, pages }
  })
}

/** Writes the path as a browser would. It can't start with `//`, which would name another host. */
function toPage(path: string): string {
  const { pathname, search } = new URL(`http://localhost${path}`)
  return pathname.replace(/^\/{2,}/, '/') + search
}

/** The same page can be written with or without a slash at the end, or with encoded letters. */
export function pageKey(path: string): string {
  const [pathname = '', search] = toPage(path).split(/\?(.*)/s)
  const key = decode(pathname.replace(/\/+$/, ''), /%(2[3-6BCF]|3[ABDF]|40)/g)
  if (!search) return key
  // In a query, '+' is a space, and only the first '=' of a field has a meaning.
  const fields = search.replaceAll('+', '%20').split('&')
  const decoded = fields.map((field) => {
    const [name = '', value] = field.split(/=(.*)/s)
    const start = decode(name, /%(2[356B]|3D)/g)
    return value === undefined ? start : `${start}=${decode(value, /%(2[356B])/g)}`
  })
  return `${key}?${decoded.join('&')}`
}

/** Whether a page is in the skip list. A query doesn't turn a page such as /logout into another one. */
export function isSkipped(skip: readonly string[], path: string): boolean {
  const ways = [path, path.replace(/\?.*/s, '')].map(pageKey)
  return skip.some((page) => ways.includes(pageKey(page)))
}

/** Leaves the codes in `special`, because the character itself would mean something else there. */
function decode(text: string, special: RegExp): string {
  const encoded = text.replace(/%(?![\da-f]{2})/gi, '%25')
  return encoded.replace(/(%[\da-f]{2})+/gi, (codes) => {
    const upper = codes.toUpperCase()
    try {
      return decodeURIComponent(upper.replace(special, '%25$1'))
    } catch {
      return upper
    }
  })
}

function cycle(pages: string[], length: number): string[] {
  const times = Math.ceil(length / pages.length)
  return Array.from({ length: times }, () => pages)
    .flat()
    .slice(0, length)
}
