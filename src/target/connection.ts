export interface GuardOptions {
  /** Each one as `host:port`, the way the config loader writes it. */
  allowed: string[]
  /** What the guard sees is added here, one `LogEntry` on each line. */
  log: string
  /** The file that loads the guard, so that workers can be made to load it too. */
  preload: string
}

export interface Connection {
  /** `host:port` */
  host: string
  blocked: boolean
}

/** A port the app listens on, or couldn't because another program has it. */
export interface PortUse {
  port: number
  taken: boolean
}

export type LogEntry = Connection | PortUse
