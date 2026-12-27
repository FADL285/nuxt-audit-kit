import { defineEventHandler, getQuery } from 'nuxt/server'

/** The next 20 items of a list that never ends. */
export default defineEventHandler((event) => {
  const from = Number(getQuery(event).from) || 0
  return Array.from({ length: 20 }, (_, index) => `Item ${from + index + 1}`)
})
