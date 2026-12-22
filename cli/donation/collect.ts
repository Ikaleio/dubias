import { strict as assert } from 'node:assert'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readCompletion } from '../../shared/completion'
import { COMPLETION_TIMEOUT_MS } from '../../shared/completion-request'
import { parseNumbers } from '../../shared/fingerprint-core.js'
import { enroll } from '../enrollment'
import { collect, selectedAttempts } from '../sampling'
import { atomicWrite, saveJson } from '../storage'
import { traceTransport } from '../trace'
import { estimate, reference, validation } from './plan'
import { targetFor } from './targets'
import { direct, publicIdentity } from './direct'
import { checkResponse, checkRoute, finalResponse, generation, publicRoute, send } from './router'
import { inspect } from './inspect'

const dir = 'donation'
const key = process.env.PROVIDER_KEY
assert(key && !/\s/.test(key), 'Expected a single API key')
await mkdir(dir)
const target = targetFor(process.env.DONATION_TASK ?? 'openrouter', process.env.AZURE_DEPLOYMENT)
const { config, efforts, endpoint, label } = target
const platform = target.task === 'openrouter' ? null : await direct(target)
const plan = reference(target)
const batch = join(dir, 'reference')
await saveJson(join(batch, 'manifest.json'), plan)
await saveJson(join(dir, 'plan.json'), {
  caller: process.env.GITHUB_REPOSITORY, commit: process.env.GITHUB_SHA, signer: process.env.SIGNER_SHA,
  run: process.env.GITHUB_RUN_ID, job: process.env.CHECK_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
  model: label, task: target.task, deployment: target.deployment,
  route: platform ? publicIdentity(target) : await publicRoute(), estimates: await estimate(target),
})

// Keep the full stream and the independent platform receipt for each generation.
// Route failures stop all collection; never substitute another provider.
const controller = new AbortController()
const pending: Promise<void>[] = []
const transport: typeof send = async (url, cfg, body, signal) => {
  if (platform) return platform.send(url, cfg, body, signal)
  const r = await send(url, cfg, body, signal)
  if (r.ok) {
    const raw = await r.clone().text()
    // A truncated generation still belongs in the trace. Let the parser record
    // the failure before applying any routing checks to completed generations.
    if (!raw.includes('"response.completed"')) return r
    const effort = (body.reasoning as {effort: string}).effort
    pending.push((async () => {
      const response = finalResponse(raw)
      if (r.headers.has('x-generation-id')) assert.equal(r.headers.get('x-generation-id'), response.id)
      checkResponse(response, effort)
      const receipt = await generation(response.id, cfg.apiKey)
      await saveJson(join(dir, 'routes', response.id + '.json'), receipt)
      checkRoute(response, receipt)
    })().catch(error => { controller.abort(error) }))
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
        if (!platform) {
          const raw = await readFile(join(path, trace, 'attempt-1.body.txt'), 'utf8')
          finalResponse(raw)
        }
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
await platform?.finish()
await enroll(batch, join(dir, 'data'), false)
const report = await inspect(dir)
await saveJson(join(dir, 'report.json'), report)
console.table(report.usage)
