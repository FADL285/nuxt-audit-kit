/**
 * Exits even if a check that didn't stop when asked still holds something open. Output to a pipe is
 * written in the background on Linux and macOS, so this waits for it first.
 */
export async function exitWhenWritten(code: number): Promise<never> {
  const written = [process.stdout, process.stderr].map(
    (stream) =>
      new Promise<void>((resolve) => {
        // The reader may have gone, as with `| head`. That doesn't change the result.
        stream.on('error', () => resolve())
        stream.write('', () => resolve())
      }),
  )
  await Promise.all(written)
  process.exit(code)
}
