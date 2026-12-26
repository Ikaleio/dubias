import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Analysis, Challenge } from '@lmfpd/shared/types'
import type { Mode } from '@/components/sample-card'
import { useI18n } from '@/i18n'
import { resultTokenizer } from './client'
import type { WebApiConfig } from './config'
import { redactSecrets } from './errors'
import type { TokenizerSession } from './use-tokenizer-probe'

const key = 'dubias-detection-history-v1'
export const HISTORY_LIMIT = 50

type SavedSample = Challenge & { text: string; capped: boolean }

export interface DetectionRecord {
  id: string
  createdAt: number
  mode: Mode
  targets: string[]
  result: Analysis
  samples?: SavedSample[]
  anomalous: number[]
  palette: string[] | null
  probe: boolean
  tokenizer?: ReturnType<typeof resultTokenizer>
}

function readHistory(): DetectionRecord[] {
  const raw = localStorage.getItem(key)
  if (!raw) return []
  let entries
  try { entries = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(entries)) return []
  return entries.filter((entry: DetectionRecord) => typeof entry?.id === 'string' && Number.isFinite(new Date(entry.createdAt).getTime())
    && Array.isArray(entry.targets) && Array.isArray(entry.anomalous) && Array.isArray(entry.result?.results)
    && entry.result.results.every(item => typeof item?.model === 'string')).slice(0, HISTORY_LIMIT)
}

function target({ baseUrl, model, apiKey }: WebApiConfig) {
  const url = new URL(baseUrl)
  return redactSecrets([model.trim(), url.origin + url.pathname.replace(/\/$/, '')].join(' · '), apiKey)
}

function savedTokenizer(session: TokenizerSession) {
  const report = resultTokenizer(session)
  if (!report) return
  const clean = (value?: string) => value && redactSecrets(value, session.config?.apiKey ?? '')
  return {
    ...report,
    model: clean(report.model),
    error: report.error && { ...report.error, message: report.error.code ?? '' },
    steps: report.steps.map(step => ({ ...step, error: step.errorCode, responseModel: clean(step.responseModel) })),
    observations: report.observations.map(item => ({ ...item, responseModel: clean(item.responseModel) })),
  }
}

export function useDetectionHistory(result: Analysis | null, session: TokenizerSession) {
  const { t } = useI18n()
  const [records, setRecords] = useState<DetectionRecord[]>([])
  const current = useRef<DetectionRecord | null>(null)

  useEffect(() => {
    function sync(event?: StorageEvent) {
      if (event?.key && event.key !== key) return
      try { setRecords(readHistory()) }
      catch { setRecords([]) }
    }
    sync()
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  const change = useCallback((update: (entries: DetectionRecord[]) => DetectionRecord[] | undefined) => {
    try {
      const next = update(readHistory())
      if (!next) return
      if (next.length) localStorage.setItem(key, JSON.stringify(next))
      else localStorage.removeItem(key)
      setRecords(next)
    } catch { toast.error(t('history.storageError'), { id: key }) }
  }, [t])

  // Late palette and probe results can update a record, never recreate a deleted one.
  const patch = useCallback((id: string, fields: Partial<DetectionRecord>) => {
    change(entries => {
      const entry = entries.find(item => item.id === id)
      if (!entry) return
      Object.assign(entry, fields)
      return entries
    })
  }, [change])

  useEffect(() => {
    const entry = current.current
    if (!entry?.probe || entry.result !== result || session.phase !== 'result') return
    patch(entry.id, { tokenizer: savedTokenizer(session) })
  }, [result, session, patch])

  function save(snapshot: Pick<DetectionRecord, 'result' | 'mode' | 'anomalous' | 'samples'>, requests: WebApiConfig[]) {
    const entry: DetectionRecord = {
      ...snapshot, id: crypto.randomUUID(), createdAt: Date.now(),
      targets: [...new Set(requests.map(target))],
      palette: null,
      probe: requests.some(request => request.tokenizerProbe),
    }
    current.current = entry
    change(entries => [entry, ...entries].slice(0, HISTORY_LIMIT))
    return (palette: string[]) => patch(entry.id, { palette })
  }

  function remove(id?: string) {
    change(entries => id ? entries.filter(entry => entry.id !== id) : [])
  }

  return { records, save, remove }
}
