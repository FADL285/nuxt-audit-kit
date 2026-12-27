import { NOISE_FACTOR } from './settings.js'

export interface Window {
  /** Median of the first three readings. */
  start: number
  /** Median of the last three readings minus `start`. */
  growth: number
  /** Theil-Sen slope: the median change per round over every pair of readings. */
  slope: number
  /** The rise over the whole window if memory followed the slope exactly. */
  rise: number
  /** Median absolute deviation of the readings around the slope. */
  noise: number
  /** What growth and rise each have to be above to count. */
  threshold: number
  shape: 'flat' | 'borderline' | 'grown'
}

export function measureWindow(readings: readonly number[], floor: number): Window {
  const start = median(readings.slice(0, 3))
  const growth = median(readings.slice(-3)) - start
  const slope = median(
    readings.flatMap((from, i) => readings.slice(i + 1).map((to, gap) => (to - from) / (gap + 1))),
  )
  const rise = slope * (readings.length - 1)
  const offsets = readings.map((reading, round) => reading - slope * round)
  const centre = median(offsets)
  const noise = median(offsets.map((offset) => Math.abs(offset - centre)))
  const threshold = Math.max(floor, NOISE_FACTOR * noise)

  const passed = [growth, rise].filter((value) => value > threshold).length
  const shape = passed === 2 ? 'grown' : passed === 1 ? 'borderline' : 'flat'
  return { start, growth, slope, rise, noise, threshold, shape }
}

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = sorted.length / 2
  const low = sorted[Math.ceil(middle) - 1] as number
  const high = sorted[Math.floor(middle)] as number
  return (low + high) / 2
}
