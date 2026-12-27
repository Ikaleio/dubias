import { setTimeout as sleep } from 'node:timers/promises'
import { completionHeaders } from '../../shared/completion-request'
import type { CompletionTransport } from '../../shared/detection'
import { retryDelay } from '../limits'
import type { Target } from './platforms'

// Every credential and account identifier used by the run. Upstream error messages can repeat them.
const secrets = new Set<string>()
export function redact(text: string) {
  for (const secret of secrets) text = text.replaceAll(secret, '[REDACTED]')
  return text.replace(/\b(?:org|proj)[-_][\w-]{8,}/g, '[REDACTED]')
}

function secret(name: string) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Missing secret ${name}. Add PROVIDER_KEY, or every secret listed for GitHub sign-in on this platform.`)
  secrets.add(value)
  return value
}

interface TokenReply { value?: string; access_token?: string; expires_in?: number; accessToken?: string }

/** Reads JSON, with retries for overloads and lost connections. */
export async function fetchJson<T>(name: string, url: string | URL, init: RequestInit): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) }).catch(() => undefined)
    if (response?.ok) return await response.json() as T
    if (attempt === 4 || (response && response.status !== 429 && response.status < 500)) {
      throw new Error(`${name} failed: ${response ? `HTTP ${response.status} ${redact(await response.text())}` : 'no response'}`)
    }
    await sleep(retryDelay(attempt))
  }
}
const request = fetchJson<TokenReply>
const post = (name: string, url: string, body: object, headers = {}) =>
  request(name, url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

/** Identity token of this job. Providers accept each one once, so every exchange asks for a new one. */
async function githubToken(audience: string) {
  const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL ?? '')
  url.searchParams.set('audience', audience)
  const { value } = await request('GitHub identity token', url, { headers: { Authorization: 'Bearer ' + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN } })
  return value
}

/** How GitHub names this run to other platforms. New repositories have numeric IDs in it, so contributors copy it instead of writing it. */
async function githubSubject() {
  const [, payload = ''] = (await githubToken('dubias'))?.split('.') ?? []
  const { sub }: { sub: string } = JSON.parse(Buffer.from(payload, 'base64url').toString())
  return sub
}

const exchanges: Record<string, () => Promise<TokenReply>> = {
  // https://developers.openai.com/api/reference/workload-identity-federation
  openai: async () => post('OpenAI sign-in', 'https://auth.openai.com/oauth/token', {
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
    identity_provider_id: secret('OPENAI_IDENTITY_PROVIDER_ID'),
    service_account_id: secret('OPENAI_SERVICE_ACCOUNT_ID'),
    subject_token: await githubToken('https://api.openai.com/v1'),
  }),
  // https://platform.claude.com/docs/en/manage-claude/wif-reference
  anthropic: async () => post('Claude sign-in', 'https://api.anthropic.com/v1/oauth/token', {
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    federation_rule_id: secret('ANTHROPIC_FEDERATION_RULE_ID'),
    organization_id: secret('ANTHROPIC_ORGANIZATION_ID'),
    ...(process.env.ANTHROPIC_WORKSPACE_ID ? { workspace_id: secret('ANTHROPIC_WORKSPACE_ID') } : {}),
    assertion: await githubToken('https://api.anthropic.com'),
  }),
  // https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines
  'google-cloud': async () => {
    const provider = secret('GOOGLE_WORKLOAD_IDENTITY_PROVIDER'), account = secret('GOOGLE_SERVICE_ACCOUNT')
    const scope = 'https://www.googleapis.com/auth/cloud-platform'
    const { access_token } = await post('Google Cloud sign-in', 'https://sts.googleapis.com/v1/token', {
      grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt',
      requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token',
      audience: '//iam.googleapis.com/' + provider, scope,
      subjectToken: await githubToken('https://iam.googleapis.com/' + provider),
    })
    const { accessToken } = await post('Google service account sign-in',
      `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(account)}:generateAccessToken`,
      { scope: [scope], lifetime: '3600s' }, { Authorization: 'Bearer ' + access_token })
    return { access_token: accessToken, expires_in: 3600 }
  },
  // https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow
  azure: async () => request('Microsoft Entra sign-in', `https://login.microsoftonline.com/${encodeURIComponent(secret('AZURE_TENANT_ID'))}/oauth2/v2.0/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials', client_id: secret('AZURE_CLIENT_ID'), scope: 'https://ai.azure.com/.default',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await githubToken('api://AzureADTokenExchange') ?? '',
    }),
  }),
}

/** Concurrent requests share one exchange. The token is replaced after three quarters of its lifetime. */
function tokenSource(exchange: () => Promise<TokenReply>) {
  let token = '', renewAt = 0, pending: Promise<void> | undefined
  return async () => {
    if (Date.now() >= renewAt) {
      pending ??= exchange().then(reply => {
        if (!reply.access_token || !reply.expires_in) throw new Error('Sign-in returned no usable token.')
        token = reply.access_token
        secrets.add(token)
        renewAt = Date.now() + reply.expires_in * 750
      }).finally(() => { pending = undefined })
      await pending
    }
    return token
  }
}

/** The contributor's project or resource goes into the address, so it must not be able to change the host or path. */
function account(platform: string) {
  const name = { 'google-cloud': 'GOOGLE_CLOUD_PROJECT', azure: 'AZURE_RESOURCE' }[platform]
  if (!name) return ''
  const value = secret(name)
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(value)) throw new Error(`${name} must be the plain ${platform === 'azure' ? 'resource name' : 'project ID'}, not a URL or path.`)
  return value
}

export interface Connection {
  auth: 'key' | 'github-oidc'
  transport: CompletionTransport
}

/** Signs in to the target platform, with PROVIDER_KEY if it is set and otherwise with the job's GitHub identity. */
export async function connect({ platform, config }: Target): Promise<Connection> {
  const { 'x-api-key': _anthropic, 'x-goog-api-key': _google, Authorization: _bearer, ...common } = completionHeaders(config, '', true)
  if (platform === 'google-cloud') delete common['anthropic-version'] // Google takes the version in the body.
  if (platform === 'openrouter' && config.format === 'responses') common['X-OpenRouter-Metadata'] = 'enabled'

  const key = process.env.PROVIDER_KEY?.trim() ? secret('PROVIDER_KEY') : ''
  if (key && platform === 'google-cloud') throw new Error('google-cloud has no API keys. Remove PROVIDER_KEY and set up GitHub sign-in.')
  if (!key && !exchanges[platform]) throw new Error(`Missing secret PROVIDER_KEY. ${platform} only accepts API keys.`)
  // Printed before anything is checked: contributors need it to set up the platform.
  if (!key) console.log('::notice title=GitHub Subject::' + await githubSubject())
  const token = key ? undefined : tokenSource(exchanges[platform])
  const credential = async (): Promise<Record<string, string>> => {
    if (token) return { Authorization: 'Bearer ' + await token() }
    if (platform === 'azure') return { 'api-key': key }
    const { 'Content-Type': _type, Accept: _accept, 'anthropic-version': _version, ...headers } = completionHeaders(config, key, true)
    return headers
  }
  const own = account(platform)
  await credential()

  return {
    auth: key ? 'key' : 'github-oidc',
    transport: async (url, _config, body, signal) => {
      const headers = { ...common, ...await credential() }
      // Bun drops a connection after five silent minutes, and hidden reasoning can take longer. `signal` limits the time instead.
      const init = { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error', timeout: false } as RequestInit
      const response = await fetch(own ? url.replace('redacted', own) : url, init)
        .catch(error => { throw new Error(redact(String(error?.message ?? error))) })
      if (response.ok) return response
      return new Response(redact(await response.text()), { status: response.status, headers: response.headers })
    },
  }
}
