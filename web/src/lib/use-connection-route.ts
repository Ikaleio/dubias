import { useCallback, useState } from 'react'
import { coded, endpoint } from '@lmfpd/shared/detection'
import { isLocalApiUrl } from '@lmfpd/shared/api-url'
import type { WebApiConfig } from '@/lib/config'
import type { Route } from '@/lib/client'
import { allowsDirect, checkProxy, connectionSetting, parseCustomHeaders, SITE_PROXY } from '@/lib/route'

/**
 * Decides the route for one run from the connection setting. Auto mode checks the endpoint once (`checking` is true
 * meanwhile) and goes direct when the browser can read its answer, otherwise through this site's proxy. Rejects with
 * `invalid_base_url`, or with `proxy_missing` when Worker mode has no valid address; nothing is sent in either case.
 * Local API targets always go direct because cloud relays cannot reach the user's local network.
 */
export function useConnectionRoute() {
  const [checking, setChecking] = useState(false)

  const resolve = useCallback(async (config: WebApiConfig): Promise<Route> => {
    const url = endpoint(config)
    const { mode, endpoint: worker } = connectionSetting()
    const headers = parseCustomHeaders(config.customHeaders)
    const direct: Route = { kind: 'direct', headers }
    const site: Route = { kind: 'proxy', endpoint: SITE_PROXY, headers }
    if (mode === 'direct' || isLocalApiUrl(new URL(url))) {
      if (headers?.['user-agent']) throw coded('Browsers may drop User-Agent. Use a proxy.', 'direct_user_agent')
      return direct
    }
    if (mode === 'site' || (mode === 'auto' && headers?.['user-agent'])) return site
    setChecking(true)
    try {
      if (mode === 'worker') {
        if (!worker) throw coded('Worker mode has no valid Worker address.', 'proxy_missing')
        // Older Workers silently ignore unknown fields. Check before sending the key.
        if (headers && await checkProxy(worker, true) !== 'ok') throw coded('Cannot check Worker capabilities.', 'proxy_unavailable')
        return { kind: 'proxy', endpoint: worker, headers }
      }
      return await allowsDirect(url, { ...config, headers }) ? direct : site
    } finally { setChecking(false) }
  }, [])

  return { resolve, checking }
}
