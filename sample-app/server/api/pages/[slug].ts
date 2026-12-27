import { createError, defineEventHandler, getRouterParam, useRuntimeConfig } from 'nuxt/server'

export default defineEventHandler((event) => {
  const slug = getRouterParam(event, 'slug') ?? ''
  if (!FIXED_PAGES.includes(slug)) {
    throw createError({ statusCode: 404, statusMessage: 'No such page' })
  }
  // Broken mode, 1 of 3: a server error.
  if (useRuntimeConfig().public.sampleMode === 'broken' && slug === 'about') {
    throw createError({ statusCode: 500, statusMessage: 'Planted server error' })
  }
  return { title: slug, paragraphs: paragraphs(slug) }
})
