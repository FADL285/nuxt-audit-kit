export const PRODUCT_COUNT = 2000

export const FIXED_PAGES = ['about', 'shipping', 'contact', 'faq']

/** Products are numbered 0001 to 2000. The fixed width keeps their pages the same size. */
export function productId(number: number) {
  return String(number).padStart(4, '0')
}

export function paragraphs(subject: string) {
  return Array.from(
    { length: 20 },
    (_, index) =>
      `Paragraph ${index + 1} about ${subject}. It is made up, so that the page has some content.`,
  )
}
