import { useEffect, useState } from 'react'
import { parse } from 'tldts-icann'
import { isLocalApiUrl } from '@lmfpd/shared/api-url'
import { KNOWN_EFFORTS } from '@lmfpd/shared/model-list'
import { connectionSetting, type ConnectionMode } from '@/lib/route'

const key = 'dubias-detection-stats'
let storageFailed = false

// One preference for the browser, independent of saved and imported API profiles.
export function detectionStatsEnabled(): boolean {
  try { return !storageFailed && localStorage.getItem(key) !== 'off' }
  catch { return false }
}

/** Auto may fall back to the site proxy. Each reply still has to come through that proxy. */
export function allowsApiStats(mode: ConnectionMode) {
  return mode === 'site' || mode === 'auto'
}

export function apiStatsEnabled() {
  return allowsApiStats(connectionSetting().mode) && detectionStatsEnabled()
}

// The effort field accepts arbitrary text. Only report known levels or a category.
export function apiEffortLabel(effort: string) {
  const value = effort.trim().toLowerCase().replace(/^x[-_ ]high$/, 'xhigh')
  if (!value || value === 'default') return 'default'
  if (/^(-1|\d+)$/.test(value)) return 'budget'
  return KNOWN_EFFORTS.find(level => level === value) ?? 'other'
}

export function useDetectionStats() {
  const [enabled, setEnabled] = useState(detectionStatsEnabled)
  useEffect(() => {
    const refresh = () => setEnabled(detectionStatsEnabled())
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [])

  function change(next: boolean) {
    try {
      localStorage.setItem(key, next ? 'on' : 'off')
      storageFailed = false
    } catch { storageFailed = true }
    setEnabled(detectionStatsEnabled())
  }
  return [enabled, change] as const
}

function registrableDomain(host: string) {
  const { domain, isIcann } = parse(host)
  return isIcann ? domain : null
}

// Keep the full hostname locally so replies from different subdomains cannot be mixed.
export function apiHostname(baseUrl: string): string | undefined {
  try {
    const url = new URL(baseUrl)
    const host = url.hostname.replace(/\.$/, '')
    if (url.protocol !== 'https:' || url.username || url.password || isLocalApiUrl(url)) return
    if (host.startsWith('[') || /^[\d.]+$/.test(host) || /\.(?:localdomain|corp|intranet|home|arpa|test|invalid|onion)$/.test(host)) return
    return registrableDomain(host) ? host : undefined
  } catch { return }
}

export async function apiDomainHash(host: string): Promise<string | undefined> {
  if (!apiStatsEnabled()) return
  try {
    const domain = registrableDomain(host)
    if (!domain) return
    // Preserve existing hashes for bare domains. The public salt does not anonymize known domains.
    const input = new TextEncoder().encode('dubias:api-host:v1:' + domain)
    const hash = await crypto.subtle.digest('SHA-256', input)
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
  } catch { return }
}
