export interface Command {
  readonly name: string
  /** What follows the name in the help, such as `<config>`. */
  readonly usage: string
  readonly summary: string
  /** Gets the arguments after the command's name, and returns the exit code. */
  run(args: string[]): Promise<number>
}

/** A mistake in how the command was called. */
export class UsageError extends Error {}
