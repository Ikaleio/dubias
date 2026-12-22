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
import { checkResponse, checkRoute, finalResponse, publicRoute } from './router'

export async function inspect(dir: string) {
  const plan = await json(join(dir, 'plan.json'))
  const target = targetFor(plan.task ?? 'openrouter', plan.deployment)
  const { efforts, endpoint, label, format } = target
  assert.equal(plan.model, label)
  assert.deepEqual(plan.route, target.task === 'openrouter' ? await publicRoute() : publicIdentity(target))
  // Token forecasts evolve independently of the signed requests.
  assert.deepEqual(plan.estimates.map((s: {set: string}) => s.set), ['reference', ...efforts])
  const batch = join(dir, 'reference')
  const manifest = await loadManifest(batch)
  const expected = reference(target)
  for (const field of ['model', 'request', 'source', 'tasks', 'plan', 'max_numbers'] as const)
    assert.deepEqual(manifest[field], expected[field])
  const records = await loadAttempts(batch, manifest)
  assert(records.every(row => !row.selection && row.attempt <= 2))
  const selected = selectedAttempts(manifest, records)
  const contents = await readFile(join(dir, 'data/unified_reference.jsonl'), 'utf8')
  assert.equal(contents, JSON.stringify(referenceBatch(manifest, records)) + '\n')
  const bank = await json(join(dir, 'data/unified_bank.json'))
  assert.equal(bank.reference_sha256, sha256(contents))
  assert.equal(bank.robust.training_rows, 36)
  assert.deepEqual(bank.robust.model_order, [label])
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
  return { route: plan.route, reference_sha256: sha256(contents), attempts, verified: seen.size, usage }
}
