import { strict as assert } from 'node:assert'
import { completionHeaders } from '../../shared/completion-request'
import type { CompletionTransport } from '../../shared/detection'
import type { Target } from './targets'

function cloudScope() {
  const resource = process.env.CLOUD_RESOURCE
  assert(resource, 'Missing cloud resource')
  return resource
}

export function publicIdentity(target: Target) {
  const { channel, endpoint, versions, deployment } = target
  return { channel, endpoint, versions, ...(deployment ? { deployment, format: 'OpenAI', version: '2026-10-26' } : {}) }
}

// The public deployment name is only an alias. Check both its account endpoint
// and the underlying deployment with ARM credentials, before and after sampling.
async function azureHost(target: Target) {
  const token = process.env.AZURE_ARM_TOKEN
  const scope = cloudScope()
  assert(token && !/\s/.test(token), 'Missing Azure management token')
  assert(/^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[\w.-]+\/providers\/Microsoft\.CognitiveServices\/accounts\/[a-zA-Z0-9-]+$/i.test(scope), 'Invalid account resource ID')
  const read = async (suffix: string) => {
    const url = 'https://management.azure.com' + scope + suffix + '?api-version=2025-06-01'
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(20000) })
    assert(r.ok, 'Azure resource read failed: ' + r.status)
    const info = await r.json()
    assert(info.id?.toLowerCase() === (scope + suffix).toLowerCase(), 'ARM resource mismatch')
    return info.properties
  }
  const account = await read('')
  const domain = account.customSubDomainName
  assert(typeof domain === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/i.test(domain), 'Expected an Azure OpenAI subdomain')
  const deployment = await read('/deployments/' + target.deployment)
  const { model, provisioningState } = deployment
  assert(provisioningState === 'Succeeded' && model.format === 'OpenAI' && model.name === target.label &&
    model.version === '2026-10-26' && !model.source && !model.sourceAccount, 'Unapproved Azure model or version')
  return domain + '.openai.azure.com'
}

export async function direct(target: Target) {
  const url = new URL(target.endpoint)
  if (target.task === 'vertex') {
    const project = cloudScope()
    assert(/^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[0-9]{6,20})$/.test(project), 'Invalid Google Cloud project')
    url.pathname = url.pathname.replace('/projects/redacted/', '/projects/' + project + '/')
  }
  if (target.task === 'azure') url.hostname = await azureHost(target)
  const send: CompletionTransport = async (logicalURL, config, body, signal) => {
    assert.equal(logicalURL, target.endpoint)
    assert(!('provider' in body))
    const headers = completionHeaders(config, config.apiKey, true)
    if (target.task === 'vertex') {
      delete headers['x-goog-api-key']
      headers.Authorization = 'Bearer ' + config.apiKey
    }
    let response: Response
    try {
      response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error' })
    } catch { throw new Error('Direct platform request failed') }
    // Error messages can echo resource paths and credentials. Preserve the status only.
    if (!response.ok) {
      await response.body?.cancel()
      return Response.json({ error: { message: 'Provider HTTP ' + response.status } }, { status: response.status })
    }
    const raw = await response.text()
    if (raw.includes(config.apiKey)) throw new Error('Credential echoed by upstream')
    return new Response(raw, { headers: { 'Content-Type': response.headers.get('content-type') ?? '' } })
  }
  return { send, finish: async () => {
    if (target.task === 'azure') assert(url.hostname === await azureHost(target), 'Azure deployment changed')
  } }
}
