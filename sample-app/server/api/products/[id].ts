import { createError, defineEventHandler, getRouterParam } from 'nuxt/server'

export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const number = Number(id)
  if (!/^\d{4}$/.test(id) || number < 1 || number > PRODUCT_COUNT) {
    throw createError({ statusCode: 404, statusMessage: 'No such product' })
  }
  return {
    title: `Product ${id}`,
    paragraphs: paragraphs(`product ${id}`),
    next: productId((number % PRODUCT_COUNT) + 1),
  }
})
