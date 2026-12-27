// @ts-check
/**
 * Dubias API proxy: an HTTPS forwarding proxy for LLM API requests whose endpoint does not allow browser CORS.
 * This single file is a complete Cloudflare Worker (`export default { fetch }`). The shared site entry point
 * `api/proxy.ts` and the Vite dev server import `proxyRequest`, so every deployment runs the same code.
 *
 * Request: POST with `Authorization: Bearer <upstream key>` and a JSON body `{ url, format, body, headers? }`, where `url` is the
 * complete upstream endpoint and `format` is `openai`, `responses`, `anthropic` or `gemini`. Set `method` to `GET` and
 * point `url` at a `/models` endpoint to list models instead of sending a completion; `after_id` is an optional
 * pagination cursor, and `after_param` may be `after_id` (the default), `starting_after`, `page_token`, `pageToken`,
 * or `cursor`. The site entry point also validates detection inputs. JSON and SSE bodies stream back unchanged.
 * The proxy follows no redirects, forwards no cookies and stores no keys.
 *
 * Cross-origin callers must be listed in `ALLOWED_ORIGINS` (comma-separated origins, or `*`). Same-origin calls, as
 * from a Pages deployment of the web app, need no configuration.
 *
 * The Workers runtime treats every named export of this module as an entrypoint and accepts only functions and
 * handlers, so the module exports functions and keeps its constants private.
 */

/** Deadline of one upstream request, equal to COMPLETION_TIMEOUT_MS of the clients in `shared/completion-request.ts`. */
const UPSTREAM_TIMEOUT_MS = 250_000
/** Used when a Worker has no ALLOWED_ORIGINS variable, as after a Playground deploy; `wrangler.json` sets the same value. */
const DEFAULT_ALLOWED_ORIGINS = 'https://lm.ikale.io'
/** Beta header that the Anthropic API needs for `speed`, equal to SPEED_BETA in `shared/completion-request.ts`. */
const SPEED_BETA = 'fast-mode-2026-02-01'

const MAX_BODY_BYTES = 128 * 1024
const ENDPOINT_SUFFIXES = { openai: '/chat/completions', responses: '/responses', anthropic: '/messages' }
const FORMATS = [...Object.keys(ENDPOINT_SUFFIXES), 'gemini']
const PREFLIGHT_MAX_AGE = '7200'
const MODELS_CURSOR_PARAMS = new Set(['after_id', 'starting_after', 'page_token', 'pageToken', 'cursor'])

/** @typedef {(keyof typeof ENDPOINT_SUFFIXES) | 'gemini'} Format */
/**
 * @typedef {object} ProxyOptions
 * @property {readonly string[]} [allowedOrigins]
 * @property {(format: Format, body: Record<string, unknown>) => void} [validateCompletion]
 * @property {(hostname: string) => Promise<boolean>} [allowRequest]
 */
/** @typedef {Error & { status: number }} ProxyFailure */

/** @param {number} status @param {string} message @returns {ProxyFailure} */
export const rejection = (status, message) => Object.assign(new Error(message), { status })

/** @param {unknown} error @returns {error is ProxyFailure} */
const isRejection = error => error instanceof Error && typeof (/** @type {Partial<ProxyFailure>} */ (error)).status === 'number'

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

// Use the same rules in the browser and this single-file Worker. Never echo an input value in an error.
const reservedHeaders = new Set([
  'authorization', 'api-key', 'x-api-key', 'x-goog-api-key', 'x-auth-token', 'x-access-token', 'x-goog-authuser', 'cookie', 'cookie2', 'set-cookie',
  'host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'expect', 'via',
  'origin', 'referer', 'forwarded', 'x-real-ip', 'true-client-ip', 'x-client-ip', 'x-original-url', 'x-rewrite-url',
  'accept-charset', 'accept-encoding', 'x-forwarded', 'x-original-host', 'x-original-forwarded-for',
  'date', 'dnt', 'permissions-policy', 'x-http-method', 'x-http-method-override', 'x-method-override',
])

/** @param {[string, unknown][]} entries */
export function headerOverrides(entries) {
  /** @type {Record<string, string>} */
  const result = Object.create(null)
  let bytes = 0
  if (entries.length > 16) throw rejection(400, 'header_limit')
  for (const [key, value] of entries) {
    const name = key.toLowerCase()
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(key) || typeof value !== 'string' || !/^[\x20-\x7e]+$/.test(value) ||
        !value.trim() || Object.hasOwn(result, name)) throw rejection(400, 'invalid_headers')
    if (reservedHeaders.has(name) || /^(?:cf-|sec-|content-|proxy-|x-forwarded-|x-envoy-|access-control-|x-dubias-)/.test(name)) {
      throw rejection(400, 'protected_header')
    }
    // Printable ASCII. Count each normalized "Name: Value\r\n" line.
    bytes += name.length + value.trim().length + 4
    if (bytes > 8192) throw rejection(400, 'header_limit')
    result[name] = value.trim()
  }
  return result
}

/**
 * Decides the CORS answer for a request: `same` for same-origin or originless calls (no CORS headers needed), the
 * origin string to echo for an allowed cross-origin caller, or `null` for a forbidden one.
 * @param {Request} request @param {readonly string[]} allowed @returns {string | null}
 */
function corsOrigin(request, allowed) {
  const origin = request.headers.get('origin')
  if (!origin || origin === new URL(request.url).origin) return 'same'
  return allowed.includes('*') || allowed.includes(origin) ? origin : null
}

/** @param {string} origin @returns {Record<string, string>} */
const corsHeaders = origin => origin === 'same' ? {} : { 'Access-Control-Allow-Origin': origin, 'Access-Control-Expose-Headers': 'Retry-After', Vary: 'Origin' }

/**
 * @param {number} status @param {string} message @param {string} origin
 * @param {string} [code] Machine-readable reason, which the web app turns into a hint.
 */
function failure(status, message, origin, code) {
  return Response.json({ error: code ? { message, code } : { message } }, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(status === 405 ? { Allow: 'GET, POST, OPTIONS' } : {}), ...corsHeaders(origin) },
  })
}

/** @param {Request} request @returns {Promise<Record<string, unknown>>} */
async function readPayload(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw rejection(415, 'The proxy requires a JSON request.')
  }
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
    throw rejection(413, 'The request exceeds the 128 KiB limit.')
  }
  const reader = request.body?.getReader()
  if (!reader) throw rejection(400, 'The request body is missing.')
  const decoder = new TextDecoder()
  let size = 0, text = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BODY_BYTES) {
        await reader.cancel()
        throw rejection(413, 'The request exceeds the 128 KiB limit.')
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } finally {
    reader.releaseLock()
  }
  /** @type {unknown} */
  let payload
  try { payload = JSON.parse(text) } catch { throw rejection(400, 'The request body is not valid JSON.') }
  if (!isObject(payload)) throw rejection(400, 'The request body must be an object.')
  return payload
}

/** @param {unknown} value */
function modelsCursor(value) {
  return typeof value === 'string' && /^[\w.:/+\-=%]{1,256}$/.test(value) ? value : ''
}

/** @param {unknown} value */
function modelsCursorParam(value) {
  return typeof value === 'string' && MODELS_CURSOR_PARAMS.has(value) ? value : 'after_id'
}

/** @param {unknown} value @param {Format} format @param {'completion' | 'models'} [kind] */
function upstreamUrl(value, format, kind = 'completion') {
  /** @type {URL} */
  let url
  try {
    if (typeof value !== 'string') throw new Error('not a string')
    url = new URL(value)
  } catch { throw rejection(400, 'The upstream URL is invalid.') }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) {
    throw rejection(400, 'Use an HTTPS API endpoint on port 443 without credentials or fragments.')
  }
  if (kind === 'models') {
    if (url.search || !url.pathname.endsWith('/models')) {
      throw rejection(400, 'Use a /models API endpoint without query parameters.')
    }
  } else if (format === 'gemini') {
    const method = /\/models\/[a-zA-Z0-9][a-zA-Z0-9_.-]*:(generateContent|streamGenerateContent)$/.exec(url.pathname)?.[1]
    const stream = method === 'streamGenerateContent'
    if (!method || (url.search && (!stream || url.search !== '?alt=sse'))) {
      throw rejection(400, 'Use a Gemini generation endpoint, with only ?alt=sse allowed for streaming.')
    }
    if (stream) url.search = '?alt=sse'
  } else if (url.search || !url.pathname.endsWith(ENDPOINT_SUFFIXES[format])) {
    throw rejection(400, 'Use the matching API endpoint without query parameters.')
  }
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(url.hostname)
    || /(?:^|\.)(?:localhost|local|internal)$/.test(url.hostname)) {
    throw rejection(400, 'Use a public API hostname.')
  }
  return url
}

/**
 * Handles one proxy request: CORS preflight, a GET health check for clients that test a configured proxy, or the
 * relayed POST.
 * @param {Request} request @param {ProxyOptions} [options] @returns {Promise<Response>}
 */
export async function proxyRequest(request, options = {}) {
  const origin = corsOrigin(request, options.allowedOrigins ?? [])
  if (request.method === 'OPTIONS') {
    if (origin === null) return new Response(null, { status: 403, headers: { Vary: 'Origin' } })
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders(origin), 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Max-Age': PREFLIGHT_MAX_AGE,
      },
    })
  }
  if (origin === null) return failure(403, 'This origin is not allowed to use the proxy.', 'same')
  if (request.method === 'GET') {
    return Response.json({ service: 'dubias-api-proxy', formats: FORMATS, list_models: true, custom_headers: true }, { headers: { 'Cache-Control': 'no-store', ...corsHeaders(origin) } })
  }
  if (request.method !== 'POST') return failure(405, 'Use POST for API requests.', origin)
  // Fetch metadata catches cross-site calls from browsers that omit Origin; allowed cross-origin callers are expected.
  const site = request.headers.get('sec-fetch-site')
  if (origin === 'same' && site && site !== 'same-origin' && site !== 'none') {
    return failure(403, 'Cross-origin proxy requests are not allowed.', origin)
  }
  const authorization = request.headers.get('authorization') ?? ''
  if (!/^Bearer \S+$/i.test(authorization) || authorization.length > 8192) {
    return failure(401, 'Supply an API key for the selected service.', origin)
  }
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)])
  try {
    const payload = await readPayload(request)
    const { format, body } = payload
    if (format !== 'openai' && format !== 'responses' && format !== 'anthropic' && format !== 'gemini') {
      throw rejection(400, 'The API protocol is not supported.')
    }
    if (payload.method !== undefined && payload.method !== 'GET' && payload.method !== 'POST') {
      throw rejection(400, 'Unsupported upstream method.')
    }
    const listModels = payload.method === 'GET'
    /** @type {URL} */
    let url
    /** @type {Headers} */
    let headers
    if (listModels) {
      url = upstreamUrl(payload.url, format, 'models')
      const afterId = modelsCursor(payload.after_id)
      if (afterId) url.searchParams.set(modelsCursorParam(payload.after_param), afterId)
      headers = new Headers({ Accept: 'application/json' })
      if (format === 'anthropic') {
        headers.set('x-api-key', authorization.slice(7))
        headers.set('anthropic-version', '2023-06-01')
      } else if (format === 'gemini') headers.set('x-goog-api-key', authorization.slice(7))
      else headers.set('Authorization', authorization)
    } else {
      if (!isObject(body)) throw rejection(400, 'The API request body must be an object.')
      if (format === 'gemini') {
        if (!Array.isArray(body.contents) || !body.contents.length) throw rejection(400, 'The Gemini request must contain contents.')
      } else if (typeof body.model !== 'string' || !body.model.trim() || (body.stream !== undefined && typeof body.stream !== 'boolean')) {
        throw rejection(400, 'The API request must contain a model and valid streaming option.')
      }
      url = upstreamUrl(payload.url, format)
      options.validateCompletion?.(format, body)
      const stream = format === 'gemini' ? url.pathname.endsWith(':streamGenerateContent') : body.stream
      headers = new Headers({ 'Content-Type': 'application/json', Accept: stream ? 'text/event-stream' : 'application/json' })
      if (format === 'anthropic') {
        headers.set('x-api-key', authorization.slice(7))
        headers.set('anthropic-version', '2023-06-01')
        if (body.speed !== undefined) headers.set('anthropic-beta', SPEED_BETA)
      } else if (format === 'gemini') headers.set('x-goog-api-key', authorization.slice(7))
      else headers.set('Authorization', authorization)
    }
    if (url.hostname === 'opencode.ai') headers.set('x-opencode-session', `ses_${crypto.randomUUID()}`)
    if (payload.headers !== undefined) {
      if (!isObject(payload.headers)) throw rejection(400, 'invalid_headers')
      const overrides = headerOverrides(Object.entries(payload.headers))
      for (const [name, value] of Object.entries(overrides)) headers.set(name, value)
    }
    if (options.allowRequest && !await options.allowRequest(url.hostname)) {
      const limited = failure(429, 'Dubias proxy rate limit reached. Retry in a minute.', origin, 'dubias_rate_limited')
      limited.headers.set('Retry-After', '60')
      limited.headers.set('X-Dubias-Rate-Limited', '1')
      return limited
    }

    const upstream = await fetch(url, listModels
      ? { method: 'GET', headers, signal, redirect: 'manual' }
      : { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'manual' })
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel()
      return failure(502, 'The upstream returned a redirect. Use its final API address.', origin)
    }
    const contentType = upstream.headers.get('content-type') ?? ''
    const mediaType = contentType.split(';')[0].trim().toLowerCase()
    if (mediaType !== 'text/event-stream' && mediaType !== 'application/json' && !/^application\/[\w.-]+\+json$/.test(mediaType)) {
      await upstream.body?.cancel()
      // A successful answer that is no API reply is almost always a web page behind a wrong path in the Base URL.
      if (upstream.ok) {
        return failure(502, `The upstream returned a web page or other non-API content (HTTP ${upstream.status}). Check the path in the Base URL.`, origin, 'upstream_not_api')
      }
      return failure(upstream.status, `The upstream returned an unsupported response (HTTP ${upstream.status}).`, origin)
    }
    const responseHeaders = new Headers({
      'Content-Type': contentType, 'Cache-Control': 'no-store, no-transform', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no',
      ...corsHeaders(origin),
    })
    const retryAfter = upstream.headers.get('retry-after')
    if (retryAfter) responseHeaders.set('Retry-After', retryAfter)
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders })
  } catch (error) {
    if (isRejection(error)) return failure(error.status, error.message, origin)
    if (request.signal.aborted) return failure(499, 'The request was cancelled.', origin)
    if (signal.aborted) return failure(504, 'The upstream request timed out.', origin)
    return failure(502, 'The proxy could not reach the upstream service.', origin)
  }
}

/**
 * Normalizes each entry to the form browsers send in `Origin` (lowercase, no path or trailing slash), so a value
 * copied from the address bar still matches. Entries that are not URLs are dropped.
 * @param {string | undefined} value @returns {string[]}
 */
export const parseOrigins = value => (value ?? DEFAULT_ALLOWED_ORIGINS).split(',').map(origin => origin.trim()).flatMap(origin => {
  if (origin === '*') return [origin]
  try { return [new URL(origin).origin] } catch { return [] }
})

export default {
  /** @param {Request} request @param {{ ALLOWED_ORIGINS?: string }} env */
  fetch(request, env) {
    return proxyRequest(request, { allowedOrigins: parseOrigins(env.ALLOWED_ORIGINS) })
  },
}
