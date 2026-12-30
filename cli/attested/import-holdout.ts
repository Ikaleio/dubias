import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { HoldoutRecord } from '../../holdout/attempt'
import { json, jsonl, manifestPath, sampleId, samplePrompt, samplesPath, save, type Manifest, type Target } from '../../holdout/shared'
import { readHoldout, type RunInfo } from './batch'

// The signed archive starts each question at attempt 1. Keep its trace paths and
// original attempt numbers, and continue the local history from the last ID used.
async function switchToDirect(manifest: Manifest, target: Target, rows: HoldoutRecord[]) {
  const index = manifest.models.findIndex(model => model.label === target.label)
  const old = manifest.models[index]
  if (!old || old.source_kind || old.previous_source || old.family !== target.family ||
      target.source_kind !== 'original-channel' || target.trust_basis !== 'attested-github-actions') {
    throw new Error('--switch-to-direct requires an existing OpenRouter target with no previous source and a signed direct batch of the same family.')
  }
  const history: HoldoutRecord[] = await jsonl(samplesPath)
  const starts = manifest.resample_from_attempt ??= {}
  const questions = new Map(manifest.groups.flatMap(group => group.challenges.map(c => [sampleId(manifest, target, group, c), c] as const)))
  for (const id of questions.keys()) {
    if (!rows.some(row => row.sample_id === id && row.status === 'accepted')) throw new Error(`Incomplete direct holdout: ${id}`)
    const attempts = history.filter(row => row.sample_id === id).map(row => row.attempt)
    starts[id] = Math.max(0, ...attempts) + 1
  }
  const { label, family, format, ...previous_source } = old
  manifest.models[index] = { ...target, previous_source }
  return rows.map(row => {
    const question = questions.get(row.sample_id)
    const attempt = starts[row.sample_id] + row.attempt - 1
    if (!question || row.model !== label || row.prompt !== samplePrompt(manifest, row.sample_id, attempt, question.prompt)) {
      throw new Error(`Unexpected direct holdout question: ${row.sample_id}`)
    }
    return { ...row, attested_attempt: row.attempt, attempt }
  })
}

// The high-effort answers stay in the batch: they are only for the cross-effort check.
async function importHoldout(directory?: string, mode?: string) {
  if (!directory || (mode && mode !== '--switch-to-direct')) throw new Error('Usage: bun cli/attested/import-holdout.ts data/collections/BATCH [--switch-to-direct]')
  const run: RunInfo = await json(join(directory, 'run.json'))
  const manifest: Manifest = await json(manifestPath)
  const { label } = run.holdout_target
  if (!mode && manifest.models.some(model => model.label === label)) throw new Error(`holdout/manifest.json already has ${label}. To switch from OpenRouter to a signed direct batch, use --switch-to-direct.`)
  let rows = await readHoldout(directory, run.effort)
  if (rows.some(row => row.test_set_id !== manifest.id)) throw new Error('The batch was collected with another holdout suite.')

  if (mode === '--switch-to-direct') rows = await switchToDirect(manifest, run.holdout_target, rows)
  else manifest.models.push(run.holdout_target)
  await save(manifestPath, manifest)
  await appendFile(samplesPath, rows.map(row => JSON.stringify(row) + '\n').join(''))
  console.log(`Added ${rows.length} answers for ${label}. Run bun run holdout:evaluate.`)
}
await importHoldout(process.argv[2], process.argv[3]).catch((error: Error) => { console.error(error.message); process.exitCode = 1 })
