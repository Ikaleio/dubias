import { readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { parseNumbers } from '../shared/fingerprint-core.js'
import { COMPLETION_TIMEOUT_MS } from '../shared/completion-request'
import { readCompletion, type CompletionResult } from '../shared/completion'
import type { CompletionTransport } from '../shared/detection'
import { matchesOpenRouterProvider } from '../shared/reference'
import { throughputMeter } from '../shared/throughput'
import type { ApiConfig, Challenge } from '../shared/types'
import { stopLoop } from '../cli/limits'
import { missing } from '../cli/storage'
import { traceTransport } from '../cli/trace'
import { hash, json, sampleId, type Manifest, type Target } from './shared'

export interface SampleRequest {
  manifest: Manifest
  target: Target
  group: Manifest['groups'][number]
  challenge: Challenge
  attempt: number
  prompt: string
  url: string
  config: ApiConfig
  body: Record<string, unknown>
  transport: CompletionTransport
  run: {id: string; source_hashes: Record<string, string>}
  /** Raw traces are written to `raw-traces/` in this directory; the record stores their paths relative to `root`. */
  directory: string
  root: string
  timeout?: number
  signal?: AbortSignal
}

export interface HoldoutRecord {
  purpose: 'holdout'
  test_set_id: string
  sample_id: string
  model: string
  group_id: string
  challenge_id: string
  expected_count: number
  prompt: string
  request: Record<string, unknown>
  format: Target['format']
  provenance: Record<string, unknown>
  attempt: number
  started_at: string
  collection_run_id: string
  source_hashes: Record<string, string>
  max_numbers: number
  selection_policy: string
  completion: CompletionResult['completion']
  finish_reason: string | null
  capped: boolean
  http_status?: number
  generation_id?: string | null
  text?: string
  parsed_count?: number
  response_model?: string
  response_id?: string
  provider_reported?: string
  usage?: unknown
  status?: 'accepted' | 'invalid' | 'failed'
  error?: string
  completion_details?: CompletionDetails
  raw_response?: Record<string, unknown>
  raw_response_metadata?: Record<string, unknown>
  elapsed_ms?: number
  collected_at?: string
  text_sha256?: string
}
/** `readCompletion` attaches what it had read so far to the error it throws. */
type CompletionDetails = CompletionResult & {finish: string; terminal: boolean}
const completionDetails = (error: unknown) =>
  error instanceof Error && 'completionDetails' in error ? error.completionDetails as CompletionDetails : undefined

/** Collects one holdout answer. The record is complete whether the answer is accepted or not. */
export async function collectAttempt({manifest, target, group, challenge, attempt, prompt, url, config, body, transport, run, directory, root, timeout = COMPLETION_TIMEOUT_MS, signal}: SampleRequest) {
  const id = sampleId(manifest, target, group, challenge)
  const started = Date.now(), controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeout)
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  let text = '', retryable = false, timedOut = false, halted = false, retryAfter: string | null = null
  const record: HoldoutRecord = {purpose: 'holdout', test_set_id: manifest.id, sample_id: id, model: target.label, group_id: group.id,
    challenge_id: challenge.id, expected_count: challenge.expected_count, prompt, request: body,
    format: target.format, provenance: target.source_kind === 'original-channel'
      ? {kind: 'original-channel', endpoint: target.endpoint, api_model: target.api_model, canonical_slug: target.canonical_slug, source_channel: target.source_channel, trust_basis: target.trust_basis}
      : {kind: 'openrouter', endpoint: manifest.endpoint, api_model: target.api_model, canonical_slug: target.canonical_slug, provider_route: target.provider_override?.only?.[0] ?? null, trust_basis: target.trust_basis ?? 'direct-openrouter'},
    attempt, started_at: new Date(started).toISOString(), collection_run_id: run.id,
    source_hashes: run.source_hashes, max_numbers: challenge.expected_count,
    selection_policy: 'user-authorized-expected-count-cap', completion: 'unknown', finish_reason: null, capped: false}
  const traceDirectory = join(directory, 'raw-traces', hash(id), `attempt-${attempt}`)
  try {
    const send = await traceTransport(traceDirectory, transport)
    const response = await send(url, config, body, combined)
    record.http_status = response.status
    retryAfter = response.headers.get('retry-after')
    retryable = response.status === 429 || response.status >= 500
    record.generation_id = response.headers.get('x-generation-id')
    const meter = target.format === 'responses' ? throughputMeter() : undefined
    const completion = await readCompletion(response, target.format, part => {text = part; stopLoop(part, challenge.expected_count)}, undefined, challenge.expected_count, meter)
    Object.assign(record, {text: completion.text, response_model: completion.responseModel, response_id: completion.responseId,
      provider_reported: completion.providerReported, usage: completion.usage, completion: completion.completion,
      finish_reason: completion.finishReason ?? null, capped: Boolean(completion.capped)})
    if (![target.api_model, target.canonical_slug].includes(completion.responseModel ?? '')) throw new Error(`Response model mismatch: expected ${target.api_model} or ${target.canonical_slug}, received ${completion.responseModel}`)
    const pinned = target.provider_override?.only?.[0]
    if (pinned && !matchesOpenRouterProvider(pinned, completion.providerReported?.split('/')[0])) {
      retryable ||= target.format === 'responses' && completion.capped === true && !completion.providerReported
      throw new Error(`Provider mismatch: expected ${pinned}, received ${completion.providerReported ?? '(missing)'}`)
    }
    record.parsed_count = parseNumbers(completion.text).length
    record.status = record.parsed_count >= Math.max(80, Math.ceil(challenge.expected_count * .55)) ? 'accepted' : 'invalid'
    if (record.status === 'invalid') record.error = 'Insufficient valid numbers'
  } catch (error) {
    timedOut = controller.signal.aborted
    const raw = timedOut ? 'Upstream request timed out.' : String(error instanceof Error ? error.message : error)
    const message = (config.apiKey ? raw.replaceAll(config.apiKey, '[REDACTED]') : raw).replace(/\bsk-[\w-]+/g, '[REDACTED]')
    Object.assign(record, {status: 'failed', text, parsed_count: parseNumbers(text).length, error: message})
    const details = completionDetails(error)
    if (details) {
      Object.assign(record, {completion_details: details, usage: details.usage, completion: details.completion,
        finish_reason: details.finishReason ?? details.finish ?? null, capped: Boolean(details.capped)})
    }
    // Without a status the request never got an answer, so nothing was billed or judged.
    retryable ||= record.http_status === undefined || timedOut || /timeout|timed out|fetch failed|connection|socket|ECONN/i.test(message)
    halted = record.http_status === 401 || record.http_status === 402 || /Payment Required|available credits|insufficient credits/i.test(message)
  } finally {clearTimeout(timer); controller.abort()}
  try {
    const path = join(traceDirectory, 'attempt-1.body.txt'), bytes = await readFile(path)
    record.raw_response = {path: relative(root, path), sha256: hash(bytes), bytes: bytes.length, format: target.format}
    record.raw_response_metadata = {path: relative(root, join(traceDirectory, 'attempt-1.response.json')),
      ...await json(join(traceDirectory, 'attempt-1.response.json'))}
  } catch (error) { if (!missing(error)) throw error }
  record.elapsed_ms = Date.now() - started
  record.collected_at = new Date().toISOString()
  record.text_sha256 = hash(record.text || '')
  return {record, retryable, timedOut, halted, retryAfter}
}
