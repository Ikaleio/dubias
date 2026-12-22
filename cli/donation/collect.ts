import { strict as assert } from 'node:assert'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readCompletion } from '../../shared/completion'
import { COMPLETION_TIMEOUT_MS } from '../../shared/completion-request'
import { parseNumbers } from '../../shared/fingerprint-core.js'
import { enroll } from '../enrollment'
import { collect, selectedAttempts } from '../sampling'
import { atomicWrite, saveJson } from '../storage'
import { traceTransport } from '../trace'
import { config, efforts, endpoint, estimate, label, reference, validation } from './plan'
import { checkResponse, checkRoute, finalResponse, generation, publicRoute, send } from './router'
import { inspect } from './inspect'

const dir = 'donation'
const key = process.env.PROVIDER_KEY
assert(key && !/\s/.test(key), 'Expected a single API key')
await mkdir(dir)
const plan = reference()
const batch = join(dir, 'reference')
await saveJson(join(batch, 'manifest.json'), plan)
await saveJson(join(dir, 'plan.json'), {
  caller: process.env.GITHUB_REPOSITORY, commit: process.env.GITHUB_SHA, signer: process.env.SIGNER_SHA,
  run: process.env.GITHUB_RUN_ID, job: process.env.CHECK_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
  model: label, route: await publicRoute(), estimates: await estimate(),
})

// Keep the full stream and the independent platform receipt for each generation.
// Route failures stop all collection; never substitute another provider.
const controller = new AbortController()
const pending: Promise<void>[] = []
const transport: typeof send = async (url, cfg, body, signal) => {
  const r = await send(url, cfg, body, signal)
  if (r.ok) {
    const response = finalResponse(await r.clone().text())
    const effort = (body.reasoning as {effort: string}).effort
    pending.push((async () => {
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
  const rows = []
  for (const task of await validation(effort)) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      controller.signal.throwIfAborted()
      const trace = 'trace/' + task.challenge_id + '/' + attempt
      const request = await traceTransport(join(path, trace), transport)
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(COMPLETION_TIMEOUT_MS)])
      const info = { ...task, model: label, attempt, trace, purpose: 'holdout', effort }
      try {
        const r = await request(endpoint, { ...config, effort, apiKey }, task.request, signal)
        const result = await readCompletion(r, 'responses', undefined, undefined, task.expected_count)
        const count = parseNumbers(result.text).length
        assert(count >= Math.max(80, Math.ceil(task.expected_count * .55)))
        rows.push({ ...info, status: 'accepted', text: result.text, response_id: result.responseId, parsed_count: count })
        break
      } catch (error) {
        rows.push({ ...info, status: 'failed' })
        if (attempt === 2 || controller.signal.aborted) throw error
      } finally {
        await atomicWrite(join(path, 'samples.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n')
      }
    }
  }
}

try {
  const attempts = await collect(batch, plan, key, 2, controller.signal, transport, 3, status => {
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
await enroll(batch, join(dir, 'data'), false)
const report = await inspect(dir)
await saveJson(join(dir, 'report.json'), report)
console.table(report.usage)
