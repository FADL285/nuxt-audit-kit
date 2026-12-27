export interface Operation {
  type: 'query' | 'mutation' | 'subscription'
  name: string | undefined
}

const IGNORED = /[\s,\uFEFF]+|#[^\n\r]*/y
const TOKEN =
  /"""(?:\\"""|[\s\S])*?"""|"(?!"")(?:\\.|[^"\\\n\r])*"|\.\.\.|[!$&()[\]{}:=@|]|[_A-Za-z]\w*|-?\d[\w.+-]*/y
const CLOSING = new Map([
  ['{', '}'],
  ['(', ')'],
  ['[', ']'],
])
const OPERATIONS = ['query', 'mutation', 'subscription']

/**
 * The operations in a GraphQL document. Returns nothing for a text that it can't follow to its end,
 * so that a doubtful one is never taken for a query. It doesn't check what is inside a selection.
 */
export function readOperations(document: string): Operation[] | undefined {
  const tokens = tokenize(document)
  if (!tokens) return undefined
  const operations: Operation[] = []
  for (let next = 0; next < tokens.length; ) {
    const type = tokens[next] === '{' ? 'query' : (tokens[next++] ?? '')
    if (type !== 'fragment' && !OPERATIONS.includes(type)) return undefined
    const first = tokens[next] ?? ''
    const name = /^\w/.test(first) ? first : undefined
    // Variables and directives can hold braces too, but only inside their own brackets.
    while (tokens[next] !== '{') {
      const end = endOfGroup(tokens, next)
      if (end === undefined) return undefined
      next = end
    }
    const end = endOfGroup(tokens, next)
    if (end === undefined) return undefined
    next = end
    if (type !== 'fragment') operations.push({ type: type as Operation['type'], name })
  }
  return operations
}

function tokenize(text: string): string[] | undefined {
  const tokens: string[] = []
  for (let at = 0; at < text.length; ) {
    IGNORED.lastIndex = at
    if (IGNORED.test(text)) {
      at = IGNORED.lastIndex
      continue
    }
    TOKEN.lastIndex = at
    const [token] = TOKEN.exec(text) ?? []
    if (token === undefined) return undefined
    tokens.push(token)
    at += token.length
  }
  return tokens
}

/** The place after one token, or after everything in brackets when it opens some. */
function endOfGroup(tokens: readonly string[], start: number): number | undefined {
  const open: string[] = []
  for (let at = start; at < tokens.length; at++) {
    const token = tokens[at] ?? ''
    const closing = CLOSING.get(token)
    if (closing) open.push(closing)
    else if (/^[)\]}]$/.test(token) && open.pop() !== token) return undefined
    if (open.length === 0) return at + 1
  }
  return undefined
}
