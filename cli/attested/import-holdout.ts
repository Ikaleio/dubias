import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { json, manifestPath, samplesPath, save, type Manifest } from '../../holdout/shared'
import { readHoldout, type RunInfo } from './batch'

// The high-effort answers stay in the batch: they are only for the cross-effort check.
async function importHoldout(directory?: string) {
  if (!directory) throw new Error('Usage: bun cli/attested/import-holdout.ts data/collections/BATCH')
  const run: RunInfo = await json(join(directory, 'run.json'))
  const manifest: Manifest = await json(manifestPath)
  const { label } = run.holdout_target
  if (manifest.models.some(model => model.label === label)) throw new Error(`holdout/manifest.json already has ${label}. Follow the channel change steps in AGENTS.md.`)
  const rows = await readHoldout(directory, run.effort)
  if (rows.some(row => row.test_set_id !== manifest.id)) throw new Error('The batch was collected with another holdout suite.')

  manifest.models.push(run.holdout_target)
  await save(manifestPath, manifest)
  await appendFile(samplesPath, rows.map(row => JSON.stringify(row) + '\n').join(''))
  console.log(`Added ${rows.length} answers for ${label}. Run bun run holdout:evaluate.`)
}
await importHoldout(process.argv[2]).catch((error: Error) => { console.error(error.message); process.exitCode = 1 })
