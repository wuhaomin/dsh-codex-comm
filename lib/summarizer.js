// Local summarizer for DSH's own compaction of imported Codex history.
//
// Imported assistant messages keep the historical `codex-sync` route. DSH asks
// that route for a summary when it compacts on a model switch or after a
// context overflow, and no adapter owns it, so the turn fails. This adapter
// answers with a deterministic extractive summary and makes no model call.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { textOfContent } from './util.js'
import { DEFAULT_BYTES, excerpts } from '../skills/dsh-codex-comm/scripts/history.mjs'

const PROVIDER = 'codex-sync'
const INSTRUCTION_MARK = 'CONTEXT CHECKPOINT COMPACTION'
const HEADER = 'Local checkpoint of an imported Codex conversation (no model call). Tool traffic was omitted.'

function messageText(message) {
  if (!message || typeof message !== 'object') return ''
  if (typeof message.text === 'string') return message.text
  return textOfContent(message.content)
}

/**
 * Build a bounded extractive summary of one conversation region.
 * @param {object[]} messages region messages, including DSH's trailing instruction
 * @param {number} maxTokens token budget for the summary body
 */
export function localSummary(messages, maxTokens) {
  const entries = []
  for (const message of Array.isArray(messages) ? messages : []) {
    const role = message?.role
    if (role !== 'user' && role !== 'assistant') continue
    const text = messageText(message).trim()
    if (text === '' || text.includes(INSTRUCTION_MARK)) continue
    entries.push({ role, text })
  }
  if (entries.length === 0) return HEADER
  const budget = Math.min(DEFAULT_BYTES - 512, Math.max(160, Math.floor(maxTokens * 4)))
  return HEADER + '\n\n' + excerpts(entries, budget)
}

/** The adapter class over DSH's own LlmAdapter base. */
export function createLocalSummarizer(Base) {
  return class CodexImportSummarizer extends Base {
    providerInfo(provider) {
      return { id: provider, name: 'Codex import (local summary)' }
    }

    listModels() {
      // Resolve the historical route without offering it as a chat model.
      return []
    }

    async resolveModel(provider, model) {
      return { provider, id: model, name: model, context: { contextWindow: 272000 } }
    }

    async prepareCall(provider, model, signal) {
      const resolved = await this.resolveModel(provider, model, signal)
      return { model: resolved, stream: (options) => this.stream(options) }
    }

    async *stream(options) {
      const messages = Array.isArray(options?.messages) ? options.messages : []
      const regionTokens = messages.reduce((sum, message) => sum + Math.ceil(messageText(message).length / 4), 0)
      // DSH rejects a summary that is not smaller than the range it replaces.
      const text = localSummary(messages, Math.max(40, Math.floor(regionTokens / 5)))
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
}

async function loadBase() {
  const peer = '@deepseek-ai/dsh-llm'
  try {
    return (await import(peer)).LlmAdapter
  } catch (error) {
    // Linked plugins resolve from their real checkout outside the profile.
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || !process.resourcesPath) throw error
    const host = createRequire(join(process.resourcesPath, 'app.asar', 'dsh', 'package.json'))
    return (await import(pathToFileURL(host.resolve(peer)).href)).LlmAdapter
  }
}

/**
 * Register the local summarizer for the historical import route.
 * @returns {Promise<boolean>} true when DSH's compaction can reach it
 */
export async function registerLocalSummarizer(ctx) {
  const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
  if (typeof llm?.registerAdapter !== 'function') return false
  try {
    const Summarizer = createLocalSummarizer(await loadBase())
    const dispose = llm.registerAdapter([PROVIDER], new Summarizer())
    ctx.effect?.(() => () => {
      try {
        dispose?.()
      } catch {
        /* the registry already released it */
      }
    }, 'dsh-codex-comm: local summarizer')
    return true
  } catch (error) {
    ctx.logger?.warn?.('dsh-codex-comm: local summarizer unavailable (' + (error?.message ?? error) + ')')
    return false
  }
}
