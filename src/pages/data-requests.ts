// What a failed data request means for both checks. ADR 0005 has the reasons.

/** The status of a refused data request, by page. */
export type RefusedData = Record<string, number>

/** The backend said no. Too slow or too many isn't such an answer: that means it's in trouble. */
export function isRefusal(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429
}

function needsLogin(status: number): boolean {
  return status === 401 || status === 403
}

/** Keeps one status for each page, and the one that matters more. */
export function noteRefusal(refused: RefusedData, page: string, status: number): void {
  if (refused[page] === undefined || (needsLogin(status) && !needsLogin(refused[page]))) {
    refused[page] = status
  }
}

/** True when pages were probably measured without what a signed-in visitor sees. */
export function missesLogin(refused: Readonly<RefusedData>): boolean {
  return Object.values(refused).some(needsLogin)
}

export function describeRefused(refused: Readonly<RefusedData>): string[] {
  const about = (pages: string[], meaning: string) =>
    pages[0] === undefined
      ? []
      : [
          `A data request was refused with status ${refused[pages[0]]} on ${firstOf(pages)}. ${meaning}`,
        ]
  const pages = Object.keys(refused)
  const statuses = [...new Set(Object.values(refused))]
  // Those that change the result go first.
  return statuses
    .toSorted((a, b) => Number(needsLogin(b)) - Number(needsLogin(a)))
    .flatMap((status) =>
      about(
        pages.filter((page) => refused[page] === status),
        needsLogin(status)
          ? "It probably needs a login or a valid token, so the content behind it wasn't measured and the result can't be better than warn."
          : "If you didn't expect that, fix it and run again: the pages were measured without this data.",
      ),
    )
}

export function firstOf([first, ...others]: readonly string[]): string {
  return others.length > 0 ? `${first} (and ${others.length} more)` : `${first}`
}
