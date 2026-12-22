import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import type { ApiConfig } from '../../shared/types'
import { completionBody } from '../../shared/completion-request'
import { json, jsonl, manifestPath, root, sampleId, samplesPath, type Manifest } from '../../holdout/shared'
import { createManifest } from '../sampling'

export const label = 'gpt-6.1-terra'
export const model = 'openai/' + label
export const snapshot = model + '-20261026'
export const endpoint = 'https://openrouter.ai/api/v1/responses'
export const provider = { only: ['openai'], allow_fallbacks: false }
export const efforts = ['low', 'max'] as const
export const config: ApiConfig = { model, baseUrl: endpoint, apiKey: '', format: 'responses', effort: 'low', stream: true }
export const reference = () => createManifest(config, {
  label, family: 'gpt', family_name: 'GPT', channel: 'openrouter/openai', response_models: [model, snapshot],
}, 36, false)

export async function validation(effort: string) {
  const manifest: Manifest = await json(manifestPath)
  assert.equal(manifest.groups.length, 2)
  return manifest.groups.flatMap(group => {
    assert.equal(group.challenges.length, 3)
    return group.challenges.map(c => ({
      sample_id: sampleId(manifest, { label }, group, c), group_id: group.id, challenge_id: c.id,
      expected_count: c.expected_count, prompt: c.prompt,
      request: { ...completionBody({ ...config, effort }, c.prompt), provider },
    }))
  })
}

export function tokens(usage: any) {
  const input = usage?.input_tokens ?? usage?.prompt_tokens
  const output = usage?.output_tokens ?? usage?.completion_tokens
  const reasoning = (usage?.output_tokens_details ?? usage?.completion_tokens_details)?.reasoning_tokens
  assert(Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(output) && output >= 0)
  assert(reasoning == null || (Number.isSafeInteger(reasoning) && reasoning >= 0 && reasoning <= output))
  return { input, output, reasoning: reasoning ?? null, total: input + output }
}

export function sum(rows: ReturnType<typeof tokens>[]) {
  const input = rows.reduce((s, r) => s + r.input, 0)
  const output = rows.reduce((s, r) => s + r.output, 0)
  const reasoning = rows.some(r => r.reasoning == null) ? null : rows.reduce((s, r) => s + r.reasoning!, 0)
  return { calls: rows.length, input, output, reasoning, total: input + output }
}

// Use observed usage first. Without a matching holdout, estimate visible and reasoning
// tokens per requested integer separately, using references at the same effort.
export async function estimate() {
  const batches = await jsonl(join(root, 'data/unified_reference.jsonl'))
  const history = await jsonl(samplesPath)
  const base = batches.find(b => b.request.model === model && b.request.reasoning_effort === 'low')
  const estimates = [{ set: 'reference', basis: 'same model low references', ...sum(base.samples.map((s: any) => tokens(s.usage))) }]
  const low = await validation('low')
  const observed = (effort: string) => low.map(c => history.find(r => r.sample_id === c.sample_id &&
    r.status === 'accepted' && (r.request.reasoning?.effort ?? r.request.reasoning_effort) === effort && r.usage))
  const input = sum(observed('low').map(r => tokens(r.usage))).input
  for (const effort of efforts) {
    const rows = observed(effort)
    if (rows.every(Boolean)) {
      estimates.push({ set: effort, basis: 'same model paired holdout', ...sum(rows.map(r => tokens(r.usage))) })
      continue
    }
    const family = batches.filter(b => b.model.family === 'gpt' && b.request.reasoning_effort === effort && b.source.channel === 'openrouter/openai')
    const exact = family.filter(b => b.request.model === model)
    const refs = (exact.length ? exact : family).flatMap(b => b.samples).filter(s => s.usage && s.expected_count > 0)
    assert(refs.length, 'No recorded usage at this reasoning effort')
    const historySum = sum(refs.map(s => tokens(s.usage)))
    const scale = low.reduce((s, r) => s + r.expected_count, 0) / refs.reduce((s, r) => s + r.expected_count, 0)
    const output = Math.round(historySum.output * scale)
    const reasoning = historySum.reasoning === null ? null : Math.round(historySum.reasoning * scale)
    estimates.push({ set: effort, basis: 'low holdout input + ' + refs.length + (exact.length ? ' same-model' : ' GPT') + ' ' + effort + ' references scaled by requested count',
      calls: low.length, input, output, reasoning, total: input + output })
  }
  return estimates
}

if (import.meta.main) console.table(await estimate())
