/** What the growth rule can't see, for the `limits` of every check that uses it. */
export const GROWTH_LIMITS: readonly string[] = [
  "A cache that isn't full by the end of the confirmation rounds looks the same as a leak.",
  "A leak smaller than the noise of the readings isn't seen.",
  'Only the pages in the config were visited. A leak behind a click, a form or a login stays hidden.',
]
