/**
 * Removes what follows the path of every address in a text, and a password before its host: either
 * may hold a token. An address in quotes can have spaces and more quotes in its query, so there
 * everything goes up to the last quote. That can take some of the message with it.
 *
 * A password with a space in it is only recognised after a name and a colon. It can't be told from
 * other text: in `http://localhost:3000 refused me@a.test` too much goes, which is better than showing
 * one, and the dots say so. This comes last, so that it can't change what the other steps remove.
 */
export function withoutQueries(text: string): string {
  return text
    .replace(/\/\/[^\s/?#]*@/g, '//')
    .replace(/(["'`])([^\s"'`?#]*)[?#][^\s"'`].*\1/gs, '$1$2$1')
    .replace(/(?<=[^\s"'`])[?#][^\s"'`]\S*/g, '')
    .replace(/(?<=\/\/)[^\s/?#:]*:[^/?#@\r\n]*@/g, '…')
}
