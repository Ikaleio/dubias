import { useState } from 'react'
import { motion } from 'framer-motion'
import { ArrowLeft, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PollModelPicker } from '@/components/poll-model-picker'
import { useLoadedBank } from '@/lib/bank-context'
import { useMotionPreset } from '@/lib/motion'
import { detectionStatsEnabled } from '@/lib/detection-stats'
import { useI18n } from '@/i18n'

const sources = {
  codex: 'Codex',
  claude_code: 'Claude Code',
  antigravity: 'Antigravity',
  grokbot: 'GrokBot',
  other: '',
}
type Source = keyof typeof sources
export type ManualAnswer = { source: Source; model: string; effort?: string }
const codexEfforts = ['low', 'medium', 'high', 'xhigh', 'max', 'default'] as const

const shortcuts: Record<Source, string[]> = {
  codex: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra'],
  claude_code: ['claude-opus-5.5', 'claude-sonnet-5.5', 'claude-fable-5.2'],
  antigravity: ['gemini-helium', 'gemini-4-neon', 'gemini-4-hydrogen'],
  grokbot: ['claude-opus-5.5', 'grok-4.7', 'grok-4.5'],
  other: [],
}

const labels: Record<string, string> = {
  'gpt-6.3-astra': 'GPT-6.3 Astra', 'gpt-6.2-sol': 'GPT-6.2 Sol', 'gpt-6.2-astra': 'GPT-6.2 Astra',
  'claude-opus-5.5': 'Opus 5.5', 'claude-sonnet-5.5': 'Sonnet 5.5', 'claude-fable-5.2': 'Fable 5.2',
  'gemini-helium': 'Gemini Helium', 'gemini-4-neon': 'Gemini 4 Neon', 'gemini-4-hydrogen': 'Gemini 4 Hydrogen',
  'grok-4.7': 'Grok 4.7', 'grok-4.5': 'Grok 4.5',
}

const hiddenKey = 'dubias-hide-manual-poll'
export function offerManualPoll() {
  try {
    if (!detectionStatsEnabled() || localStorage.getItem(hiddenKey)) return false
    if (import.meta.env.DEV && new URLSearchParams(location.search).has('preview-poll')) return true
    if (sessionStorage.getItem(hiddenKey) || Math.random() >= 0.1) return false
    sessionStorage.setItem(hiddenKey, '1')
  } catch { return false }
  return true
}

export function ManualPoll({ pending, onAnswer, onDismiss }: {
  pending: ManualAnswer | null
  onAnswer: (answer: ManualAnswer | 'open') => void
  onDismiss: () => void
}) {
  const { t } = useI18n()
  const { models } = useLoadedBank()
  const { snappy, reduced } = useMotionPreset()
  const [source, setSource] = useState<Source | null>(null)
  const name = (key: Source) => key === 'codex' ? t('detect.pollCodex') : sources[key] || t('detect.pollOther')
  const quick = source ? shortcuts[source].filter(id => models.some(m => m.id === id)) : []
  const options = [...quick, ...models.map(m => m.id).filter(id => !quick.includes(id)).sort()]
  const question = t(pending ? 'api.effort' : source ? 'detect.pollModel' : 'detect.pollSource')

  function hide() {
    try { localStorage.setItem(hiddenKey, '1') } catch { /* Keep it hidden for this page. */ }
    onDismiss()
  }

  return (
    <section aria-label={question} className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center gap-1">
        {source && <Button variant="ghost" size="sm" className="min-w-0 max-w-1/2 shrink" onClick={() => pending ? onAnswer('open') : setSource(null)}>
          <ArrowLeft data-icon="inline-start" /><span className="truncate">{pending ? labels[pending.model] ?? pending.model : name(source)}</span>
        </Button>}
        <span className="min-w-0 text-body font-medium [overflow-wrap:anywhere]" aria-live="polite">{question}</span>
        <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label={t('app.close')} onClick={onDismiss}><X /></Button>
      </div>
      <motion.div key={pending ? 'effort' : source} className={source ? 'flex flex-wrap gap-x-1.5 gap-y-1' : 'grid grid-cols-3 gap-x-1.5 gap-y-1'}
        initial={reduced ? false : { opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={snappy}>
        {pending ? <>
          {codexEfforts.map(effort => <Button key={effort} variant="outline" size="sm" onClick={() => onAnswer({ ...pending, effort })}>
            {effort === 'default' ? t('api.effortDefault') : effort}
          </Button>)}
          <Button variant="ghost" size="sm" onClick={() => onAnswer({ ...pending, effort: 'unknown' })}>{t('detect.pollUnknown')}</Button>
        </> : !source ? <>
          {(Object.keys(sources) as Source[]).map(key => (
            <Button key={key} variant="outline" size="sm" className="h-auto min-h-7 whitespace-normal px-1 [overflow-wrap:anywhere]" onClick={() => setSource(key)}>{name(key)}</Button>
          ))}
          <Button variant="outline" size="sm" className="h-auto min-h-7 whitespace-normal px-1 [overflow-wrap:anywhere]" onClick={onDismiss}>{t('detect.pollUnofficial')}</Button>
        </> : <>
          {quick.map(model => <Button key={model} variant="outline" size="sm" onClick={() => onAnswer({ source, model })}>
            {labels[model] ?? model}
          </Button>)}
          <PollModelPicker models={options} onSelect={model => onAnswer({ source, model })} />
          <Button variant="ghost" size="sm" onClick={() => onAnswer({ source, model: 'unknown' })}>{t('detect.pollUnknown')}</Button>
        </>}
      </motion.div>
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-muted-foreground">
        <span className="text-meta">{t('detect.pollNote')}</span>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={hide}>{t('detect.pollHide')}</Button>
      </div>
    </section>
  )
}
