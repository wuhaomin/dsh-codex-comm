import { createHash } from 'node:crypto'
import { statSync, readFileSync } from 'node:fs'

function framedHash(domain, parts) {
  let h = createHash('sha1').update(domain).update('\0')
  for (const part of parts) h = h.update(`${Buffer.byteLength(part)}:`).update(part)
  return h.digest('hex').slice(0, 12)
}
function artifactRevision(path) {
  const s = statSync(path)
  return framedHash('plugin-artifact', [String(s.mtimeMs), String(s.ctimeMs), String(s.size)])
}

const port = process.argv[2] || '56765'
const path = 'G:/ds/dsh-codex-comm/lib/client.js'
const rev = artifactRevision(path)
const url = `http://127.0.0.1:${port}/plugins/??dsh-codex-comm/client.js&rev=${rev}`
console.log('rev:', rev)
console.log('url:', url)

try {
  const res = await fetch(url)
  const text = await res.text()
  console.log('status:', res.status, 'len:', text.length)
  if (res.status === 200) {
    for (const needle of ['dsh-codex-comm', 'sidebar.footer.action', 'dsh-comm-sync', 'codexComm', 'getStatus']) {
      console.log(`  ${needle}: ${text.includes(needle)}`)
    }
  } else {
    console.log('body:', text.slice(0, 300))
  }
} catch (e) {
  console.log('fetch failed:', e.message)
}

const local = readFileSync(path, 'utf8')
console.log('local client.js bytes:', local.length)
console.log('local has sidebar.footer.action:', local.includes('sidebar.footer.action'))
