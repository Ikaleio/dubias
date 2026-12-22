import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildBank } from '../../shared/builder'
import { decodeDetector } from '../../shared/detector-codec'
import { countNumbers, hellingerFeature, orderedBlockFeature, parseNumbers, requestedNumbers } from '../../shared/fingerprint-core.js'
import { parseReference } from '../../shared/reference'
import { analyzeSharedOutputs, supportsSharedDetector } from '../../shared/shared-detector'
import type { Output } from '../../shared/types'
import { json, jsonl, root } from '../../holdout/shared'
import { atomicWrite, saveJson, sha256 } from '../storage'
import { targetFor } from './targets'

// Rebuild the candidate separately. A one-model bank cannot measure identification.
export async function review(dir: string) {
  const plan = await json(join(dir, 'plan.json'))
  const target = targetFor(plan.task ?? 'openrouter', plan.deployment)
  const data = join(dir, 'data')
  const content = plan.schema === 2 ? JSON.stringify(await json(join(dir, 'reference/result.json'))) + '\n'
    : await readFile(join(data, 'unified_reference.jsonl'), 'utf8')
  const candidate = buildBank(parseReference(content))
  if (plan.schema === 2) await atomicWrite(join(dir, '../unified_reference.jsonl'), content)
  else {
    const supplied = await json(join(data, 'unified_bank.json'))
    assert.deepEqual(candidate.models, supplied.models, 'Rebuilt reference counts differ')
  }
  candidate.reference_sha256 = sha256(content)

  const bytes = await readFile(join(root, 'data/shared_detector.bin'))
  const bank = await json(join(root, 'data/unified_bank.json'))
  const detector = decodeDetector(bytes)
  assert(supportsSharedDetector(bank, detector))
  const own = detector.model_ids.indexOf(target.label)
  const groups = []
  function distance(row: Output) {
    const numbers = requestedNumbers(parseNumbers(row.text), row.expected_count)
    const features: number[][] = [hellingerFeature(countNumbers(numbers)), orderedBlockFeature(numbers)]
    const vector = features.flatMap((values, i) => {
      const p = detector.ranker.full_params[i]
      const z = values.map((v, j) => (v - p.mean[j]) / p.scale[j])
      const scale = Math.sqrt(i ? .25 : .75) / Math.max(Math.hypot(...z), 1e-12)
      return z.map(v => v * scale)
    })
    const near = detector.ranker.references[own].map(r => r.reduce((s, v, i) => s + (vector[i] - v) ** 2, 0))
      .sort((a, b) => a - b).slice(0, 7)
    return near.reduce((s, v) => s + v, 0) / near.length
  }
  for (const effort of target.efforts) {
    const rows = (await jsonl(join(dir, 'holdout', effort, 'samples.jsonl'))).filter(r => r.status === 'accepted')
    for (const group of new Set(rows.map(row => row.group_id))) {
      const inputs: Output[] = rows.filter(r => r.group_id === group)
      assert.equal(inputs.length, 3)
      const result = analyzeSharedOutputs(inputs, bank, detector)
      const truth = result.results.find(r => r.model === target.label)
      const other = result.results.find(r => r.model !== target.label)
      groups.push({ effort, group, prediction: result.prediction, decision: result.decision, used: result.used_outputs,
        rank: truth ? 1 + result.results.indexOf(truth) : null, probability: truth?.probability ?? null,
        margin: truth && other ? truth.score - other.score : null, competitor: other?.model,
        distance: own < 0 ? null : inputs.map(distance).reduce((s, n) => s + n, 0) / inputs.length })
    }
  }
  await saveJson(join(dir, '../rebuilt_bank.json'), candidate)
  await saveJson(join(dir, '../review.json'), {
    frozen_reference: bank.reference_sha256, frozen_bank: sha256(await readFile(join(root, 'data/unified_bank.json'))),
    frozen_detector: sha256(bytes), candidate_reference: candidate.reference_sha256, groups,
  })
  console.table(groups)
}
