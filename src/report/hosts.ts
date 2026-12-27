import type { CheckSummary } from '../results/files.js'
import type { RemoteHosts } from '../target/start.js'

/** The server's hosts, which the runner saw, together with the browser's, which the check saw. */
export function hostsOf({ remoteHosts, details }: CheckSummary): RemoteHosts {
  const merge = (...lists: string[][]) => [...new Set(lists.flat())].sort()
  return {
    used: merge(remoteHosts?.used ?? [], details.remoteHosts ?? []),
    blocked: merge(remoteHosts?.blocked ?? [], details.blockedHosts ?? []),
  }
}

/** What the lists can't show. */
export function hostLimit({ remoteHosts }: CheckSummary): string {
  return remoteHosts === null
    ? 'The kit didn\'t start this app, so the hosts its server reached are unknown, not "none". Nothing stopped it from reaching other machines.'
    : "A helper process of the app isn't watched if it isn't Node, or if the app replaces its environment variables. Its connections are neither blocked nor listed."
}
