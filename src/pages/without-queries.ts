/**
 * A password before a host, with the name in front of it. A password with a space in it is only
 * recognised after a name and a colon, and it can't be told from other text: in
 * `http://localhost:3000 refused me@a.test` it takes too much, which is better than showing one.
 */
export const PASSWORD = /(?<=\/\/)(?:[^\s/?#]*|[^\s/?#:]*:[^/?#@\r\n]*)@/g

/** What stands in for a password. The dots say that the host may not be the one that was there. */
export function withoutPassword(found: string): string {
  return /\s/.test(found) ? '…' : ''
}

/**
 * Removes what follows the path of every address in a text, and a password before its host: either
 * may hold a token. An address in quotes can have spaces and more quotes in its query, so there
 * everything goes up to the last quote. That can take some of the message with it.
 */
export function withoutQueries(text: string): string {
  return text
    .replace(PASSWORD, withoutPassword)
    .replace(/(["'`])([^\s"'`?#]*)[?#][^\s"'`].*\1/gs, '$1$2$1')
    .replace(/(?<=[^\s"'`])[?#][^\s"'`]\S*/g, '')
}
