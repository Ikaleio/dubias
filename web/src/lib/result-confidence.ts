import type { Analysis } from '@lmfpd/shared/types'

export const NORMAL_CONFIDENCE_THRESHOLD = 0.75

export function isUnscorable(result: Analysis) {
  return result.decision === 'not_model' || result.decision === 'unscorable' || result.results.length === 0
}

/** The panel and both exports use one-based sample numbers. Keep zero-based indexes for resampling. */
export function resultWarnings(result: Analysis, anomalous: number[]) {
  const confidence = result.results[0]?.probability ?? null
  const lowConfidence = !isUnscorable(result) && confidence !== null && confidence < NORMAL_CONFIDENCE_THRESHOLD
  if (!anomalous.length && !lowConfidence && !result.replay) return
  return {
    replay: result.replay ?? undefined,
    anomalous_samples: anomalous.length ? anomalous.map(i => i + 1) : undefined,
    low_confidence: lowConfidence || undefined,
  }
}

export type ResultWarnings = ReturnType<typeof resultWarnings>
