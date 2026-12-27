import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { reportPage } from './page.js'

/** Makes `report.html` from the two saved files and nothing else. Returns its path. */
export function writeReport(folder: string): string {
  const read = (name: string) => JSON.parse(readFileSync(join(folder, name), 'utf8'))
  const path = join(folder, 'report.html')
  writeFileSync(path, reportPage(folder, read('run.json'), read('summary.json')))
  return path
}
