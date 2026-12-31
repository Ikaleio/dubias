import { useCallback, useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import { useWindowVirtualizer } from '@tanstack/react-virtual'
import { AnimatePresence, motion } from 'framer-motion'
import { ArrowLeft, Trash2, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { FingerprintPalette } from '@/components/fingerprint-palette'
import { PixelShader } from '@/components/pixel-shader'
import { ResultPanel } from '@/components/result-panel'
import { SampleStrip, StateBadge } from '@/components/sample-card'
import { useI18n } from '@/i18n'
import { exportAnalysis } from '@/lib/client'
import { HISTORY_DAYS, HistoryContext, type DetectionRecord } from '@/lib/detection-history'
import { resultWarnings } from '@/lib/result-confidence'
import { useMotionPreset } from '@/lib/motion'

function RecordSummary({ entry, compact = false }: { entry: DetectionRecord; compact?: boolean }) {
  const { t, date, locale, percent } = useI18n()
  const { tokenizer, result } = entry
  const verdict = tokenizer?.verdict
  const time = new Date(entry.createdAt)
  const [model, address] = entry.targets.length === 1 ? entry.targets[0].split(' · ') : []
  return (
    <span className="flex min-w-0 flex-col gap-1 text-body [overflow-wrap:anywhere]">
      <span className="font-medium">
        {model || entry.targets.join(' / ') || t(entry.mode === 'manual' ? 'detect.modeManual' : 'detect.modeApi')}
      </span>
      {address && <span className={compact ? 'truncate fp-mono text-meta text-muted-foreground' : 'fp-mono text-meta text-muted-foreground'} title={address}>{address}</span>}
      <span className="text-meta text-muted-foreground">
        <time dateTime={time.toISOString()}>{date(time)} {time.toLocaleTimeString(locale, compact ? { hour: '2-digit', minute: '2-digit' } : undefined)}</time>
        {' · '}<span className="whitespace-nowrap">{t('history.samples', { n: result.used_outputs })}</span>
        {!compact && entry.mode === 'api' && <> · {t(entry.probe ? 'history.probeOn' : 'history.probeOff')}</>}
        {tokenizer?.error && <> · {t(tokenizer.cancelled ? 'tokenizer.state.stopped' : 'tokenizer.state.failed')}</>}
        {verdict && <> · {t(`tokenizer.kind.${verdict.kind}`)} · {verdict.top.id} {percent(verdict.confidence)}</>}
      </span>
    </span>
  )
}

function HistorySamples({ entry }: { entry: DetectionRecord }) {
  const { t } = useI18n()
  const { reduced, snappy } = useMotionPreset()
  const id = useId()
  const [expanded, setExpanded] = useState<number | null>(null)
  const { samples, anomalous } = entry
  if (!Array.isArray(samples) || !samples.length || !samples.every(item => typeof item?.prompt === 'string' && typeof item.text === 'string')) {
    return <p className="text-body text-muted-foreground">{t('history.noSamples')}</p>
  }
  const sample = expanded === null ? null : samples[expanded]
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby={id}>
      <h2 id={id} className="text-section-title">{t('history.prompts')}</h2>
      <SampleStrip idPrefix={id} samples={samples} challenges={samples} expanded={expanded} anomalous={anomalous}
        onToggle={i => setExpanded(current => current === i ? null : i)} />
      <AnimatePresence initial={false}>
        {sample && expanded !== null && <motion.div
          initial={{ height: 0, opacity: 0, marginTop: -12 }}
          animate={{ height: 'auto', opacity: 1, marginTop: 0 }}
          exit={{ height: 0, opacity: 0, marginTop: -12 }}
          transition={reduced ? { duration: 0 } : snappy}
          className="overflow-hidden"
        >
          <article key={sample.id} id={`${id}-panel-${expanded}`} aria-labelledby={`${id}-trigger-${expanded}`}
            className="fp-card flex min-w-0 flex-col gap-3 p-4" data-warning={anomalous.includes(expanded) || undefined}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-card-title">{t('detect.sample', { n: expanded + 1 })}</h3>
              {sample.text.trim() && <StateBadge sample={{ text: sample.text, state: sample.capped ? 'capped' : 'idle' }} expected={sample.expected_count} />}
            </div>
            <div className="flex flex-col gap-1 border-t pt-3">
              <span className="text-meta text-muted-foreground">{t('detect.prompt')}</span>
              <p className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">{sample.prompt}</p>
            </div>
            <div className="flex flex-col gap-1 border-t pt-3">
              <span className="text-meta text-muted-foreground">{t('detect.reply')}</span>
              {sample.text.trim()
                ? <pre tabIndex={0} aria-label={t('library.replyN', { n: expanded + 1 })} className="fp-reply font-sans text-body focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{sample.text}</pre>
                : <p className="text-body text-muted-foreground">{t('history.noReply')}</p>}
            </div>
          </article>
        </motion.div>}
      </AnimatePresence>
    </section>
  )
}

function HistoryList({ records, onSelect, onDelete }: { records: DetectionRecord[]; onSelect: (id: string) => void; onDelete: (id: string) => void }) {
  const { t, percent } = useI18n()
  const list = useRef<HTMLDivElement>(null)
  const [margin, setMargin] = useState(0)
  useLayoutEffect(() => {
    const element = list.current!
    const measure = () => setMargin(element.getBoundingClientRect().top + window.scrollY + element.clientTop)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element.parentElement!)
    return () => observer.disconnect()
  }, [])
  const rows = useWindowVirtualizer({
    count: records.length,
    getItemKey: useCallback((i: number) => records[i].id, [records]),
    estimateSize: () => window.innerWidth < 768 ? 173 : 96,
    scrollMargin: margin,
    overscan: 4,
  })
  return (
    <div ref={list} className="fp-card overflow-clip">
      <ol className="relative" style={{ height: rows.getTotalSize() }}>
        {rows.getVirtualItems().map(row => {
          const entry = records[row.index]
          return (
            <li key={row.key} ref={rows.measureElement} data-index={row.index}
              aria-posinset={row.index + 1} aria-setsize={records.length}
              style={{ transform: `translateY(${row.start - margin}px)` }}
              className="absolute inset-x-0 top-0 flex items-center border-t border-border data-[index=0]:border-t-0 md:gap-2 md:pe-2">
              <button type="button" data-rybbit-event="" onClick={() => onSelect(entry.id)}
                className="grid min-w-0 flex-1 cursor-pointer gap-3 px-4 py-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring md:grid-cols-[1.2fr_1fr] md:items-center md:gap-6">
                <span className="flex min-w-0 items-center gap-3 max-md:pe-9">
                  {entry.palette && <FingerprintPalette animate={false} cells={entry.palette} label={t('detect.palette')} title={t('library.paletteHint')} className="size-12 bg-card" />}
                  <RecordSummary entry={entry} compact />
                </span>
                <span className="flex min-w-0 flex-col gap-1 text-body">
                  {entry.result.results.length ? entry.result.results.slice(0, 3).map((candidate, index) => (
                    <span key={candidate.model} className={`flex justify-between gap-2 ${index === 0 ? 'font-medium' : 'text-muted-foreground'}`}>
                      <span className="truncate" title={candidate.display_name}>{candidate.display_name}</span>
                      <span className="shrink-0 tabular-nums">{candidate.probability === null ? '—' : percent(candidate.probability)}</span>
                    </span>
                  )) : t(entry.result.decision === 'not_model' ? 'detect.notModel' : 'detect.unscorable')}
                </span>
              </button>
              <Button variant="ghost" size="icon-lg" className="max-md:absolute max-md:end-1 max-md:top-1 max-md:size-11" aria-label={t('history.remove')} title={t('history.remove')} onClick={() => onDelete(entry.id)}>
                <Trash2 />
              </Button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

export default function HistoryRoute() {
  const { records, remove } = useContext(HistoryContext)!
  const { t, date, locale, number } = useI18n()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const entry = records.find(item => item.id === selected)
  const warnings = entry && resultWarnings(entry.result, entry.anomalous)
  const clearing = pending === 'all'
  const target = records.find(item => item.id === pending)
  return (
    <div className="fp-page-wide rr-block">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h1 className="text-h1">{t('history.title')} <span className="text-body text-muted-foreground">{number(records.length)}</span></h1>
          {records.length > 0 && (
            <Button variant="destructive" className="max-md:h-11" onClick={() => setPending('all')}>
              <Trash2 data-icon="inline-start" />{t('history.clear')}
            </Button>
          )}
        </div>
        <p className="text-body text-muted-foreground">{t('history.local', { n: HISTORY_DAYS })}</p>
      </header>
      {records.length > 0 ? (
        <HistoryList records={records} onSelect={setSelected} onDelete={setPending} />
      ) : (
        <Empty>
          <PixelShader effect="static" className="h-16 w-32 text-muted-foreground/40" />
          <EmptyDescription>{t('history.empty')}</EmptyDescription>
        </Empty>
      )}
      <Dialog open={!!entry} onOpenChange={open => { if (!open) setSelected(null) }}>
        {entry && (
          <DialogContent className="rr-block flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-4xl">
            <DialogHeader className="shrink-0 pe-8">
              <DialogTitle>{t('history.title')}</DialogTitle>
              <DialogDescription render={<div />}><RecordSummary entry={entry} /></DialogDescription>
            </DialogHeader>
            <div className="-m-1 flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain p-1">
              <HistorySamples entry={entry} />
              <ResultPanel result={entry.result} mode={entry.mode} palette={entry.palette} warnings={warnings} />
            </div>
            <DialogFooter className="shrink-0">
              <DialogClose render={<Button variant="outline" />}><ArrowLeft />{t('history.back')}</DialogClose>
              <Button onClick={() => exportAnalysis(entry.result, warnings, entry.tokenizer)}>{t('detect.exportJson')}</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
      <Dialog open={clearing || !!target} onOpenChange={open => { if (!open) setPending(null) }}>
        <DialogContent variant="confirmation" initialFocus={cancelRef} className="rr-block">
          <DialogHeader className="gap-3 p-1">
            <DialogTitle className="flex items-center gap-2">
              <TriangleAlert className="size-5 shrink-0 text-destructive" aria-hidden="true" />
              <span className="text-section-title">{t(clearing ? 'history.confirmClear' : 'history.confirmRemove', { n: records.length })}</span>
            </DialogTitle>
            <DialogDescription className="flex flex-col gap-1">
              {target && <span className="text-foreground">
                {t(target.mode === 'manual' ? 'detect.modeManual' : 'detect.modeApi')} · {date(target.createdAt)} {new Date(target.createdAt).toLocaleTimeString(locale)}
              </span>}
              {t('history.irreversible')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="max-md:*:min-h-11">
            <DialogClose render={<Button ref={cancelRef} variant="outline" />}>{t('history.cancel')}</DialogClose>
            <Button variant="destructiveSolid" onClick={() => {
              if (clearing) remove()
              else if (target) remove(target.id)
              setPending(null)
            }}><Trash2 aria-hidden="true" />{t(clearing ? 'history.clear' : 'history.remove')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
