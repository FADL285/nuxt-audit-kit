import { describe, expect, test } from 'vitest'
import { judgeWalk, judgeWalks, type SkipReason, type WalkJudgement } from '../src/growth/judge.js'
import { METRICS, type Metric, ROUNDS } from '../src/growth/settings.js'
import type { Result } from '../src/results/result.js'

const MIB = 1024 ** 2
const FIRST_LOOK = ROUNDS.warmUp + ROUNDS.measured
const ALL_ROUNDS = FIRST_LOOK + ROUNDS.confirmation

/** One reading per round. `at` gets the round number, counted from 0 at the start of warm-up. */
function series(rounds: number, at: (round: number) => number): number[] {
  return Array.from({ length: rounds }, (_, round) => at(round))
}

/** Swings evenly around zero, so the noise is about `size`. */
const swing = (round: number, size: number) => (round % 2 ? size : -size)

/** A walk that is flat in warm-up, then follows one 12-reading window or two. */
const nodes = (...windows: number[][]) =>
  judgeWalk({ domNodes: [...Array(ROUNDS.warmUp).fill(5000), ...windows.flat()] })

// DOM nodes have a floor of 100. A steady rise of c per round gives growth 9c and rise 11c.
const steady = (perRound: number) => series(12, (round) => 5000 + perRound * round)
const FLAT = steady(9)
const BORDERLINE = steady(10)
const GROWN = steady(12)

describe('heap readings of a whole walk', () => {
  const cases: [
    name: string,
    first: Result | null,
    final: Result,
    at: (round: number) => number,
  ][] = [
    ['steady growth', null, 'fail', (r) => 50 * MIB + r * MIB],
    [
      'steady growth under small noise',
      null,
      'fail',
      (r) => 50 * MIB + r * MIB + swing(r, 0.2 * MIB),
    ],
    ['no growth', 'pass', 'pass', (r) => 50 * MIB + swing(r, 0.2 * MIB)],
    ['falling memory', 'pass', 'pass', (r) => 90 * MIB - r * MIB],
    ['warm-up growth only', 'pass', 'pass', (r) => (50 + 10 * Math.min(r, 5)) * MIB],
    ['a cache that fills in the first window', null, 'pass', (r) => (50 + Math.min(r, 12)) * MIB],
    [
      'a slow leak behind a filling cache',
      null,
      'fail',
      (r) => (50 + 2 * Math.min(r, 12) + 0.2 * r) * MIB,
    ],
    ['a single jump', null, 'pass', (r) => (r < 11 ? 50 : 55) * MIB],
    ['heavy noise', 'invalid', 'invalid', (r) => 50 * MIB + swing(r, 5 * MIB)],
    [
      'growth hidden by heavy noise',
      'invalid',
      'invalid',
      (r) => (50 + r) * MIB + swing(r, 5 * MIB),
    ],
    ['growth far above heavy noise', null, 'fail', (r) => (50 + 5 * r) * MIB + swing(r, 4 * MIB)],
    ['+10 MiB every 4 rounds', null, 'fail', (r) => (50 + 10 * Math.floor(r / 4)) * MIB],
    ['+20 MiB every 4 rounds', null, 'fail', (r) => (50 + 20 * Math.floor(r / 4)) * MIB],
    ['+20 MiB every 6 rounds', null, 'fail', (r) => (50 + 20 * Math.floor(r / 6)) * MIB],
    ['growth that speeds up', null, 'fail', (r) => (50 + 1.2 ** r) * MIB],
    ['a single 20 MiB jump', null, 'invalid', (r) => (r < 11 ? 50 : 70) * MIB],
    ['a single 40 MiB jump', null, 'invalid', (r) => (r < 11 ? 50 : 90) * MIB],
    ['a 60 MiB cache that fills', null, 'invalid', (r) => (50 + 5 * Math.min(r, 12)) * MIB],
  ]

  test.each(cases)('%s: %s, then %s', (_, first, final, at) => {
    expect(judgeWalk({ jsHeap: series(FIRST_LOOK, at) }).result).toBe(first)
    expect(judgeWalk({ jsHeap: series(ALL_ROUNDS, at) }).result).toBe(final)
  })

  test('noise in the confirmation window alone is invalid', () => {
    const at = (r: number) => (50 + r) * MIB + (r < FIRST_LOOK ? 0 : swing(r, 5 * MIB))
    expect(judgeWalk({ jsHeap: series(ALL_ROUNDS, at) }).result).toBe('invalid')
  })
})

describe('windows', () => {
  test.each([
    ['flat', FLAT, 5009, 81, 99],
    ['borderline', BORDERLINE, 5010, 90, 110],
    ['grown', GROWN, 5012, 108, 132],
  ] as const)('%s, with the numbers behind it', (shape, readings, start, growth, rise) => {
    expect(nodes([...readings]).metrics.domNodes?.measured).toEqual({
      start,
      growth,
      rise,
      slope: rise / 11,
      noise: 0,
      threshold: 100,
      shape,
    })
  })

  test('noise raises the threshold above the floor', () => {
    const noisy = nodes(series(12, (r) => 5000 + swing(r, 50))).metrics.domNodes?.measured
    expect(noisy?.noise).toBeGreaterThan(40)
    expect(noisy?.threshold).toBe(4 * (noisy?.noise ?? 0))
  })

  test('growth exactly on the threshold is not growth', () => {
    const upTo = (last: number) => [0, 0, 0, 10, 25, 40, 55, 70, 85, last, last, last]
    expect(nodes(upTo(100)).metrics.domNodes?.measured).toMatchObject({
      growth: 100,
      threshold: 100,
      shape: 'borderline',
    })
    expect(nodes(upTo(101)).metrics.domNodes?.measured?.shape).toBe('grown')
  })

  test.each([
    ['flat', 'grown', FLAT, GROWN, 'pass'],
    ['borderline', 'flat', BORDERLINE, FLAT, 'pass'],
    ['borderline', 'borderline', BORDERLINE, BORDERLINE, 'warn'],
    ['borderline', 'grown', BORDERLINE, GROWN, 'warn'],
    ['grown', 'flat', GROWN, FLAT, 'pass'],
    ['grown', 'borderline', GROWN, BORDERLINE, 'warn'],
    ['grown', 'grown', GROWN, GROWN, 'fail'],
  ] as const)('%s, then %s', (first, second, a, b, result) => {
    const walk = nodes([...a], [...b])
    expect(walk.metrics.domNodes?.measured?.shape).toBe(first)
    expect(walk.metrics.domNodes?.confirmation?.shape).toBe(second)
    expect(walk.result).toBe(result)
  })
})

describe('readings that cannot be trusted', () => {
  const good = series(FIRST_LOOK, () => 5000)

  test.each([null, undefined, Number.NaN, Number.POSITIVE_INFINITY, -1, '5000'])(
    '%s is not a reading, even in warm-up',
    (bad) => {
      for (const round of [0, FIRST_LOOK - 1]) {
        const walk = judgeWalk({ domNodes: good.with(round, bad as number) })
        expect(walk.result).toBe('invalid')
        expect(walk.reason).toContain(METRICS.domNodes.label)
      }
    },
  )

  test.each([0, 1, FIRST_LOOK - 1, FIRST_LOOK + 1, ALL_ROUNDS - 1, ALL_ROUNDS + 1])(
    '%i rounds do not fill the windows',
    (rounds) => {
      expect(judgeWalk({ domNodes: series(rounds, () => 5000) }).result).toBe('invalid')
    },
  )

  test('confirmation readings that were never written', () => {
    const readings = series(FIRST_LOOK, (r) => 5000 + 50 * r)
    readings.length = ALL_ROUNDS
    expect(judgeWalk({ domNodes: readings }).result).toBe('invalid')
  })

  test('no metrics at all', () => {
    expect(judgeWalk({}).result).toBe('invalid')
  })

  test('one metric lost its confirmation readings', () => {
    const walk = judgeWalk({ domNodes: series(ALL_ROUNDS, () => 5000), eventListeners: good })
    expect(walk.result).toBe('invalid')
    expect(walk.reason).toContain(METRICS.eventListeners.label)
  })
})

describe('several metrics', () => {
  const flat = (rounds: number) => series(rounds, () => 5000)
  const leak = (rounds: number) => series(rounds, (r) => 5000 + 50 * r)
  const noisy = (rounds: number) => series(rounds, (r) => 5000 + swing(r, 1000))

  test('one metric that may be growing asks for confirmation', () => {
    const walk = judgeWalk({ domNodes: flat(FIRST_LOOK), eventListeners: leak(FIRST_LOOK) })
    expect(walk.result).toBeNull()
    expect(walk.metrics.domNodes?.result).toBe('pass')
  })

  test('the worst metric decides, and the reason names it', () => {
    const walk = judgeWalk({ domNodes: flat(ALL_ROUNDS), eventListeners: leak(ALL_ROUNDS) })
    expect(walk.result).toBe('fail')
    expect(walk.reason).toContain(METRICS.eventListeners.label)
    expect(walk.reason).not.toContain(METRICS.domNodes.label)
  })

  test('a noisy metric does not hide a leak in another one', () => {
    const at = (rounds: number) =>
      judgeWalk({ domNodes: leak(rounds), eventListeners: noisy(rounds) })
    expect(at(FIRST_LOOK).metrics.eventListeners?.result).toBe('invalid')
    expect(at(FIRST_LOOK).result).toBeNull()
    expect(at(ALL_ROUNDS).result).toBe('fail')
  })

  test.each([
    ['flat', () => 5000],
    ['borderline', (r: number) => 5000 + 10 * r],
  ])('a noisy metric beside a %s one is invalid at once', (_, at) => {
    const walk = judgeWalk({ domNodes: series(FIRST_LOOK, at), eventListeners: noisy(FIRST_LOOK) })
    expect(walk.result).toBe('invalid')
  })

  test('a lost reading spoils the walk even beside a leak', () => {
    const readings = { domNodes: leak(ALL_ROUNDS), eventListeners: [...flat(ALL_ROUNDS - 1), null] }
    expect(judgeWalk(readings).result).toBe('invalid')
  })
})

type Came = WalkJudgement | { skipped: SkipReason }

describe('the walks of a check', () => {
  const judge = (repeat: Came, fresh: Came) =>
    judgeWalks([
      { name: 'repeat', title: 'Repeat walk', ...repeat },
      { name: 'fresh', title: 'Fresh walk', ...fresh },
    ])
  const walk = (result: Result | null): WalkJudgement => ({ result, reason: 'why.', metrics: {} })

  // Worst first: fail, invalid, warn, pass.
  test.each([
    ['pass', 'pass', 'pass'],
    ['pass', 'warn', 'warn'],
    ['pass', 'fail', 'fail'],
    ['warn', 'invalid', 'invalid'],
    ['invalid', 'fail', 'fail'],
    ['fail', 'warn', 'fail'],
  ] as const)('repeat %s and fresh %s give %s', (repeat, fresh, result) => {
    expect(judge(walk(repeat), walk(fresh)).result).toBe(result)
    expect(judge(walk(fresh), walk(repeat)).result).toBe(result)
  })

  test.each([
    ['pass', 'warn'],
    ['warn', 'warn'],
    ['invalid', 'invalid'],
    ['fail', 'fail'],
  ] as const)('repeat %s without enough fresh pages gives %s', (repeat, result) => {
    const check = judge(walk(repeat), { skipped: 'not-measured' })
    expect(check.result).toBe(result)
    expect(check.reason).toContain('Fresh walk: not measured')
  })

  test.each(['pass', 'warn', 'invalid', 'fail'] as const)(
    'repeat %s stands when the app has no fresh pages',
    (repeat) => {
      const check = judge(walk(repeat), { skipped: 'none' })
      expect(check.result).toBe(repeat)
      expect(check.reason).toContain('Fresh walk: skipped')
    },
  )

  test('any walk can decide, and each one says why', () => {
    const named = (title: string, result: Result) => ({ name: title, title, ...walk(result) })
    const walks = [named('Menu', 'pass'), named('Filter', 'fail'), named('Scroll', 'invalid')]
    expect(judgeWalks(walks)).toEqual({
      result: 'fail',
      reason: 'Menu: why. Filter: why. Scroll: why.',
    })
    expect(judgeWalks(walks.toSpliced(1, 1)).result).toBe('invalid')
  })

  test('a walk stopped before its confirmation window is invalid', () => {
    expect(judge(walk(null), walk('pass')).result).toBe('invalid')
    expect(judge(walk('pass'), walk(null)).result).toBe('invalid')
  })
})

test.each(Object.keys(METRICS) as Metric[])(
  '%s: same readings, same answer, input untouched',
  (metric) => {
    const readings = Object.freeze(
      series(ALL_ROUNDS, (r) => 9 * MIB + METRICS[metric].floor * (0.3 * r + swing(r, 0.1))),
    )
    const first = judgeWalk({ [metric]: readings })
    expect(first.result).toBe('fail')
    expect(judgeWalk({ [metric]: readings })).toEqual(first)
  },
)
