import { type Browser, chromium as playwright } from 'playwright-core'
import {
  type FreshWalk,
  freshAfter,
  judgeWalk,
  judgeWalks,
  type Readings,
  type WalkJudgement,
} from '../../growth/judge.js'
import { GROWTH_LIMITS } from '../../growth/limits.js'
import { ROUNDS } from '../../growth/settings.js'
import { describeRefused, firstOf, missesLogin } from '../../pages/data-requests.js'
import { secretNames } from '../../runner/hide-env-values.js'
import { chromium } from '../../tools/chromium.js'
import type { Check, CheckContext, Outcome } from '../check.js'
import { type Gate, openGate } from './gate.js'
import { orderVisits, type WalkOrder } from './order.js'
import { type BrowserReading, DataNotes, Tab } from './tab.js'

const FIRST_ROUNDS = ROUNDS.warmUp + ROUNDS.measured
const ALL_ROUNDS = FIRST_ROUNDS + ROUNDS.confirmation
const PAGES_PER_TYPE = 2

export const browserMemory: Check = {
  name: 'browser-memory',
  summary: 'Does a tab keep growing as a visitor moves between pages?',
  tools: [chromium],
  needsBuiltOutput: false,
  limits: [
    ...GROWTH_LIMITS,
    'Only Chromium was measured, in one window size and without a signed-in visitor.',
    "When the app's address starts with https, the certificates of other hosts aren't checked either.",
  ],
  allowedHosts: 'browser',
  workload: { rounds: ALL_ROUNDS, pagesPerType: PAGES_PER_TYPE, concurrency: 1 },

  async measure(context) {
    const order = orderVisits(context.plan, PAGES_PER_TYPE)
    const { url } = await context.startTarget()
    const gate = await openGate(context.config.allowedHosts.browser)
    const data = new DataNotes()
    const secrets = secretNames(context.config)
    let browser: Browser | undefined
    const close = async () => {
      try {
        await browser?.close()
      } finally {
        gate.close()
      }
    }
    // Everything that waits for the browser then ends at once.
    context.signal.addEventListener('abort', close, { once: true })
    try {
      browser = await launch(gate)
      context.signal.throwIfAborted()
      const origin = new URL(url).origin
      const walk = (name: 'repeat' | 'fresh') =>
        takeWalk(
          name,
          order[name],
          () => Tab.open(browser as Browser, origin, order[name].home, gate, data, secrets),
          context,
        )

      const repeat = await walk('repeat')
      const fresh: FreshWalk = context.config.noFreshPages
        ? 'none'
        : order.fresh.rounds.length === 0
          ? 'not-measured'
          : await freshAfter(repeat, () => walk('fresh'))
      return conclude(repeat, fresh, context.plan.freshProblems, gate, data)
    } catch (error) {
      // Returned and not thrown, because only a returned outcome can keep the hosts.
      const reason = error instanceof Error ? error.message : String(error)
      return withNotes({ result: 'invalid', reasons: [reason] }, gate, data)
    } finally {
      context.signal.removeEventListener('abort', close)
      await close()
    }
  },
}

async function takeWalk(
  name: 'repeat' | 'fresh',
  { rounds }: WalkOrder,
  open: () => Promise<Tab>,
  { record }: CheckContext,
): Promise<WalkJudgement> {
  const readings: Record<keyof BrowserReading, number[]> = {
    jsHeap: [],
    domNodes: [],
    eventListeners: [],
  }
  const tab = await open()
  const run = async (from: number, to: number) => {
    for (const [index, pages] of rounds.slice(from, to).entries()) {
      const round = from + index + 1
      for (const page of pages) await tab.visit(page)
      const values = await tab.read()
      record({ walk: name, phase: phaseOf(round), round, values })
      for (const metric of Object.keys(readings) as (keyof BrowserReading)[]) {
        readings[metric].push(values[metric])
      }
    }
    return judgeWalk(readings satisfies Readings)
  }

  try {
    const first = await run(0, FIRST_ROUNDS)
    return first.result === null ? await run(FIRST_ROUNDS, ALL_ROUNDS) : first
  } finally {
    await tab.close()
  }
}

function phaseOf(round: number) {
  if (round <= ROUNDS.warmUp) return 'warm-up'
  return round <= FIRST_ROUNDS ? 'measured' : 'confirmation'
}

/** The one place that turns both walks into the check's result. */
function conclude(
  repeat: WalkJudgement,
  fresh: FreshWalk,
  freshProblems: readonly string[],
  gate: Gate,
  data: DataNotes,
): Outcome {
  const { result, reason } = judgeWalks(repeat, fresh)
  // Some page types weren't measured with new pages, or pages may have been empty without their
  // data, so a pass would say too much.
  const incomplete = freshProblems.length > 0 || data.blocked.size > 0 || missesLogin(data.refused)
  return withNotes(
    {
      result: result === 'pass' && incomplete ? 'warn' : result,
      reasons: [reason, ...freshProblems],
      details: { walks: { repeat, fresh } },
    },
    gate,
    data,
  )
}

function withNotes({ result, reasons, details }: Outcome, gate: Gate, data: DataNotes): Outcome {
  const blockedHosts = [...gate.blocked].sort()
  const forData = blockedHosts.filter((host) => data.blocked.has(host))
  const others = blockedHosts.filter((host) => !data.blocked.has(host))
  const more = describeRefused(data.refused)
  if (forData.length > 0) {
    more.push(
      `Pages asked ${forData.join(', ')} for data and were kept from it, so they may have been measured without their content. If the app needs it, add it to allowedHosts.browser in the config.`,
    )
  }
  if (data.unclear.size > 0) {
    more.push(
      `Data failed to load on ${firstOf([...data.unclear])}. The blocked request may be the cause, but something else may be wrong too. Allow the host, or look at the page yourself.`,
    )
  }
  if (others.length > 0) {
    more.push(
      `The browser was kept from reaching ${others.join(', ')}, but not for data, so this doesn't change the result.`,
    )
  }
  return {
    result,
    reasons: [...reasons, ...more],
    details: {
      ...details,
      blockedHosts,
      remoteHosts: [...gate.used].sort(),
      refusedData: data.refused,
    },
  }
}

/** With `args`, also sends what stays on this machine through the gate. */
export function launch(gate: Gate, args?: readonly string[]): Promise<Browser> {
  // Later entries win: nothing is local by default, and then only this machine is.
  const local = args ? '' : ',localhost,127.0.0.0/8,[::1]'
  return playwright.launch({
    proxy: { server: gate.url, bypass: `<-loopback>${local}` },
    // WebRTC would otherwise go around the proxy.
    args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', ...(args ?? [])],
    // Otherwise Playwright ends the whole process on Ctrl+C, before the run is saved.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  })
}
