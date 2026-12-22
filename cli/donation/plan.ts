import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { completionBody } from '../../shared/completion-request'
import { json, jsonl, manifestPath, root, sampleId, samplesPath, type Manifest } from '../../holdout/shared'
import { createManifest } from '../sampling'
import { provider, targetFor, type Target } from './targets'

export function reference(target: Target) {
  const { config, label, family, familyName, channel, versions } = target
  return createManifest(config, { label, family, family_name: familyName, channel, response_models: [...versions] }, 36, false)
}

export async function validation(target: Target, effort: string) {
  const manifest: Manifest = await json(manifestPath)
  assert.equal(manifest.groups.length, 2)
  const groups = target.family === 'claude' && effort === target.upper ? manifest.groups.slice(0, 1) : manifest.groups
  return groups.flatMap(group => {
    assert.equal(group.challenges.length, 3)
    return group.challenges.map(c => ({
      sample_id: sampleId(manifest, target, group, c), group_id: group.id, challenge_id: c.id,
      expected_count: c.expected_count, prompt: c.prompt,
      request: { ...completionBody({ ...target.config, effort }, c.prompt),
        ...(effort === 'max' ? { max_output_tokens: 32768 } : {}), ...(target.task === 'openrouter' ? { provider } : {}) },
    }))
  })
}

export function tokens(usage: any) {
  const details = usage?.output_tokens_details ?? usage?.completion_tokens_details
  const reasoning = details?.reasoning_tokens ?? details?.thinking_tokens ?? usage?.thoughtsTokenCount
  const input = (usage?.input_tokens ?? usage?.prompt_tokens ?? usage?.promptTokenCount)
    + (usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0)
  const output = usage?.output_tokens ?? usage?.completion_tokens ?? (usage?.totalTokenCount - input)
  assert(Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(output) && output >= 0, 'Missing token counts')
  assert(reasoning == null || (Number.isSafeInteger(reasoning) && reasoning >= 0 && reasoning <= output))
  return { input, output, reasoning: reasoning ?? null, total: input + output }
}

export function sum(rows: ReturnType<typeof tokens>[]) {
  const input = rows.reduce((s, r) => s + r.input, 0)
  const output = rows.reduce((s, r) => s + r.output, 0)
  const reasoning = rows.some(r => r.reasoning == null) ? null : rows.reduce((s, r) => s + r.reasoning!, 0)
  return { calls: rows.length, input, output, reasoning, total: input + output }
}

// Output already includes reasoning. Preserve a missing breakdown instead of assuming zero.
export async function estimate(target: Target) {
  const batches = await jsonl(join(root, 'data/unified_reference.jsonl'))
  const history = await jsonl(samplesPath)
  const { resample_from_attempt: from }: Manifest = await json(manifestPath)
  const same = batches.filter(b => b.model.id === target.label && b.samples.length === 36 && b.samples.every((s: any) => s.usage))
  const channel = target.task === 'gemini' ? 'openrouter/google-ai-studio' : 'openrouter/google-vertex/global'
  const base = same.find(b => b.source.channel === channel) ?? same[0]
  const defaultEffort = base.request.reasoning_effort || 'default'
  const estimates = [{ set: 'reference', basis: 'same model ' + defaultEffort + ' references', ...sum(base.samples.map((s: any) => tokens(s.usage))) }]
  for (const effort of target.efforts) {
    const tasks = await validation(target, effort)
    const rows = tasks.map(c => history.find(r => r.sample_id === c.sample_id &&
      r.attempt >= (from?.[c.sample_id] ?? 1) && r.status === 'accepted' && r.usage))
    assert(rows.every(Boolean), 'Missing historical validation usage')
    const paired = sum(rows.map(r => tokens(r.usage)))
    const known = rows.every(r => (r.request.reasoning?.effort ?? r.request.reasoning_effort ?? r.request.output_config?.effort) === effort)
    if (known || effort === 'low') {
      estimates.push({ set: effort, basis: known ? 'same model paired holdout' : 'same model default effort (proxy)', ...paired })
      continue
    }
    const family = batches.filter(b => b.model.family === target.family && b.request.reasoning_effort === effort && b.source.channel === 'openrouter/openai')
    const refs = family.flatMap(b => b.samples).filter(s => s.usage && s.expected_count > 0)
    if (!refs.length) {
      estimates.push({ set: effort, basis: 'no matched effort: lower-effort baseline only', ...paired })
      continue
    }
    const observed = sum(refs.map(s => tokens(s.usage)))
    const scale = tasks.reduce((s, r) => s + r.expected_count, 0) / refs.reduce((s, r) => s + r.expected_count, 0)
    const output = Math.round(observed.output * scale)
    const reasoning = observed.reasoning === null ? null : Math.round(observed.reasoning * scale)
    estimates.push({ set: effort, basis: 'low holdout input + ' + refs.length + ' GPT ' + effort + ' references scaled by requested count',
      calls: tasks.length, input: paired.input, output, reasoning, total: paired.input + output })
  }
  return estimates
}

if (import.meta.main) {
  const target = targetFor(process.argv[2] ?? process.env.DONATION_TASK ?? 'openrouter', process.env.AZURE_DEPLOYMENT)
  console.log(target.channel, target.label)
  console.table(await estimate(target))
}
