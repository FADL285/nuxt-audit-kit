// Writes the config's JSON Schema for editors. Run it with `npm run schema`.
import { writeFileSync } from 'node:fs'
import { configJsonSchema } from '../dist/config/schema.js'

const file = new URL('../config.schema.json', import.meta.url)
writeFileSync(file, `${JSON.stringify(configJsonSchema(), null, 2)}\n`)
