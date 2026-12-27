import type { PagePlan } from '../../pages/plan.js'

export interface WalkOrder {
  /** Opened first, and the last page of every round, so that each reading is of the same page. */
  home: string
  rounds: string[][]
}

export interface Order {
  repeat: WalkOrder
  /** No rounds when the plan has no fresh pages. */
  fresh: WalkOrder
}

/**
 * Puts the pages of each round in an order that a tab can walk. The router ignores a move to the
 * page that is already open, so the same page can't come twice in a row.
 */
export function orderVisits(plan: PagePlan, pagesPerType: number): Order {
  const planned = plan.repeat[0] ?? []
  const newPages = new Set(plan.fresh.flat())
  const home = planned.find((page) => !newPages.has(page)) ?? planned[0]
  if (home === undefined || new Set(planned).size < 2) {
    throw new Error(
      'The routes give only one page to visit, and this check has to move between pages. Add another one to the config.',
    )
  }

  // The plan lists each page type in turn. Taking one page of each instead, A A B B becomes A B A B.
  const mixed = Array.from({ length: pagesPerType }, (_, turn) =>
    planned.filter((_, index) => index % pagesPerType === turn),
  ).flat()
  // Turning the circle until home is last adds no visits and puts no page next to itself.
  const start = mixed.indexOf(home) + 1
  const round = [...mixed.slice(start), ...mixed.slice(0, start)]

  return {
    repeat: { home, rounds: plan.repeat.map(() => round) },
    fresh: {
      home,
      // Home is one of the new pages only when the config has nothing else to end a round on.
      rounds: plan.fresh.map((pages) => [...pages.filter((page) => page !== home), home]),
    },
  }
}
