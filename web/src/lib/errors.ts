import type { CodedError, ErrorCode } from '@lmfpd/shared/types'
import type { I18n } from '@/i18n'

export function redactSecrets(text: string, key: string) {
  const redacted = key ? text.replaceAll(key, '[REDACTED]') : text
  return redacted
    .replace(/\b(?:Bearer|Basic)\s+[^\s"',;]+/gi, '[REDACTED]')
    .replace(/\bsk-[\w-]+/gi, '[REDACTED]')
    .replace(/((?:api[_-]?key|authorization|access_token|refresh_token)["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi, '$1[REDACTED]')
}

const codeKeys: Record<ErrorCode, Parameters<I18n['t']>[0]> = {
  invalid_base_url: 'errors.invalid_base_url',
  aborted: 'errors.aborted',
  timeout: 'errors.timeout',
  network: 'errors.network',
  direct_network: 'errors.direct_network',
  local_direct_network: 'errors.local_direct_network',
  http: 'errors.httpOther',
  proxy_unavailable: 'errors.proxy_unavailable',
  not_json: 'errors.not_json',
  no_stream_body: 'errors.no_stream_body',
  bad_stream_json: 'errors.bad_stream_json',
  upstream_stream_error: 'errors.upstream_stream_error',
  refused: 'errors.refused',
  incomplete: 'errors.incomplete',
  insufficient_numbers: 'errors.insufficient_numbers',
  no_output: 'errors.no_output',
  responses_incomplete: 'errors.responses_incomplete',
  no_usage: 'errors.no_usage',
  invalid_headers: 'errors.invalid_headers',
  protected_header: 'errors.protected_header',
  header_limit: 'errors.header_limit',
  direct_user_agent: 'errors.direct_user_agent',
  proxy_headers_unsupported: 'errors.proxy_headers_unsupported',
  dubias_rate_limited: 'errors.dubias_rate_limited',
  proxy_missing: 'errors.proxy_missing',
  upstream_not_api: 'errors.upstream_not_api',
  proxy_models_unsupported: 'errors.proxy_models_unsupported',
  proxy_models_unsupported_cors: 'errors.proxy_models_unsupported_cors',
}

/** 把共享层错误映射为用户可读文案（design.md「文案与数字格式」）。原始 message 由调用方放入「查看详情」。 */
export function describeError(i18n: I18n, error: unknown, fallbackKey: Parameters<I18n['t']>[0] = 'errors.unknown'): string {
  return describe(i18n, (error as CodedError)?.code, (error as CodedError)?.httpStatus, fallbackKey)
}

export function describe(i18n: I18n, code: ErrorCode | undefined, status: number | undefined, fallbackKey: Parameters<I18n['t']>[0] = 'errors.unknown'): string {
  if (status !== undefined && (code === 'http' || code === 'proxy_unavailable')) {
    if (code === 'proxy_unavailable') return i18n.t('errors.proxy_unavailable')
    if (status === 401) return i18n.t('errors.http401')
    if (status === 403) return i18n.t('errors.http403')
    if (status === 404) return i18n.t('errors.http404')
    if (status === 429) return i18n.t('errors.http429')
    if (status >= 500) return i18n.t('errors.http5xx', { status })
    return i18n.t('errors.httpOther', { status })
  }
  if (code === 'http') return i18n.t('errors.requestFailed')
  if (code && codeKeys[code]) return i18n.t(codeKeys[code])
  return i18n.t(fallbackKey)
}

/** Only name known request fields on the card. Upstream text stays in the details dialog. */
export function describeSampleError(i18n: I18n, sample: { errorCode?: ErrorCode; httpStatus?: number; errorText?: string }) {
  const { errorCode, httpStatus, errorText } = sample
  const parameter = errorText?.match(/\b(?:reasoning[._]effort|output_config\.effort|service_tier|thinkingLevel|thinkingBudget|max_output_tokens|max_tokens|stream_options)\b/)?.[0]
  const hint = parameter ? i18n.t('errors.checkParameter', { parameter })
    : errorText?.includes('No available account has confirmed support for the requested model and capabilities') ? i18n.t('errors.capabilities')
    : describe(i18n, errorCode, httpStatus)
  return httpStatus && !hint.includes(`HTTP ${httpStatus}`) ? `HTTP ${httpStatus} · ${hint}` : hint
}

/** A described error without its closing full stop, for use inside a longer sentence. */
export const errorReason = (i18n: I18n, error: unknown, fallbackKey?: Parameters<I18n['t']>[0]) =>
  describeError(i18n, error, fallbackKey).replace(/[。.]\s*$/, '')

export const rawMessage = (error: unknown) => (error instanceof Error ? error.message : String(error ?? ''))
