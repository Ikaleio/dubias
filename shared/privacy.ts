// Public metadata and exports must not contain private gateway hostnames.
export function redactPrivateMetadata(value: unknown): any {
  if (typeof value === 'string') return value.replace(/\bmono\.[a-z0-9.-]+\b/gi, 'private.invalid')
  if (Array.isArray(value)) return value.map(redactPrivateMetadata)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactPrivateMetadata(item)]))
  return value
}

/** Upstreams sometimes include request headers in diagnostics, including JSON-escaped values. */
export function redactRequestValues(message: string, config: { apiKey: string; headers?: Record<string, string> }) {
  const values = [config.apiKey, ...Object.values(config.headers ?? {})].filter(Boolean)
  if (!values.length) return message
  const variants = new Set(values.flatMap(value => [value, JSON.stringify(value).slice(1, -1)]))
  // Match once so neither overlapping values nor the replacement text get redacted a second time.
  const patterns = [...variants].sort((a, b) => b.length - a.length).map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return message.replace(new RegExp(patterns.join('|'), 'g'), '[REDACTED]')
}
