/**
 * Not after something that looks like a host, with or without a port, where ordinary text goes on, as
 * in `http://localhost:3000 failed in vue@3.5`.
 */
const SPACED_PASSWORD =
  /(?<=\/\/)(?!(?:localhost|\[[\da-f:.]+\]|[\w-]+(?:\.[\w-]+)+)(?::\d{1,5}[\s:,)"'`]|:?[\s,)"'`]))[^\s/?#:]*:[^/?#@\r\n]*@/gi

/**
 * Removes what follows the path of every address in a text, and a password before its host: either
 * may hold a token. An address in quotes can have spaces and more quotes in its query, so there
 * everything goes up to the last quote. That can take some of the message with it.
 *
 * A password with a space in it is only recognised after a name and a colon. It can't always be told
 * from other text, and then too much goes, which is better than showing one. The dots say so. This
 * comes last, so that it can't change what the other steps remove.
 */
export function withoutQueries(text: string): string {
  return text
    .replace(/\/\/[^\s/?#]*@/g, '//')
    .replace(/(["'`])([^\s"'`?#]*)[?#][^\s"'`].*\1/gs, '$1$2$1')
    .replace(/(?<=[^\s"'`])[?#][^\s"'`]\S*/g, '')
    .replace(SPACED_PASSWORD, '…')
}
