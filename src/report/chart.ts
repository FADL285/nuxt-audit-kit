import type { Reading } from '../checks/check.js'
import type { MetricJudgement } from '../growth/judge.js'
import { type Html, html } from './html.js'
import type { MetricFormat } from './metrics.js'

export const PHASES = {
  'warm-up': 'Warm-up',
  measured: 'Measured',
  confirmation: 'Confirmation',
} as const

type Phase = Reading['phase']

const HEIGHT = 258
const TOP = 52
const BOTTOM = 232

/**
 * One metric of one walk. Positions across are percentages, so the chart fits any width while its
 * text keeps its size, and it needs no script to appear.
 */
export function chart(
  title: string,
  readings: readonly Reading[],
  metric: string,
  { scale, format }: MetricFormat,
  judgement: MetricJudgement | undefined,
): Html {
  const points = readings.map(({ round, phase, values }) => ({
    round,
    phase,
    value: values[metric] ?? null,
  }))
  const rounds = Math.max(...points.map(({ round }) => round))
  const bands = (Object.keys(PHASES) as Phase[]).flatMap((phase) => {
    const own = points.filter((point) => point.phase === phase).map(({ round }) => round)
    return own.length > 0 ? [{ phase, first: Math.min(...own), last: Math.max(...own) }] : []
  })
  // Growth counts only when a window ends above its start plus the threshold.
  const lines = bands.flatMap((band) => {
    const window =
      band.phase === 'measured'
        ? judgement?.measured
        : band.phase === 'confirmation'
          ? judgement?.confirmation
          : undefined
    return window ? [{ ...band, limit: window.start + window.threshold, shape: window.shape }] : []
  })

  const present = points.flatMap(({ value }) => (value === null ? [] : [value]))
  const axis = axisFor([...present, ...lines.map(({ limit }) => limit)], scale)
  const x = (round: number) => `${(((round - 0.5) / rounds) * 100).toFixed(2)}%`
  const edge = (round: number) => `${((round / rounds) * 100).toFixed(2)}%`
  const width = (from: number, to: number) => `${(((to - from) / rounds) * 100).toFixed(2)}%`
  const y = (value: number) =>
    (BOTTOM - ((value - axis.low) / (axis.high - axis.low)) * (BOTTOM - TOP)).toFixed(1)
  const roundLabels = [...new Set([...bands.map(({ first }) => first), rounds])]

  return html`<div class="chart">
<svg class="scale" height="${HEIGHT}" aria-hidden="true">${axis.ticks.map(
    (tick) =>
      html`<text x="100%" y="${y(tick)}" dx="-8" dy="4" text-anchor="end">${format(tick, axis.digits)}</text>`,
  )}</svg>
<svg class="plot" height="${HEIGHT}" role="img" tabindex="0" aria-label="${title}. Use the left and right arrow keys to read each round.">
${bands.map(
  ({ phase, first, last }) => html`<g class="band ${phase}">
<rect x="${edge(first - 1)}" y="0" width="${width(first - 1, last)}" height="${BOTTOM}"/>
<text x="${edge(first - 1)}" dx="4" y="14">${PHASES[phase]}</text></g>`,
)}
${axis.ticks.map((tick) => html`<line class="grid" x1="0" x2="100%" y1="${y(tick)}" y2="${y(tick)}"/>`)}
${lines.map(
  ({ first, last, limit, shape }) => html`<g class="limit">
<line x1="${edge(first - 1)}" x2="${edge(last)}" y1="${y(limit)}" y2="${y(limit)}"/>
${
  // Readings that grew end above the line and the others stay below it, so this side is free.
  shape === 'grown'
    ? html`<text x="${edge(last)}" dx="-4" y="${y(limit)}" dy="14" text-anchor="end">Threshold</text>`
    : html`<text x="${edge(first - 1)}" dx="4" y="${y(limit)}" dy="-5">Threshold</text>`
}</g>`,
)}
${points.slice(1).map((point, i) => {
  const before = points[i]
  if (!before || before.value === null || point.value === null) return ''
  return html`<line class="data" x1="${x(before.round)}" y1="${y(before.value)}" x2="${x(point.round)}" y2="${y(point.value)}"/>`
})}
${points.map(({ value, round, phase }) =>
  value === null
    ? html`<text class="missing" x="${x(round)}" y="${BOTTOM - 6}" text-anchor="middle">×</text>`
    : html`<circle class="${phase}" cx="${x(round)}" cy="${y(value)}" r="3.5"/>`,
)}
${roundLabels.map(
  (round) =>
    html`<text class="round" x="${x(round)}" y="${HEIGHT - 6}" text-anchor="middle">${round}</text>`,
)}
${points.map(
  ({ value, round, phase }) =>
    html`<rect class="hit" x="${edge(round - 1)}" y="0" width="${width(0, 1)}" height="${BOTTOM}" data-says="Round ${round}, ${PHASES[phase].toLowerCase()}: ${value === null ? 'missing' : format(value)}"/>`,
)}
</svg>
<p class="readout" aria-live="polite">Rounds. Point at one, or use the arrow keys, to read it.</p></div>`
}

/** Four or so round steps that hold every value. The scale doesn't start at zero. */
function axisFor(values: readonly number[], scale: number) {
  const shown = values.map((value) => value / scale)
  const min = shown.length > 0 ? Math.min(...shown) : 0
  const max = shown.length > 0 ? Math.max(...shown) : 1
  const rough = (max - min || Math.abs(max) / 10 || 1) / 3
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = ([1, 2, 5, 10].find((size) => size * power >= rough) ?? 10) * power
  const first = Math.floor(min / step)
  const last = Math.max(Math.ceil(max / step), first + 1)
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step * scale)
  return {
    ticks,
    low: first * step * scale,
    high: last * step * scale,
    digits: Math.max(0, -Math.floor(Math.log10(step))),
  }
}
