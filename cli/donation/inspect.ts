import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { readCompletion } from '../../shared/completion'
import { parseNumbers } from '../../shared/fingerprint-core.js'
import { json, jsonl } from '../../holdout/shared'
import { loadAttempts, loadManifest, referenceBatch, selectedAttempts, verifyTrace } from '../sampling'
import { sha256 } from '../storage'
import { reference, sum, tokens, validation } from './plan'
import { targetFor } from './targets'
import { publicIdentity } from './direct'
import { authMode } from './auth'
import { checkResponse, checkRoute, finalResponse, publicRoute } from './router'

export async function inspect(dir: string) {
  const plan = await json(join(dir, 'plan.json'))
  const target = targetFor(plan.task ?? 'openrouter', plan.deployment)
  authMode(target.task, plan.auth)
  const { efforts, endpoint, label, format } = target
  assert.equal(plan.model, label)
  const identity = target.task === 'openrouter' ? await publicRoute() : publicIdentity(target)
  if (!plan.schema && target.deployment) Object.assign(identity, { format: 'OpenAI', version: '2026-10-26' })
  assert.deepEqual(plan.route, identity)
  if (target.deployment && plan.schema === 2) {
    if (plan.azure) {
      assert.equal(plan.azure.name, target.model)
      assert.equal(plan.azure.format, target.family === 'gpt' ? 'OpenAI' : 'Anthropic')
      if (target.family === 'gpt') assert.equal(plan.azure.version, '2026-10-26')
    } else console.warn('No ARM deployment snapshot. Azure model identity relies on inference responses.')
  }
  const batch = join(dir, 'reference')
  const manifest = await loadManifest(batch)
  const expected = reference(target)
  for (const field of ['model', 'request', 'source', 'tasks', 'plan', 'max_numbers'] as const)
    assert.deepEqual(manifest[field], expected[field])
  const records = await loadAttempts(batch, manifest)
  assert(records.every(row => !row.selection && row.attempt <= 2))
  const selected = selectedAttempts(manifest, records)
  const references = referenceBatch(manifest, records)
  const contents = JSON.stringify(references) + '\n'
  if (plan.schema === 2) {
    assert.deepEqual(await json(join(batch, 'result.json')), references)
  } else {
    assert.deepEqual(plan.estimates.map((s: {set: string}) => s.set), ['reference', ...efforts])
    assert.equal(await readFile(join(dir, 'data/unified_reference.jsonl'), 'utf8'), contents)
    const bank = await json(join(dir, 'data/unified_bank.json'))
    assert.equal(bank.reference_sha256, sha256(contents))
    assert.equal(bank.robust.training_rows, 36)
    assert.deepEqual(bank.robust.model_order, [label])
  }
  const seen = new Set<string>()
  const texts = new Set(selected.map(x => x!.text.trim()))
  const usage = []
  async function audit(trace: string, id: string, body: unknown, effort: string) {
    const req = await json(join(trace, 'attempt-1.request.json'))
    assert.equal(req.url, endpoint)
    assert.deepEqual(req.body, body)
    const raw = await readFile(join(trace, 'attempt-1.body.txt'), 'utf8')
    assert(id && !seen.has(id), 'Missing or repeated response ID')
    seen.add(id)
    if (target.task !== 'openrouter') {
      const stream = new Response(raw, { headers: { 'Content-Type': 'text/event-stream' } })
      const result = await readCompletion(stream, format)
      assert(result.responseId === id && target.versions.some(v => v === result.responseModel), 'Direct identity mismatch')
      if (format === 'responses') assert.equal(finalResponse(raw).reasoning?.effort, effort)
      return { counts: tokens(result.usage), raw }
    }
    const response = finalResponse(raw)
    const counts = checkResponse(response, effort)
    assert.equal(id, response.id)
    const receipt = await json(join(dir, 'routes', id + '.json'))
    checkRoute(response, receipt)
    return { counts, raw }
  }
  const refs = []
  for (const [i, task] of manifest.tasks.entries()) {
    const record = selected[i]!
    assert.deepEqual(record.task, task)
    await verifyTrace(batch, manifest, task, record)
    refs.push((await audit(join(batch, record.trace), record.response_id!, task.body, 'low')).counts)
  }
  usage.push({ set: 'reference', ...sum(refs) })
  let attempts = records.length
  for (const effort of efforts) {
    const path = join(dir, 'holdout', effort)
    const rows = await jsonl(join(path, 'samples.jsonl'))
    const accepted = rows.filter(r => r.status === 'accepted')
    const tasks = await validation(target, effort)
    assert.equal(accepted.length, tasks.length)
    const counts = []
    for (const [i, task] of tasks.entries()) {
      const row = accepted[i]
      assert(row.attempt === 1 || row.attempt === 2)
      assert(row.model === label && row.effort === effort && row.purpose === 'holdout')
      assert.equal(row.trace, 'trace/' + task.challenge_id + '/' + row.attempt)
      for (const field of Object.keys(task) as (keyof typeof task)[]) assert.deepEqual(row[field], task[field])
      const result = await audit(join(path, row.trace), row.response_id, task.request, effort)
      const replay = await readCompletion(new Response(result.raw, { headers: { 'Content-Type': 'text/event-stream' } }),
        format, undefined, undefined, task.expected_count)
      assert.equal(replay.text, row.text)
      assert.equal(replay.responseId, row.response_id)
      assert.equal(parseNumbers(row.text).length, row.parsed_count)
      assert(parseNumbers(row.text).length >= Math.max(80, Math.ceil(task.expected_count * .55)))
      assert(!texts.has(row.text.trim()), 'Holdout response overlaps training data')
      counts.push(result.counts)
    }
    attempts += rows.length
    usage.push({ set: effort, ...sum(counts) })
  }
  return { route: plan.route, ...(plan.schema === 2 && target.deployment ? { azure: plan.azure ?? null } : {}),
    reference_sha256: sha256(contents), attempts, verified: seen.size, usage }
}
