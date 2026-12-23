import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

// Exercise the installed Codex parser, not just our own JSON reader. No model calls.
export async function verifyThread(env, threadId, messages) {
  const server = spawn('codex', ['app-server', '--listen', 'stdio://'], {
    env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
  })
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
  const deadline = setTimeout(() => server.kill(), 30000)
  let id = 0
  function send(value) {
    server.stdin.write(JSON.stringify(value) + '\n')
  }
  async function request(method, params) {
    send({ method, params, id: ++id })
    for (;;) {
      const { value, done } = await lines.next()
      if (done) throw new Error('Codex exited before replying to ' + method)
      const reply = JSON.parse(value)
      if (reply.id !== id) continue
      if (reply.error) throw new Error(reply.error.message)
      return reply.result
    }
  }
  try {
    await request('initialize', { clientInfo: { name: 'dsh_test', version: '1.0' } })
    send({ method: 'initialized' })
    const list = await request('thread/list', { includedThreadIds: [threadId] })
    assert.ok(list.data.some(thread => thread.id === threadId))
    const { thread } = await request('thread/read', { threadId, includeTurns: true })
    assert.equal(thread.id, threadId)
    assert.deepEqual(thread.turns.flatMap(turn => turn.items.map(item =>
      item.type === 'userMessage' ? item.content[0].text : item.text)), messages)
    console.log('Codex app-server listed the thread and returned the expected messages')
  } finally {
    clearTimeout(deadline)
    server.stdin.end()
    server.kill()
  }
}
