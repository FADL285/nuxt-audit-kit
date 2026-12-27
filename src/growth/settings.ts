/**
 * Proven on the sample app and frozen, as docs/proof.md shows. Every number the growth rule depends
 * on lives in this file. After a change to one of them, that proof has to be measured again.
 */

/** Rounds per walk, with one reading at the end of each. */
export const ROUNDS = { warmUp: 5, measured: 12, confirmation: 12 }

/** A rise has to be more than this many times the noise to count as growth. */
export const NOISE_FACTOR = 4

/**
 * `floor` is the smallest rise over one window worth reporting. Noise above `noiseCeiling` could
 * hide a real leak, so the metric is `invalid` unless both windows grew. Both use the metric's own
 * unit.
 */
export const METRICS = {
  jsHeap: {
    label: 'JavaScript heap',
    unit: 'bytes',
    floor: 1024 ** 2,
    noiseCeiling: 2 * 1024 ** 2,
  },
  external: {
    label: 'External memory',
    unit: 'bytes',
    floor: 1024 ** 2,
    noiseCeiling: 2 * 1024 ** 2,
  },
  domNodes: { label: 'DOM node count', unit: 'count', floor: 100, noiseCeiling: 200 },
  eventListeners: { label: 'Event listener count', unit: 'count', floor: 20, noiseCeiling: 40 },
} as const

export type Metric = keyof typeof METRICS
