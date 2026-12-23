import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { dshEventsToRollout } from '../lib/to-codex.js'
import { threadToDshEvents } from '../lib/to-dsh.js'
import { checkpoint } from '../skills/dsh-codex-comm/scripts/history.mjs'

// Use a synthetic legacy mirror. Only the local fixture endpoint receives input.
const home = mkdtempSync(join(tmpdir(), 'comm-resume-'))
const requests = []
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/responses')) { res.writeHead(404).end(); return }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  requests.push(JSON.parse(Buffer.concat(chunks).toString()))
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const message = { id: 'msg_local', type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'LOCAL_OK', annotations: [] }] }
  for (const event of [
    { type: 'response.created', response: { id: 'resp_local' } },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response: { id: 'resp_local', status: 'completed', output: [message] } },
  ]) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
  res.end()
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
try {
  const url = 'http://127.0.0.1:' + server.address().port + '/v1'
  writeFileSync(join(home, 'config.toml'), [
    'model_provider = "fixture"', 'model = "gpt-5.4"', '[model_providers.fixture]',
    'name = "fixture"', 'base_url = "' + url + '"', 'wire_api = "responses"',
    'supports_websockets = false', 'request_max_retries = 0', 'stream_max_retries = 0',
  ].join('\n'))
  const now = Date.now()
  const id = randomUUID()
  const { events } = threadToDshEvents({ createdAtMs: now, turns: [{ items: [
    { type: 'userMessage', text: 'FIRST_OBJECTIVE' },
    { type: 'commandExecution', id: 'job', command: 'FOREIGN_TOOL', aggregatedOutput: 'FOREIGN_RESULT' },
    { type: 'agentMessage', text: 'x'.repeat(19000) },
    { type: 'userMessage', text: 'RECENT_GOAL' },
    { type: 'agentMessage', text: 'y'.repeat(19000) + ' RECENT_ANSWER' },
  ] }] })
  const { lines } = dshEventsToRollout(events, { id, cwd: home, createdAtMs: now })
  lines[0].payload.model_provider = 'fixture'
  lines.push({ ...checkpoint(lines), ordinal: lines.length })
  const stamp = new Date(now).toISOString().slice(0, 19).replaceAll(':', '-')
  const dir = join(home, 'sessions', ...stamp.slice(0, 10).split('-'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'rollout-' + stamp + '-' + id + '.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n')
  const child = spawn('codex', ['exec', 'resume', '--skip-git-repo-check', id, 'LOCAL_FOLLOW_UP'], {
    cwd: home, env: { ...process.env, CODEX_HOME: home, OPENAI_BASE_URL: url, NO_PROXY: '127.0.0.1' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000,
  })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk })
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve) })
  assert.equal(code, 0, output.slice(-1200))
  assert.ok(output.includes('LOCAL_OK'))
  assert.ok(requests.length)
  const input = JSON.stringify(requests.at(-1).input)
  for (const key of ['FIRST_OBJECTIVE', 'RECENT_GOAL', 'RECENT_ANSWER', 'LOCAL_FOLLOW_UP']) assert.ok(input.includes(key), key)
  assert.doesNotMatch(input, /FOREIGN_TOOL|FOREIGN_RESULT|x{10000}|y{10000}/)
  assert.ok(!requests.at(-1).input.some(item => item.type?.includes('function_call')))
  console.log('Codex CLI resumed a legacy mirror using only bounded history and the local endpoint')
} finally {
  server.close()
}
