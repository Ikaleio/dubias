import { strict as assert } from 'node:assert'

export function authMode(task: string, mode = 'api-key') {
  assert(mode === 'api-key' || (mode === 'openai-wif' && task === 'openai'),
    'OpenAI WIF is only available for direct OpenAI requests')
  return mode
}

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error('Missing ' + name)
  return value
}

// Keep token responses and request headers out of provider traces and errors.
async function request(name: string, url: URL | string, init: RequestInit) {
  const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) })
    .catch(() => { throw new Error(name + ' request failed') })
  if (!response.ok) throw new Error(name + ' HTTP ' + response.status)
  return response.json().catch(() => { throw new Error(name + ' returned invalid JSON') })
}

async function exchange() {
  const identity_provider_id = required('OPENAI_IDENTITY_PROVIDER_ID')
  const service_account_id = required('OPENAI_SERVICE_ACCOUNT_ID')
  const url = new URL(required('ACTIONS_ID_TOKEN_REQUEST_URL'))
  url.searchParams.set('audience', 'https://api.openai.com/v1')
  const { value: subject_token } = await request('GitHub OIDC', url, {
    headers: { Authorization: 'Bearer ' + required('ACTIONS_ID_TOKEN_REQUEST_TOKEN') },
  })
  if (!subject_token) throw new Error('GitHub OIDC returned no token')
  const { access_token, expires_at } = await request('OpenAI WIF exchange', 'https://auth.openai.com/oauth/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      subject_token, identity_provider_id, service_account_id,
    }),
  })
  const lifetime = expires_at * 1000 - Date.now()
  if (typeof access_token !== 'string' || !access_token || !(lifetime > 0)) throw new Error('OpenAI returned no usable WIF token')
  return { token: access_token, renewAt: expires_at * 1000 - Math.min(60_000, lifetime / 4) }
}

// All concurrent samples share one exchange, including when the token expires.
export function openaiAccessToken() {
  let current: Awaited<ReturnType<typeof exchange>> | undefined
  let renewing: ReturnType<typeof exchange> | undefined
  return async () => {
    if (!current || Date.now() >= current.renewAt) {
      renewing ??= exchange().finally(() => { renewing = undefined })
      current = await renewing
    }
    return current.token
  }
}
