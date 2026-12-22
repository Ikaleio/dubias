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
  return { channel, endpoint, versions, ...(deployment ? { deployment } : {}) }
}

// An optional ARM snapshot can corroborate the deployment alias at PR review.
async function azureDeployment(scope: string, deployment: string) {
  const token = process.env.AZURE_ARM_TOKEN
  if (!token || !scope.startsWith('/subscriptions/')) return
  const read = async (path: string) => {
    const url = 'https://management.azure.com' + path + '?api-version=2025-06-01'
    const response = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(20000) })
    if (!response.ok) throw new Error('ARM read failed')
    const info = await response.json()
    assert(info.id.toLowerCase() === path.toLowerCase())
    return info.properties
  }
  try {
    const [account, details] = await Promise.all([read(scope), read(scope + '/deployments/' + deployment)])
    const { format, name, version } = details.model
    return { domain: account.customSubDomainName, model: { format, name, version } }
  } catch { /* Record the missing evidence without exposing the resource ID. */ }
  console.warn('Azure deployment metadata unavailable. Only inference responses will be recorded.')
}

export async function direct(target: Target, accessToken?: () => Promise<string>) {
  const url = new URL(target.endpoint)
  const vertex = target.channel.startsWith('google-vertex/')
  let azure
  if (vertex) {
    const project = cloudScope()
    assert(/^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[0-9]{6,20})$/.test(project), 'Invalid Google Cloud project')
    url.pathname = url.pathname.replace('/projects/redacted/', '/projects/' + project + '/')
  }
  if (target.deployment) {
    const scope = cloudScope()
    const snapshot = await azureDeployment(scope, target.deployment)
    const account = snapshot?.domain || scope.split('/').at(-1)!
    assert(/^[a-z0-9][a-z0-9-]{0,62}$/i.test(account), 'Expected an Azure resource name or account ID')
    url.hostname = url.hostname.replace('redacted.', account + '.')
    azure = snapshot?.model
  }
  const send: CompletionTransport = async (logicalURL, config, body, signal) => {
    assert.equal(logicalURL, target.endpoint)
    assert(!('provider' in body))
    const credential = accessToken ? await accessToken() : config.apiKey
    const headers = completionHeaders(config, credential, true)
    if (vertex || target.deployment) {
      delete headers['x-goog-api-key']
      delete headers['x-api-key']
      if (vertex) delete headers['anthropic-version']
      headers.Authorization = 'Bearer ' + credential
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
    const raw = await response.text().catch(() => { throw new Error('Failed to read provider response') })
    if (raw.includes(credential)) throw new Error('Credential echoed by upstream')
    return new Response(raw, { headers: { 'Content-Type': response.headers.get('content-type') ?? '' } })
  }
  return { send, azure }
}
