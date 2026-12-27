import type { Check } from '../checks/check.js'
import type { Config } from '../config/load.js'
import type { PagePlan } from '../pages/plan.js'

export interface PlannedCheck {
  check: Check
  plan: PagePlan
}

/** Tells the developer, before anything starts, what a check will do or won't be able to measure. */
export function announce({ check, plan }: PlannedCheck, config: Config): void {
  for (const problem of plan.freshProblems) console.log(`${check.name}: ${problem}`)

  if ('url' in config.target) {
    console.log(
      `${check.name}: the kit didn't start the app at ${config.target.url}, so it can't limit or list what that server connects to.`,
    )
  }

  const hosts = config.allowedHosts[check.allowedHosts]
  if (hosts.length === 0) return
  const requests = [...plan.repeat, ...plan.fresh].flat().length
  console.log(
    `${check.name}: may reach ${hosts.join(', ')}. It makes up to ${requests} page requests, ${check.workload.concurrency} at a time. Calls to the backend may be higher.`,
  )
}
