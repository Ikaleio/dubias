import { strict as assert } from 'node:assert'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readCompletion } from '../../shared/completion'
import { COMPLETION_TIMEOUT_MS } from '../../shared/completion-request'
import { parseNumbers } from '../../shared/fingerprint-core.js'
import { collect, selectedAttempts } from '../sampling'
import { atomicWrite, saveJson } from '../storage'
import { traceTransport } from '../trace'
import { reference, validation } from './plan'
import { targetFor } from './targets'
import { direct, publicIdentity } from './direct'
import { finalResponse, generation, routerIdentity, send } from './router'
import { authMode, openaiAccessToken } from './auth'

const dir = 'donation'
const controller = new AbortController()
const target = targetFor(process.env.DONATION_TASK ?? 'openrouter', process.env.AZURE_DEPLOYMENT)
const auth = authMode(target.task, process.env.DONATION_AUTH)
const accessToken = auth === 'openai-wif' ? openaiAccessToken() : undefined
// Keep short-lived credentials out of the sampler config and trace recorder.
const key = accessToken ? '' : process.env.PROVIDER_KEY ?? ''
if (accessToken) await accessToken()
else assert(key && !/\s/.test(key), 'Missing or invalid PROVIDER_KEY')
const { config, efforts, endpoint, label } = target
const platform = target.task === 'openrouter' ? null : await direct(target, accessToken && (async () => {
  try { return await accessToken() }
  catch (error) { controller.abort(error); throw error }
}))
await mkdir(dir)
const plan = reference(target)
const batch = join(dir, 'reference')
await saveJson(join(batch, 'manifest.json'), plan)
await saveJson(join(dir, 'plan.json'), {
  caller: process.env.GITHUB_REPOSITORY, commit: process.env.GITHUB_SHA, signer: process.env.SIGNER_SHA,
  run: process.env.GITHUB_RUN_ID, job: process.env.CHECK_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
  schema: 2, model: label, task: target.task, deployment: target.deployment, auth,
  route: platform ? publicIdentity(target) : routerIdentity, azure: platform?.azure,
})

// Capture private receipts while the donor key is available. Reconcile them at PR review.
const pending: Promise<void>[] = []
const transport: typeof send = async (url, cfg, body, signal) => {
  if (platform) return platform.send(url, cfg, body, signal)
  const r = await send(url, cfg, body, signal)
  if (r.ok) {
    const copy = r.clone()
    pending.push((async () => {
      const { id } = finalResponse(await copy.text())
      const receipt = await generation(id, cfg.apiKey)
      await saveJson(join(dir, 'routes', id + '.json'), receipt)
    })().catch(() => { console.warn('OpenRouter receipt unavailable. Check the trace at review.') }))
  }
  return r
}

async function holdout(effort: string, apiKey: string) {
  const path = join(dir, 'holdout', effort)
  const tasks = await validation(target, effort)
  const records = tasks.map(() => [] as object[])
  const jobs = tasks.map(async (task, i) => {
    const rows = records[i]
    const limit = target.family === 'claude' && effort === target.upper ? 1 : 2
    for (let attempt = 1; attempt <= limit; attempt++) {
      controller.signal.throwIfAborted()
      const trace = 'trace/' + task.challenge_id + '/' + attempt
      const request = await traceTransport(join(path, trace), transport)
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(effort === 'max' ? 600_000 : COMPLETION_TIMEOUT_MS)])
      const info = { ...task, model: label, attempt, trace, purpose: 'holdout', effort }
      try {
        const r = await request(endpoint, { ...config, effort, apiKey }, task.request, signal)
        const result = await readCompletion(r, config.format, undefined, undefined, task.expected_count)
        assert(result.responseId && target.versions.some(v => v === result.responseModel), 'Holdout model mismatch')
        const count = parseNumbers(result.text).length
        assert(count >= Math.max(80, Math.ceil(task.expected_count * .55)))
        rows.push({ ...info, status: 'accepted', text: result.text, response_id: result.responseId, parsed_count: count })
        console.log('Accepted', effort, task.group_id, task.challenge_id)
        break
      } catch (error) {
        const code = (error as { code?: string }).code ?? 'invalid_response'
        console.log('Failed', effort, task.group_id, task.challenge_id, attempt, code)
        rows.push({ ...info, status: 'failed', code })
        if (attempt === limit || controller.signal.aborted || (error as any).httpStatus === 401 ||
            (error as Error).message === 'Holdout model mismatch') throw error
      }
    }
  })
  const results = await Promise.allSettled(jobs)
  await atomicWrite(join(path, 'samples.jsonl'), records.flat().map(row => JSON.stringify(row)).join('\n') + '\n')
  const failure = results.find(r => r.status === 'rejected')
  if (failure) throw failure.reason
}

try {
  const attempts = await collect(batch, plan, key, 2, controller.signal, transport, 6, status => {
    if (status.event === 'attempt') console.log('Reference', status.selected, '/', plan.tasks.length)
  })
  controller.signal.throwIfAborted()
  assert(selectedAttempts(plan, attempts).every(Boolean), 'Incomplete reference batch')
  for (const effort of efforts) {
    console.log('Collecting paired holdout:', effort)
    await holdout(effort, key)
  }
} finally {
  await Promise.all(pending)
  controller.signal.throwIfAborted()
}
