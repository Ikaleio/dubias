import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Analysis, Challenge } from '@lmfpd/shared/types'
import type { Mode } from '@/components/sample-card'
import { useI18n } from '@/i18n'
import { resultTokenizer } from './client'
import type { WebApiConfig } from './config'
import { redactSecrets } from './errors'
import type { TokenizerSession } from './use-tokenizer-probe'

const key = 'dubias-detection-history-v1'
export const HISTORY_DAYS = 7
const lifetime = HISTORY_DAYS * 24 * 60 * 60 * 1000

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

function writeHistory(entries: DetectionRecord[]) {
  if (entries.length) localStorage.setItem(key, JSON.stringify(entries))
  else localStorage.removeItem(key)
}

function readHistory(): DetectionRecord[] {
  const raw = localStorage.getItem(key)
  if (!raw) return []
  let entries
  try { entries = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(entries)) return []
  const now = Date.now()
  const recent = entries.filter((entry: DetectionRecord) => typeof entry?.id === 'string'
    && Number.isFinite(entry.createdAt) && entry.createdAt > now - lifetime
    && Array.isArray(entry.targets) && entry.targets.every(target => typeof target === 'string')
    && Array.isArray(entry.anomalous) && Array.isArray(entry.result?.results)
    && entry.result.results.every(item => typeof item?.model === 'string'))
  if (recent.length !== entries.length) writeHistory(recent)
  return recent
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

export function useHistoryStore() {
  const { t } = useI18n()
  const [records, setRecords] = useState<DetectionRecord[]>([])

  const sync = useCallback(() => {
    try { setRecords(readHistory()) }
    catch { setRecords([]) }
  }, [])

  useEffect(() => {
    function changed(event: StorageEvent) {
      if (!event.key || event.key === key) sync()
    }
    sync()
    window.addEventListener('storage', changed)
    window.addEventListener('pageshow', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('storage', changed)
      window.removeEventListener('pageshow', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [sync])

  // Expire the oldest entry even if the page stays open without further detections.
  useEffect(() => {
    const oldest = records.at(-1)
    if (!oldest) return
    const timer = window.setTimeout(sync, Math.min(lifetime, Math.max(0, oldest.createdAt + lifetime - Date.now())))
    return () => window.clearTimeout(timer)
  }, [records, sync])

  const change = useCallback((update: (entries: DetectionRecord[]) => DetectionRecord[] | undefined) => {
    try {
      const next = update(readHistory())
      if (!next) return
      writeHistory(next)
      setRecords(next)
    } catch { toast.error(t('history.storageError'), { id: key }) }
  }, [t])

  function remove(id?: string) {
    change(entries => id ? entries.filter(entry => entry.id !== id) : [])
  }

  return { records, change, remove }
}

export const HistoryContext = createContext<ReturnType<typeof useHistoryStore> | null>(null)

export function useHistoryRecorder(result: Analysis | null, session: TokenizerSession) {
  const { change } = useContext(HistoryContext)!
  const current = useRef<DetectionRecord | null>(null)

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

  return function save(snapshot: Pick<DetectionRecord, 'result' | 'mode' | 'anomalous' | 'samples'>, requests: WebApiConfig[]) {
    const entry: DetectionRecord = {
      ...snapshot, id: crypto.randomUUID(), createdAt: Date.now(),
      targets: [...new Set(requests.map(target))],
      palette: null,
      probe: requests.some(request => request.tokenizerProbe),
    }
    current.current = entry
    change(entries => [entry, ...entries])
    return (palette: string[]) => patch(entry.id, { palette })
  }
}
