export interface NuxtErrors {
  errorPage: boolean
  /** The statuses of failed data requests, by Nuxt's key. */
  dataErrors: Record<string, number>
}

/**
 * What went wrong on a page, from the data that Nuxt writes into it. The status can hide it.
 * Nothing when that data can't be read, as with `experimental.renderJsonPayloads: false`.
 */
export function readNuxtErrors(html: string): NuxtErrors | undefined {
  const [, json] = /<script[^>]*\bid="__NUXT_DATA__"[^>]*>(.*?)<\/script>/s.exec(html) ?? []
  if (json === undefined) return undefined
  try {
    const values = JSON.parse(json)
    const { error, _errors } = Object(unpack(values, 0))
    const failed = Object.entries(Object(unpack(values, _errors)))
      .map(([key, position]) => [key, unpack(values, position)] as const)
      .filter(([, failure]) => failure !== undefined && failure !== null)
    return {
      errorPage: (unpack(values, error) ?? null) !== null,
      // An error that Nuxt didn't make has no status, and counts as the server's fault.
      dataErrors: Object.fromEntries(
        failed.map(([key, failure]) => {
          const { statusCode, status } = failure as Record<string, unknown>
          return [key, Number(unpack(values, statusCode ?? status)) || 500]
        }),
      ),
    }
  } catch {
    return undefined
  }
}

/**
 * Reads one value of Nuxt's page data. It is a flat list in which objects hold the positions of
 * their values, and a value with a type is written as in `["ShallowReactive", 1]`.
 */
function unpack(values: readonly unknown[], position: unknown): unknown {
  // Undefined and a few other values have a negative position.
  const value = values[Number(position)]
  if (!Array.isArray(value) || typeof value[0] !== 'string') return value
  const [type, ...rest] = value
  if (type !== 'null') return unpack(values, rest[0])
  // An object without a prototype: its keys and positions follow each other.
  return Object.fromEntries(
    rest.flatMap((key, i) => (i % 2 === 0 ? [[key, rest[i + 1]] as const] : [])),
  )
}
