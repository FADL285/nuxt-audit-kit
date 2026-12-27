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
    ? 'The hosts that the app\'s server reached are unknown, not "none". Either the app was already running, so the kit couldn\'t watch or stop its connections, or the record of them was lost during the run.'
    : "A helper process of the app isn't watched if it isn't Node, or if the app replaces its environment variables. Its connections are neither blocked nor listed."
}
