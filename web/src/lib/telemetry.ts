import type { Analysis } from '@lmfpd/shared/types'
import { NORMAL_CONFIDENCE_THRESHOLD } from '@/lib/result-confidence'
import { canonicalModel, isModelMatch } from '@/lib/use-model-match-celebration'
import { apiDomainHash, apiStatsEnabled, detectionStatsEnabled } from '@/lib/detection-stats'

type EventProperties = Record<string, string | number>

declare global {
  interface Window {
    /** Rybbit tracker, injected only by the production build. */
    rybbit?: { event(name: string, properties: EventProperties): void }
  }
}

export function trackEvent(name: string, properties: EventProperties) {
  // Check again at dispatch in case the user opted out while hashing or waiting for the tracker.
  const send = () => {
    if ((name === 'detect' || name === 'detect-genuine') && (!apiStatsEnabled() || !properties.api_host_hash)) return
    if ((name === 'detect-manual' || name === 'manual-poll-view') && !detectionStatsEnabled()) return
    window.rybbit?.event(name, properties)
  }
  if (window.rybbit) send()
  else if (import.meta.env.PROD && document.readyState !== 'complete') {
    window.addEventListener('load', send, { once: true })
  }
}

/**
 * A manual poll answer is self-reported and must stay out of the API match rate.
 * `top` is the first-ranked model (`unscorable` or `not_model` when nothing was ranked); `outcome` is
 * `match` (confident top equals the requested model), `mismatch` (confident top is another model),
 * `low` (top below normal confidence), `not_model` (the replies do not look like a language model's) or
 * `unscorable`. Keep `top` as the first model for existing reports. Scores are raw ranking
 * values. Only calibrated results have probabilities, including valid zeroes.
 * API matches also count as `detect-genuine`. A manual answer of "not sure" cannot be a mismatch.
 */
export async function trackDetection(requested: string, analysis: Analysis, origin: { source: string; effort?: string } | { apiHost: string; effort: string }) {
  // The page and the detector can be cached independently.
  const context = {
    used_outputs: analysis.used_outputs,
    reasoning_effort: origin.effort ?? 'unknown',
    detector_version: analysis.model_version?.base_sha256 ?? 'unknown',
    web_commit: __BUILD__.commit ?? 'unknown',
  }
  const model = canonicalModel(requested)
  const first = analysis.decision === 'unscorable' ? undefined : analysis.results[0]
  const confidence = first?.probability ?? null
  const genuine = isModelMatch(analysis, requested)
  const empty = analysis.decision === 'not_model' ? 'not_model' : 'unscorable'
  const outcome = !first ? empty
    : genuine ? 'match'
      : confidence === null || !Number.isFinite(confidence) || confidence < NORMAL_CONFIDENCE_THRESHOLD ? 'low'
        : 'source' in origin && model === 'unknown' ? 'unknown' : 'mismatch'
  const properties: EventProperties = { model, top: first ? canonicalModel(first.model) : empty, outcome, ...context }
  if (first) {
    for (const [i, candidate] of analysis.results.slice(0, 4).entries()) {
      const rank = i + 1
      if (rank > 1) properties[`top${rank}`] = canonicalModel(candidate.model)
      if (Number.isFinite(candidate.score)) properties[`score${rank}`] = candidate.score
      if (candidate.probability !== null && Number.isFinite(candidate.probability)) {
        properties[`probability${rank}`] = candidate.probability
      }
    }
  }
  if ('source' in origin) {
    trackEvent('detect-manual', { ...properties, source: origin.source })
  } else {
    const hash = await apiDomainHash(origin.apiHost)
    if (!hash) return
    const domain = { api_host_hash: hash, api_host_scope: 'icann_domain' }
    trackEvent('detect', { ...properties, ...domain })
    if (genuine) trackEvent('detect-genuine', { model, ...context, ...domain })
  }
}
