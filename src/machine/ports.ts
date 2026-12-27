import { connect } from 'node:net'

const TIMEOUT_MS = 500

/** The ports that something on this machine is listening on. */
export async function busyPorts(ports: readonly number[]): Promise<number[]> {
  const busy = await Promise.all(
    ports.map(async (port) => {
      const answers = await Promise.all([accepts(port, '127.0.0.1'), accepts(port, '::1')])
      return answers.includes(true)
    }),
  )
  return ports.filter((_, index) => busy[index])
}

/** Connects instead of listening, because macOS lets two programs share a port. */
function accepts(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host, timeout: TIMEOUT_MS })
    const finish = (answer: boolean) => {
      socket.destroy()
      resolve(answer)
    }
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}
