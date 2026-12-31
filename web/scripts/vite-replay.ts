import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import type { Plugin } from 'vite'
import { parseReference } from '../../shared/reference.ts'
import { parseNumbers } from '../../shared/fingerprint-core.js'

/** Use different recorded replies for parallel challenges. Never forward a prompt or its headers. */
async function loadReplies() {
  const file = new URL('../../data/unified_reference.jsonl', import.meta.url)
  const replies = new Map<string, string[]>()
  for (const { model, samples } of parseReference(await readFile(file, 'utf8'))) {
    const pool = replies.get(model.id) ?? []
    for (const { text } of samples) {
      // Enough for the longest prompt, even if a recorded reply ended early.
      if (parseNumbers(text).length >= Math.ceil(332 * .55)) pool.push(text)
    }
    if (pool.length) replies.set(model.id, pool)
  }
  return replies
}

type Format = 'chat' | 'responses' | 'messages' | 'gemini'

function completion(format: Format, model: string, text: string) {
  switch (format) {
    case 'chat': return { model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }] }
    case 'responses': return { model, status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] }
    case 'messages': return { model, type: 'message', content: [{ type: 'text', text }], stop_reason: 'end_turn' }
    case 'gemini': return { modelVersion: model, candidates: [{ index: 0, content: { parts: [{ text }] }, finishReason: 'STOP' }] }
  }
}

function delta(format: Format, model: string, text: string) {
  switch (format) {
    case 'chat': return { model, choices: [{ index: 0, delta: { content: text } }] }
    case 'responses': return { type: 'response.output_text.delta', delta: text }
    case 'messages': return { type: 'content_block_delta', delta: { type: 'text_delta', text } }
    case 'gemini': return { modelVersion: model, candidates: [{ index: 0, content: { parts: [{ text }] } }] }
  }
}

export function replayApi(): Plugin {
  return {
    name: 'dubias-local-replay',
    apply: 'serve',
    configureServer(server) {
      let loading: ReturnType<typeof loadReplies> | undefined
      server.middlewares.use('/__replay/v1', async (req, res) => {
        const json = (status: number, body: unknown) => {
          res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify(body))
        }
        try {
          const path = req.url?.split('?')[0] ?? ''
          const replies = await (loading ??= loadReplies())
          if (req.method === 'GET' && path === '/models') {
            return json(200, { data: [...replies.keys()].sort().map(id => ({ id })) })
          }
          const gemini = /^\/models\/([^/]+):(generateContent|streamGenerateContent)$/.exec(path)
          const format = gemini ? 'gemini' : path === '/messages' ? 'messages' :
            path === '/responses' ? 'responses' : path === '/chat/completions' ? 'chat' : null
          if (!format || req.method !== 'POST') return json(404, { error: { message: 'Unknown replay endpoint' } })
          let raw = ''
          req.setEncoding('utf8')
          for await (const chunk of req) {
            raw += chunk
            if (raw.length > 4_000_000) return json(413, { error: { message: 'Replay request too large' } })
          }
          const body = JSON.parse(raw)
          const model = gemini?.[1] ?? body.model
          const pool = replies.get(model)
          if (!pool) return json(404, { error: { message: 'No recordings for this model. Choose an ID from /models.' } })
          const text = pool.shift()!
          pool.push(text)
          const stream = gemini ? gemini[2] === 'streamGenerateContent' : body.stream
          if (!stream) return json(200, completion(format, model, text))
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
          const send = (event: object) => res.write('data: ' + JSON.stringify(event) + '\n\n')
          if (format === 'messages') send({ type: 'message_start', message: { model } })
          for (const part of text.match(/.{1,64}/gsu) ?? []) {
            if (res.destroyed) return
            send(delta(format, model, part))
            await delay(50)
          }
          if (format === 'chat') {
            send({ model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
            res.write('data: [DONE]\n\n')
          } else if (format === 'responses') {
            send({ type: 'response.completed', response: completion(format, model, text) })
          } else if (format === 'messages') {
            send({ type: 'message_delta', delta: { stop_reason: 'end_turn' } })
            send({ type: 'message_stop' })
          } else send(completion(format, model, ''))
          res.end()
        } catch {
          if (!res.headersSent) json(400, { error: { message: 'Unable to replay local sample' } })
          else res.destroy()
        }
      })
    },
  }
}
