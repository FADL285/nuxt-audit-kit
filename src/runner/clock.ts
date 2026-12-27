const TICK_MS = 1000
const MAX_GAP_MS = 5000

/**
 * Calls `onGap` when the clock moves much further than a short timer should allow, which is what a
 * sleeping laptop looks like from inside. `stop` looks one last time, in case the check ended
 * before the next tick.
 */
export function watchClock(onGap: (seconds: number) => void): { stop(): void } {
  let last = Date.now()
  const look = () => {
    const now = Date.now()
    if (now - last > MAX_GAP_MS) onGap(Math.round((now - last) / 1000))
    last = now
  }
  const timer = setInterval(look, TICK_MS)
  return {
    stop() {
      clearInterval(timer)
      look()
    },
  }
}
