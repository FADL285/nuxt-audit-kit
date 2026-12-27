import { METRICS } from '../growth/settings.js'

const KNOWN: Record<string, { label: string; unit: 'bytes' | 'count' }> = {
  ...METRICS,
  rss: { label: 'RSS, for information only', unit: 'bytes' },
}

const MIB = 1024 ** 2

export interface MetricFormat {
  label: string
  /** Size of one display unit, so axis steps are round numbers in that unit. */
  scale: number
  format(value: number, digits?: number): string
}

export function metricFormat(name: string): MetricFormat {
  const { label, unit } = (Object.hasOwn(KNOWN, name) && KNOWN[name]) || {
    label: name,
    unit: 'count',
  }
  const number = (value: number, digits: number) =>
    value.toLocaleString('en-US', { maximumFractionDigits: digits })
  return unit === 'bytes'
    ? { label, scale: MIB, format: (value, digits = 2) => `${number(value / MIB, digits)} MiB` }
    : { label, scale: 1, format: (value, digits = 1) => number(value, digits) }
}
