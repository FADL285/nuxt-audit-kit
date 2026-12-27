import { chromium } from './chromium.js'
import type { Tool } from './tool.js'

/** Every tool that `doctor` looks for. */
export const tools: readonly Tool[] = [chromium]
