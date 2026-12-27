import { loadConfig } from '../config/load.js'
import { oneConfigPath, readPaths } from './arguments.js'
import type { Command } from './command.js'

export const validateCommand: Command = {
  name: 'validate',
  usage: '<config>',
  summary: 'Look for mistakes in a config, without starting anything',
  async run(args) {
    const file = oneConfigPath(readPaths(args).paths)
    loadConfig(file)
    console.log(`${file} is valid.`)
    return 0
  },
}
