import { expect, test } from 'vitest'
import { findWrite } from '../src/browser/writes.js'

const ADDRESS = 'https://api.test/graphql'

function send(content: unknown, options: { url?: string; headers?: Record<string, string> } = {}) {
  const body = typeof content === 'string' ? content : JSON.stringify(content)
  const { url = ADDRESS, headers = {} } = options
  return findWrite({ method: 'POST', url, headers, body: Buffer.from(body) }, [])
}

test.each(['GET', 'HEAD', 'OPTIONS'])('%s only reads', (method) => {
  expect(findWrite({ method, url: ADDRESS, headers: {}, body: null }, [])).toBeUndefined()
})

test.each(['POST', 'PUT', 'PATCH', 'DELETE', 'PROPFIND', 'QUERY'])('%s may write', (method) => {
  const write = findWrite({ method, url: `${ADDRESS}?token=S#S`, headers: {}, body: null }, [])
  expect(write).toEqual({ method, address: ADDRESS })
})

test('a header that replaces the method counts, also on a GET', () => {
  const sent = { url: ADDRESS, body: null }
  const headers = { 'x-http-method-override': 'delete' }
  expect(findWrite({ ...sent, method: 'GET', headers }, [])?.method).toBe('GET as DELETE')
  const harmless = { 'x-http-method-override': 'GET' }
  expect(findWrite({ ...sent, method: 'GET', headers: harmless }, [])).toBeUndefined()
})

test.each([
  '{ products { id } }',
  'query { products { id } }',
  'query Products($first: Int = 3, $in: Filter = { a: [{ b: "}" }] }) @cached(for: {s: 1}) { a }',
  '# mutation { a }\nquery Products { a(text: "mutation { b }") }',
  'query A { ...F } fragment F on Product @x { id ... on Book { pages } }',
  'fragment F on Product { id } query A { ...F }',
  '{ a(text: """a "quoted" \\""" } mutation { b } """) }',
  'query A($a: Int) @x { b: c(d: [1, "e"]) @y(z: {}) { ...F @skip(if: $a) ... { g } ... @i { h } } }',
  '{ on fragment query }',
  '{ constructor: __typename toString }',
  '\uFEFFquery mutation { mutation }',
])('a plain query passes: %s', (query) => {
  expect(send({ query })).toBeUndefined()
  expect(send({ query, operationName: 'Products', variables: { a: 1 } })).toBeUndefined()
})

test("a client's own name beside a query changes nothing", () => {
  const extensions = { clientLibrary: { name: '@apollo/client', version: '4.0.0' } }
  expect(send({ query: '{ a }', extensions })).toBeUndefined()
  expect(send({ query: '{ a }', extensions: null })).toBeUndefined()
})

test.each([
  ['mutation AddToCart($id: ID!) { add(id: $id) { id } }', 'mutation', 'AddToCart'],
  ['mutation { add }', 'mutation', undefined],
  ['subscription Orders { orders { id } }', 'subscription', 'Orders'],
  ['query A { a } mutation B { b }', 'several operations', undefined],
  ['query A { a } query B { b }', 'several operations', undefined],
  ['fragment F on Product { id }', 'several operations', undefined],
  ['# only a comment', 'several operations', undefined],
])('%s is a write', (query, kind, operation) => {
  expect(send({ query })).toEqual({ method: 'POST', address: ADDRESS, kind, operation })
})

test.each([
  ['a batch', [{ query: '{ a }' }, { query: '{ b }' }], { kind: 'batch' }],
  [
    'a persisted query',
    { operationName: 'Buy', extensions: { persistedQuery: { version: 1, sha256Hash: 'ab' } } },
    { kind: 'persisted query', operation: 'Buy' },
  ],
  [
    'a query beside a stored one',
    { query: 'query A { a }', extensions: { persistedQuery: { sha256Hash: 'ab' } } },
    { kind: 'persisted query', operation: 'A' },
  ],
  ['a stored document', { documentId: 'ab' }, { kind: 'persisted query' }],
  ['a query beside an id', { query: '{ a }', id: 'ab' }, { kind: 'persisted query' }],
])('%s is a write', (_, content, expected) => {
  expect(send(content)).toEqual({ method: 'POST', address: ADDRESS, ...expected })
})

test.each([
  'query=%7Ba%7D',
  '',
  '{ "query": "{ a }" ',
  '"{ a }"',
  'null',
  { query: 'shoes' },
  { query: 'query { a' },
  { query: 'query { a } }' },
  { query: '{ a ( } )' },
  { query: '{ a } trailing' },
  { query: '{ a(text: "not closed) }' },
  { query: '{ a(text: "two\nlines") }' },
  { query: '{ a } ; mutation { b }' },
  { query: 'type A { a: Int }' },
  { query: '{}' },
  { query: '{ a {} }' },
  { query: '{ title: "blue" }' },
  { query: '{ "title": "blue" }' },
  { query: '{ size: 3 }' },
  { query: '{ sizes: [3] }' },
  { query: '{ on: { a: null }, b: true }' },
  { query: '{ $a }' },
  { query: '{ search("blue shoes") }' },
  { query: '{ search(blue shoes) }' },
  { query: '{ product() }' },
  { query: '{ a @b() }' },
  { query: '{ a($b: 1) }' },
  { query: 'query A() { foo }' },
  { query: 'query A(a: Int) { foo }' },
  { query: 'query A B { a }' },
  { query: 'fragment F { a } { b }' },
  { query: '{ a '.repeat(5000) + '}'.repeat(5000) },
  { query: { a: 1 } },
  { name: 'Ada' },
  [1, 2],
])('a body that is not clearly GraphQL is an ordinary write: %j', (content) => {
  expect(send(content)).toEqual({ method: 'POST', address: ADDRESS })
})

test('a body that is missing or not text is a write', () => {
  const sent = { method: 'POST', url: ADDRESS, headers: {} }
  expect(findWrite({ ...sent, body: null }, [])).toBeDefined()
  const broken = Buffer.concat([Buffer.from('{"query":"{ a }","variables":"'), Buffer.from([0xff])])
  expect(findWrite({ ...sent, body: Buffer.concat([broken, Buffer.from('"}')]) }, [])).toBeDefined()
})

test('an address that can replace the body makes a query a write', () => {
  const url = `${ADDRESS}?query=mutation%7Ba%7D`
  expect(send({ query: '{ a }' }, { url })?.kind).toBe('query that its address can replace')
  expect(send({ query: '{ a }' }, { url: `${ADDRESS}?operation=Products` })).toBeUndefined()
})
