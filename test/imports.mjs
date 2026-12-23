import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const files = [
  'lib/index.js',
  'lib/util.js',
  'lib/comm.js',
  'lib/codex-read.js',
  'lib/to-dsh.js',
  'lib/to-codex.js',
  'lib/dsh-store.js',
  'skills/dsh-codex-comm/scripts/comm.mjs',
]

let failed = 0
for (const file of files) {
  const url = pathToFileURL(resolve(file)).href
  try {
    await import(url)
    console.log('OK   ' + file)
  } catch (error) {
    failed += 1
    console.log('FAIL ' + file + ': ' + (error?.message ?? error))
  }
}
process.exitCode = failed === 0 ? 0 : 1
