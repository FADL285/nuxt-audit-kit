/**
 * Removes what follows the path of every address in a text, and a password before its host: either
 * may hold a token. An address in quotes can have spaces and more quotes in its query, so there
 * everything goes up to the last quote. That can take some of the message with it.
 */
export function withoutQueries(text: string): string {
  return text
    .replace(/\/\/[^\s/?#@]*@/g, '//')
    .replace(/(["'`])([^\s"'`?#]*)[?#][^\s"'`].*\1/gs, '$1$2$1')
    .replace(/(?<=[^\s"'`])[?#][^\s"'`]\S*/g, '')
}
