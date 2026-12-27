import { browserMemory } from './browser-memory/index.js'
import type { Check } from './check.js'
import { serverMemory } from './server-memory/index.js'

/** Every check the kit has, in the order that `all` runs them. */
export const checks: readonly Check[] = [browserMemory, serverMemory]
