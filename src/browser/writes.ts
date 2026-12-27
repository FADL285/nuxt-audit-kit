import { cleanAddress } from '../runner/hide-env-values.js'
import { readOperations } from './graphql.js'

/** A request that may change data. */
export interface Write {
  /** Such as `POST`, or `WebSocket`. */
  method: string
  /** Without its query, which may hold a token, and without secret values. */
  address: string
  /** The name of the GraphQL operation, when the body says it. */
  operation?: string
  /** What kind of GraphQL request it is, such as `mutation`. */
  kind?: string
}

export interface SentRequest {
  method: string
  url: string
  headers: Readonly<Record<string, string | string[] | undefined>>
  /** `null` when it can't be read. */
  body: Buffer | null
}

const READS = ['GET', 'HEAD', 'OPTIONS']
/** Some servers let these replace the method. */
const OVERRIDES = ['x-http-method-override', 'x-http-method', 'x-method-override']
/** Some servers take these from the address, and then ignore the body. */
const GRAPHQL_FIELDS = ['query', 'extensions', 'id', 'documentId', 'doc_id']
const PLAIN_FIELDS = ['query', 'operationName', 'variables', 'extensions']

/**
 * Returns nothing only for a request that clearly reads. `secrets` are the names of the variables
 * whose values are hidden in the address.
 */
export function findWrite(
  { method, url, headers, body }: SentRequest,
  secrets: readonly string[],
): Write | undefined {
  const { searchParams } = new URL(url)
  const address = cleanAddress(url, secrets)
  const override = OVERRIDES.flatMap((name) => headers[name])
    .map((value) => value?.trim().toUpperCase())
    .find((value) => value && !READS.includes(value))
  if (override) return { method: `${method} as ${override.slice(0, 20)}`, address }
  if (READS.includes(method)) return undefined

  const write = { method, address }
  if (method !== 'POST') return write
  const graphql = readGraphql(body)
  if (!graphql) return write
  const { kind, operation } = graphql
  const isPlain = !GRAPHQL_FIELDS.some((name) => searchParams.has(name))
  if (kind === 'query' && isPlain) return undefined
  const shown = kind === 'query' ? 'query that its address can replace' : kind
  return { ...write, kind: shown, ...(operation && { operation }) }
}

/** Only `query` means one plain query, with nothing that could make the server run something else. */
function readGraphql(body: Buffer | null): { kind: string; operation?: string } | undefined {
  const content = parse(body)
  if (Array.isArray(content)) {
    return content.some(isGraphql) ? { kind: 'batch' } : undefined
  }
  if (!isGraphql(content)) return undefined

  const { query, operationName, extensions } = content
  const named =
    typeof operationName === 'string' && /^\w{1,100}$/.test(operationName)
      ? { operation: operationName }
      : {}
  if (typeof query !== 'string') return { kind: 'persisted query', ...named }
  const operations = readOperations(query)
  if (!operations) return undefined
  const [only] = operations
  if (operations.length !== 1 || !only) return { kind: 'several operations', ...named }
  const { type: kind, name: operation } = only
  if (kind === 'query' && !(Object.keys(content).every(isPlainField) && hasNoEffect(extensions))) {
    return { kind: 'persisted query', ...(operation ? { operation } : named) }
  }
  return { kind, ...(operation && { operation }) }
}

function parse(body: Buffer | null): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body ?? undefined))
  } catch {
    return undefined
  }
}

function isGraphql(content: unknown): content is Record<string, unknown> {
  if (typeof content !== 'object' || content === null) return false
  const { query, extensions, documentId } = content as Record<string, unknown>
  if (typeof query === 'string' || typeof documentId === 'string') return true
  return typeof extensions === 'object' && extensions !== null && 'persistedQuery' in extensions
}

const isPlainField = (name: string) => PLAIN_FIELDS.includes(name)

/** Apollo's client names itself here. Anything else could point to a stored operation. */
function hasNoEffect(extensions: unknown): boolean {
  if (extensions === undefined || extensions === null) return true
  return (
    typeof extensions === 'object' &&
    Object.keys(extensions).every((name) => name === 'clientLibrary')
  )
}
