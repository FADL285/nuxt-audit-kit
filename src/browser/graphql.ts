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

/** Deeper than any real query, and far from what the reader itself can take. */
const DEEPEST_SELECTION = 200

/**
 * The operations in a GraphQL document. Returns nothing for a text that isn't one, so that a
 * doubtful one is never taken for a query. Of arguments, only the start and the brackets are checked.
 */
export function readOperations(document: string): Operation[] | undefined {
  const tokens = tokenize(document)
  if (!tokens) return undefined
  try {
    return new Reader(tokens).operations()
  } catch (error) {
    if (error instanceof NotGraphql) return undefined
    throw error
  }
}

class NotGraphql extends Error {}

/** Follows the grammar at https://spec.graphql.org/. Each method reads one part and moves past it. */
class Reader {
  readonly #tokens: readonly string[]
  #next = 0

  constructor(tokens: readonly string[]) {
    this.#tokens = tokens
  }

  operations(): Operation[] {
    const found: Operation[] = []
    while (this.#next < this.#tokens.length) {
      if (this.#peek() === '{') {
        found.push({ type: 'query', name: undefined })
      } else {
        const type = this.#name()
        if (type === 'fragment') {
          this.#name()
          if (this.#name() !== 'on') throw new NotGraphql()
          this.#name()
        } else if (OPERATIONS.includes(type)) {
          const name = this.#isName() ? this.#name() : undefined
          found.push({ type: type as Operation['type'], name })
          this.#arguments('$')
        } else {
          throw new NotGraphql()
        }
        this.#directives()
      }
      this.#selection(1)
    }
    return found
  }

  #selection(depth: number): void {
    if (depth > DEEPEST_SELECTION || !this.#take('{')) throw new NotGraphql()
    do {
      if (this.#take('...')) this.#spread(depth)
      else this.#field(depth)
    } while (!this.#take('}'))
  }

  #field(depth: number): void {
    this.#name()
    if (this.#take(':')) this.#name()
    this.#arguments()
    this.#directives()
    if (this.#peek() === '{') this.#selection(depth + 1)
  }

  #spread(depth: number): void {
    const isNamed = this.#isName() && this.#peek() !== 'on'
    if (isNamed || this.#take('on')) this.#name()
    this.#directives()
    if (!isNamed) this.#selection(depth + 1)
  }

  #directives(): void {
    while (this.#take('@')) {
      this.#name()
      this.#arguments()
    }
  }

  /** The variables of an operation start with `$`. After the first name, only brackets have to fit. */
  #arguments(sign: '$' | '' = ''): void {
    if (this.#peek() !== '(') return
    const [, ...start] = this.#tokens.slice(this.#next, this.#next + (sign ? 4 : 3))
    if (!/^[_A-Za-z]\w*:$/.test(start.join('').slice(sign.length)) || (sign && start[0] !== sign)) {
      throw new NotGraphql()
    }
    const open: string[] = []
    do {
      const token = this.#tokens[this.#next++]
      if (token === undefined) throw new NotGraphql()
      const closing = CLOSING.get(token)
      if (closing) open.push(closing)
      else if (/^[)\]}]$/.test(token) && open.pop() !== token) throw new NotGraphql()
    } while (open.length > 0)
  }

  #name(): string {
    if (!this.#isName()) throw new NotGraphql()
    return this.#tokens[this.#next++] ?? ''
  }

  #isName(): boolean {
    return /^[_A-Za-z]/.test(this.#peek() ?? '')
  }

  #peek(): string | undefined {
    return this.#tokens[this.#next]
  }

  #take(token: string): boolean {
    if (this.#peek() !== token) return false
    this.#next++
    return true
  }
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
