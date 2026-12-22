import { setTimeout as sleep } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
import type { CompletionTransport } from '../../shared/detection'
import { tokens } from './plan'
import { orModel as model, provider, snapshot, targetFor } from './targets'
const { endpoint, label } = targetFor('openrouter')

const page = 'https://openrouter.ai/' + model
const standardId = '2d2ad10f-098e-4bbf-aa95-11f705b2b9a2'

export const routerIdentity = { page, endpoint_id: standardId, provider: 'OpenAI', snapshot, upstream: 'https://api.openai.com/v1', model: label }

// /api/v1/models/.../endpoints has provider slugs but no UUIDs. The anonymous
// provider page embeds the actual endpoint objects in React's JSON payloads.
// No cookies, API keys or JavaScript execution. Fail closed on schema changes.
export async function publicRoute(html?: string) {
  if (!html) {
    const r = await fetch(page, { redirect: 'error', signal: AbortSignal.timeout(30000) })
    assert(r.ok, 'OpenRouter public catalog unavailable: ' + r.status)
    html = await r.text()
  }
  let found = false
  for (const [, encoded] of html.matchAll(/self\.__next_f\.push\(\[1,(".*?")\]\)<\/script>/gs)) {
    const chunk: string = JSON.parse(encoded)
    for (const line of chunk.split('\n')) {
      if (!line.includes(standardId) || !/^[a-f0-9]+:[[{]/.test(line)) continue
      JSON.parse(line.slice(line.indexOf(':') + 1), (_, item) => {
        if (item?.id === standardId && item.provider_slug === 'openai' && item.provider_name === 'OpenAI' &&
            item.provider_model_id === label && item.model_variant_slug === model && item.model_variant_permaslug === snapshot &&
            item.provider_info?.baseUrl === 'https://api.openai.com/v1' && item.variant === 'standard' &&
            item.is_private === false && item.is_disabled === false && !item.service_tier) found = true
        return item
      })
    }
  }
  assert(found, 'No matching public OpenAI standard endpoint in OpenRouter catalog')
  return routerIdentity
}

export function finalResponse(raw: string) {
  const completed = raw.split(/\r?\n/).filter(l => l.startsWith('data:') && l.includes('"response.completed"'))
    .map(l => JSON.parse(l.slice(5))).filter(e => e.type === 'response.completed')
  assert.equal(completed.length, 1, 'Expected one completed Responses event')
  return completed[0].response
}

export function checkResponse(response: any, effort: string) {
  assert([model, snapshot].includes(response.model) && response.status === 'completed')
  assert(/^gen-[\w-]+$/.test(response.id))
  assert.equal(response.reasoning?.effort, effort, 'Unexpected reasoning effort')
  const meta = response.openrouter_metadata
  assert(meta?.requested === model && meta.attempt === 1 && meta.strategy === 'direct')
  const selected = meta.endpoints.available.filter((x: any) => x.selected)
  assert(selected.length === 1 && selected[0].model === snapshot && selected[0].provider === 'OpenAI', 'Unexpected OR selection')
  return tokens(response.usage)
}

export function checkRoute(response: any, route: any) {
  assert.equal(route.id, response.id)
  assert.equal(route.model, snapshot)
  assert.equal(route.provider_name, 'OpenAI')
  assert.equal(route.response_cache_source_id, null)
  assert.equal(route.cancelled, false)
  assert.equal(typeof route.is_byok, 'boolean')
  assert.equal(route.is_byok, response.usage.is_byok)
  assert.equal(route.is_byok, response.openrouter_metadata.is_byok)
  assert.equal(route.provider_responses?.length, 1, 'Missing or multiple provider attempts')
  const [p] = route.provider_responses
  assert(p.status === 200 && p.endpoint_id === standardId && p.provider_name === 'OpenAI' &&
    p.model_permaslug === snapshot && p.id === route.upstream_id && p.id?.startsWith('resp_') && p.is_byok === route.is_byok,
    'Generation did not use the approved OpenAI endpoint')
  assert.equal(route.native_tokens_prompt, response.usage.input_tokens)
  assert.equal(route.native_tokens_completion, response.usage.output_tokens)
  if (route.native_tokens_reasoning != null && response.usage.output_tokens_details?.reasoning_tokens != null)
    assert.equal(route.native_tokens_reasoning, response.usage.output_tokens_details.reasoning_tokens)
}

export async function generation(id: string, key: string) {
  assert(/^gen-[\w-]+$/.test(id))
  for (const wait of [0, 1500, 3000, 6000, 10000, 15000]) {
    await sleep(wait)
    const r = await fetch('https://openrouter.ai/api/v1/generation?id=' + id, {
      headers: { Authorization: 'Bearer ' + key }, redirect: 'error', signal: AbortSignal.timeout(20000),
    })
    if (r.status === 404 || r.status === 429 || r.status >= 500) continue
    assert(r.ok, 'Generation lookup failed: ' + r.status)
    const { data } = await r.json()
    if (!data?.provider_responses) continue
    // Never publish the workspace, end-user, or application metadata.
    const { model, provider_name, upstream_id, cancelled, response_cache_source_id, is_byok,
      native_tokens_prompt, native_tokens_completion, native_tokens_reasoning } = data
    return { id: data.id, model, provider_name, upstream_id, cancelled, response_cache_source_id, is_byok,
      native_tokens_prompt, native_tokens_completion, native_tokens_reasoning,
      provider_responses: data.provider_responses.map((v: any) => ({
        id: v.id, provider_name: v.provider_name, status: v.status, is_byok: v.is_byok,
        endpoint_id: v.endpoint_id, model_permaslug: v.model_permaslug,
      })) }
  }
  throw new Error('Generation metadata unavailable: ' + id)
}

export const send: CompletionTransport = async (url, config, body, signal) => {
  assert.equal(url, endpoint)
  assert.equal(body.model, model)
  assert.deepEqual(body.provider, provider)
  const r = await fetch(endpoint, { method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: 'Bearer ' + config.apiKey,
      'X-OpenRouter-Metadata': 'enabled', 'X-OpenRouter-Cache': 'false' }, body: JSON.stringify(body) })
  // Buffer to retain final routing metadata even when the parser reaches the number cap.
  const raw = await r.text()
  if (raw.includes(config.apiKey)) throw new Error('Credential echoed by upstream')
  if (!r.ok) return Response.json({ error: { message: 'Provider HTTP ' + r.status } }, { status: r.status })
  return new Response(raw, { status: r.status, headers: r.headers })
}

if (import.meta.main) console.log(await publicRoute())
