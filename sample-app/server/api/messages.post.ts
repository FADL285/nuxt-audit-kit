import { defineEventHandler } from 'nuxt/server'

let count = 0

/** Counts the messages and keeps nothing else, so that a write shows without costing memory. */
export default defineEventHandler(() => {
  count++
  return { id: count }
})
