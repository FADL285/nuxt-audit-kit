#!/usr/bin/env node
import { checks } from './checks/index.js'
import { exitWhenWritten } from './exit.js'
import { main } from './main.js'
import { tools } from './tools/index.js'

await exitWhenWritten(await main(process.argv.slice(2), checks, tools))
