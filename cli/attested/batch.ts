import { join } from 'node:path'
import type { HoldoutRecord } from '../../holdout/attempt'
import { json, jsonl, manifestPath, type Manifest, type Target as HoldoutTarget } from '../../holdout/shared'
import { loadAttempts, loadManifest, selectedAttempts } from '../sampling'

/** `run.json` at the root of a signed batch. */
export interface RunInfo {
  platform: string
  model: string
  deployment?: string
  auth: 'key' | 'github-oidc'
  effort: string
  high_effort?: string
  response_model: string
  served_model?: string
  repository?: string
  run_id?: string
  sampler?: string
  holdout_target: HoldoutTarget
}
export interface SetSummary { set: string; accepted: number; planned: number; attempts: number; errors: string[] }

export const holdoutFile = (directory: string, effort: string) => join(directory, 'holdout', effort, 'samples.jsonl')
export const readHoldout = (directory: string, effort: string): Promise<HoldoutRecord[]> => jsonl(holdoutFile(directory, effort))

/** The high effort of Claude is expensive, so its cross-effort check uses one group. */
export const holdoutGroups = (manifest: Manifest, run: RunInfo, effort: string) =>
  effort === run.high_effort && run.holdout_target.family === 'claude' ? manifest.groups.slice(0, 1) : manifest.groups

export async function summarize(directory: string): Promise<SetSummary[]> {
  const run: RunInfo = await json(join(directory, 'run.json'))
  const suite: Manifest = await json(manifestPath)
  const reference = await loadManifest(join(directory, 'reference'))
  const attempts = await loadAttempts(join(directory, 'reference'), reference)
  const errors = (rows: { error?: string }[]) => [...new Set(rows.flatMap(row => row.error?.split('\n')[0] ?? []))]
  const sets = [{ set: `reference (${run.effort})`, accepted: selectedAttempts(reference, attempts).filter(Boolean).length,
    planned: reference.tasks.length, attempts: attempts.length, errors: errors(attempts) }]
  for (const effort of [run.effort, run.high_effort]) {
    if (!effort) continue
    const rows = await readHoldout(directory, effort)
    sets.push({ set: `holdout (${effort})`, accepted: rows.filter(row => row.status === 'accepted').length,
      planned: holdoutGroups(suite, run, effort).length * 3, attempts: rows.length, errors: errors(rows) })
  }
  return sets
}
