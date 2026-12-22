import { appendFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { readCompletion } from '../../shared/completion'
import { COMPLETION_TIMEOUT_MS } from '../../shared/completion-request'
import type { CompletionTransport } from '../../shared/detection'
import type { CodedError } from '../../shared/types'
import { collectAttempt } from '../../holdout/attempt'
import { json, manifestPath, sampleId, sourceHashes, type Manifest } from '../../holdout/shared'
import { retryDelay } from '../limits'
import { collect, createManifest, loadManifest, plannedBody } from '../sampling'
import { missing, readJson, saveJson } from '../storage'
import { traceTransport } from '../trace'
import { connect } from './auth'
import { holdoutFile, holdoutGroups, readHoldout, summarize, type RunInfo } from './batch'
import { targetFor, type Target } from './platforms'

const directory = 'attested', reference = join(directory, 'reference')
const maxAttempts = 5
// "Re-run failed jobs" restores the previous batch and may spend this many attempts again.
const rerun = Number(process.env.GITHUB_RUN_ATTEMPT || 1)
// The job is killed after 120 minutes. Stop earlier so that the answers collected so far are signed.
const deadline = AbortSignal.timeout(110 * 60_000)
// 64,000 tokens at 40 tokens per second.
const highTimeout = 27 * 60_000

/** One short request. It shows whether the account can use the model and which model name the platform reports. */
async function preflight({ endpoint, config, channel }: Target, transport: CompletionTransport) {
  const send = await traceTransport(join(directory, 'preflight', String(rerun)), transport)
  for (let attempt = 1; ; attempt++) {
    let response: Response | undefined
    try {
      const body = plannedBody(config, channel, false, 'Reply with the word OK.', '')
      response = await send(endpoint, config, body, AbortSignal.any([deadline, AbortSignal.timeout(COMPLETION_TIMEOUT_MS)]))
      const { responseModel } = await readCompletion(response, config.format)
      if (!responseModel) throw new Error('The platform did not report a model name.')
      return { responseModel, servedModel: response.headers.get('x-ms-served-model') ?? undefined }
    } catch (error) {
      const status = (error as CodedError).httpStatus
      if (attempt === maxAttempts || (status && status < 500 && status !== 429)) throw error
      await sleep(retryDelay(attempt, status, response?.headers.get('retry-after')))
    }
  }
}

async function start() {
  const { PLATFORM = '', MODEL = '', DEPLOYMENT, EFFORT, HIGH_EFFORT } = process.env
  const target = await targetFor({ platform: PLATFORM, model: MODEL.trim(), deployment: DEPLOYMENT || undefined, effort: EFFORT, highEffort: HIGH_EFFORT })
  const connection = connect(target)
  await connection.signIn()
  const { responseModel, servedModel } = await preflight(target, connection.transport)
  const matches = (reported: string, requested: string) => reported.startsWith(requested.replace('@', '-'))
  // An Azure deployment can have any name, so the body may repeat that name while the header reports the model.
  if (servedModel ? !matches(servedModel, target.model) : !matches(responseModel, target.model) && !matches(responseModel, target.config.model)) {
    throw new Error(`You entered ${target.model}, but the platform answered as ${servedModel ?? responseModel}. Enter the model ID that the platform reports.`)
  }
  console.log(`${target.platform} answered as ${servedModel ?? responseModel}. Reference label: ${target.label}.`)
  return { target, connection, responseModel, servedModel }
}
const { target, connection, responseModel, servedModel } = await start().catch((error: Error) => {
  console.error('::error::' + error.message.replaceAll('\n', '%0A'))
  process.exit(1)
})
const { config, channel, endpoint, label, family, familyName, effort, highEffort } = target

const saved = await readJson<RunInfo>(join(directory, 'run.json')).catch(error => { if (!missing(error)) throw error })
const run: RunInfo = saved ?? {
  platform: target.platform, model: target.model, deployment: target.deployment, auth: connection.auth, effort, high_effort: highEffort,
  response_model: responseModel, served_model: servedModel,
  repository: process.env.GITHUB_REPOSITORY, run_id: process.env.GITHUB_RUN_ID, sampler: process.env.SAMPLER_SHA,
  holdout_target: {
    label, api_model: config.model, canonical_slug: responseModel, family, format: config.format,
    ...(effort === 'default' ? {} : { reasoning_override: { effort } }), trust_basis: 'attested-github-actions',
    ...(target.platform === 'openrouter'
      ? { provider_override: { only: [channel.slice('openrouter/'.length)], allow_fallbacks: false } }
      : { source_kind: 'original-channel', endpoint, source_channel: channel }),
  },
}
const manifest = saved ? await loadManifest(reference) : createManifest(config, {
  label, family, family_name: familyName, channel, response_models: [...new Set([config.model, responseModel])],
}, 36, false)
if (!saved) {
  await saveJson(join(reference, 'manifest.json'), manifest)
  await saveJson(join(directory, 'run.json'), run)
}

await collect(reference, manifest, '', Math.min(20, maxAttempts * rerun), deadline, connection.transport, 6, ({ event, attempts, selected, current }) => {
  if (event !== 'attempt') return
  const last = attempts.find(row => row.challenge_id === current?.challenge && row.attempt === current.attempt)
  console.log(`Reference ${selected}/${manifest.tasks.length}: ${last?.challenge_id} attempt ${last?.attempt} ${last?.status}${last?.error ? ` (${last.error})` : ''}`)
})

const suite: Manifest = await json(manifestPath)
const hashes = await sourceHashes()
async function collectHoldout(effort: string) {
  const high = effort === run.high_effort
  const rows = await readHoldout(directory, effort)
  // Overloads and lost connections cost nothing. Loops, timeouts and short answers do, most of all at the high effort.
  const answerLimit = (high ? family === 'claude' ? 1 : 2 : 3) * rerun
  await mkdir(dirname(holdoutFile(directory, effort)), { recursive: true })
  let halted = false
  await Promise.all(holdoutGroups(suite, run, effort).flatMap(group => group.challenges.map(async challenge => {
    const previous = rows.filter(row => row.sample_id === sampleId(suite, run.holdout_target, group, challenge))
    let answers = previous.filter(row => row.http_status === 200).length
    for (let n = 1; n <= maxAttempts && answers < answerLimit; n++) {
      if (halted || deadline.aborted || previous.some(row => row.status === 'accepted')) return
      const body = plannedBody(config, channel, false, challenge.prompt, '', effort)
      if (high && config.format === 'gemini') body.generationConfig = { ...body.generationConfig as object, maxOutputTokens: target.highOutput }
      else if (high) body[config.format === 'responses' ? 'max_output_tokens' : 'max_tokens'] = target.highOutput
      const { record, retryable, timedOut, halted: stop, retryAfter } = await collectAttempt({
        manifest: suite, target: run.holdout_target, group, challenge, attempt: previous.length + 1, prompt: challenge.prompt,
        url: endpoint, config: { ...config, effort }, body, transport: connection.transport,
        run: { id: `github-${run.repository}-${run.run_id}`, source_hashes: hashes },
        directory: dirname(holdoutFile(directory, effort)), root: directory, timeout: high ? highTimeout : undefined, signal: deadline,
      })
      previous.push(record)
      await appendFile(holdoutFile(directory, effort), JSON.stringify(record) + '\n')
      console.log(`Holdout ${effort}: ${group.id} ${challenge.id.slice(0, 7)} attempt ${record.attempt} ${record.status}${record.error ? ` (${record.error})` : ''}`)
      // The platform refused this kind of request; the remaining questions would get the same reply.
      halted ||= stop || [400, 403, 404].includes(record.http_status ?? 0)
      if (record.status === 'accepted') return
      if (!retryable || timedOut) answers++
      if (n < maxAttempts && answers < answerLimit) await sleep(retryDelay(n, record.http_status, retryAfter))
    }
  })))
}
await collectHoldout(effort)
if (highEffort) await collectHoldout(highEffort)

const sets = await summarize(directory)
const complete = sets.every(set => set.accepted === set.planned)
console.table(sets.map(({ set, accepted, planned, attempts }) => ({ set, answers: `${accepted}/${planned}`, attempts })))
if (process.env.GITHUB_STEP_SUMMARY) {
  const url = `https://github.com/${run.repository}/actions/runs/${run.run_id}`
  const form = 'https://github.com/Ikaleio/dubias/new/main?' + new URLSearchParams({ filename: `submissions/${run.run_id}.md`, value: url })
  await appendFile(process.env.GITHUB_STEP_SUMMARY, [
    `### ${label} through ${target.platform}`, '',
    '| Set | Answers | Attempts | Errors |', '| --- | --- | --- | --- |',
    ...sets.map(set => `| ${set.set} | ${set.accepted}/${set.planned} | ${set.attempts} | ${set.errors.join('<br>').replaceAll('|', '\\|')} |`), '',
    ...(complete ? [] : ['Some answers are missing. **Re-run failed jobs** requests only those. Do not choose **Re-run all jobs**: GitHub then deletes the answers and every question is asked again. You can also submit the batch as it is.', '']),
    `**[Submit this run to Dubias](${form})**`, '',
  ].join('\n'))
}
if (!complete) process.exitCode = 1
