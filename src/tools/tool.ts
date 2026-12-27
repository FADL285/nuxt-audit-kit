/** Something a check needs on the machine besides Node. */
export interface Tool {
  readonly name: string
  /** Really tries the tool, because an installed tool can still fail to start. */
  find(): Promise<Found | Missing>
}

export interface Found {
  found: true
  version: string
}

export interface Missing {
  found: false
  problem: string
  /** What the developer can do: a command to run, or a link. */
  fix: string
  /** Present only when the kit can install the tool itself. Never call it without a yes. */
  install?: () => void
}
