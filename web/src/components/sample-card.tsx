import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Check, ChevronDown, Copy, Loader2, MoreVertical, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { PixelShader } from '@/components/pixel-shader'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/utils'
import { parseNumbers } from '@/lib/client'
import { describeSampleError } from '@/lib/errors'
import { useMotionPreset } from '@/lib/motion'
import type { Challenge, ErrorCode, SampleState } from '@lmfpd/shared/types'
import type { Throughput } from '@lmfpd/shared/throughput'

export interface SampleUI {
  text: string
  state: 'idle' | SampleState
  /** Set only for replies collected through the site proxy with domain statistics enabled. */
  apiHost?: string
  draftText?: string
  errorCode?: ErrorCode
  httpStatus?: number
  errorText?: string
  elapsedMs?: number
  throughput?: Throughput
}

export type Mode = 'manual' | 'api'
export const minimumNumbers = (expected: number) => Math.max(80, Math.ceil(expected * 0.55))
export const isBusyState = (s: SampleUI['state']) => s === 'pending' || s === 'requesting' || s === 'streaming'

export function badgeFor(sample: SampleUI, expected: number): { key: 'empty' | 'filled' | 'short' | 'requesting' | 'streaming' | 'capped' | 'rejected' | 'stopped'; tone: 'muted' | 'success' | 'warning' | 'destructive' } {
  if (sample.state === 'pending' || sample.state === 'requesting') return { key: 'requesting', tone: 'warning' }
  if (sample.state === 'streaming') return { key: 'streaming', tone: 'warning' }
  if (sample.state === 'capped') return { key: 'capped', tone: 'success' }
  if (sample.state === 'rejected') return { key: 'rejected', tone: 'destructive' }
  if (sample.state === 'stopped') return { key: 'stopped', tone: 'muted' }
  if (!sample.text.trim()) return { key: 'empty', tone: 'muted' }
  return parseNumbers(sample.text).length >= minimumNumbers(expected) ? { key: 'filled', tone: 'success' } : { key: 'short', tone: 'warning' }
}

export const toneClass = {
  muted: 'bg-muted text-muted-foreground',
  success: 'bg-success/12 text-success',
  warning: 'bg-warning/15 text-warning',
  destructive: 'bg-destructive/12 text-destructive',
}

export function StateBadge({ sample, expected }: { sample: SampleUI; expected: number }) {
  const { t } = useI18n()
  const badge = badgeFor(sample, expected)
  return (
    <Badge className={cn('h-[22px] rounded-[var(--radius-badge)] px-2 text-meta font-medium', toneClass[badge.tone])}>
      {isBusyState(sample.state) && <Loader2 className="animate-spin" />}
      {t(`detect.state.${badge.key}`)}
    </Badge>
  )
}

interface SampleCardProps {
  index: number
  challenge: Challenge
  sample: SampleUI
  mode: Mode
  canSample: boolean
  locked: boolean
  onChange: (text: string) => void
  onResample: () => void
  onStop: () => void
  onShowError: () => void
  onCopied?: () => void
  poll?: ReactNode
  onCollapse?: () => void
  anomalous?: boolean
}

export function SampleCard({ index, challenge, sample, mode, canSample, locked, onChange, onResample, onStop, onShowError, onCopied, poll, onCollapse, anomalous }: SampleCardProps) {
  const i18n = useI18n()
  const { t, number } = i18n
  const replyId = useId()
  const replyRef = useRef<HTMLTextAreaElement>(null)
  const [confirmation, setConfirmation] = useState<{ challenge: Challenge } | null>(null)
  const copied = confirmation?.challenge === challenge
  const CopyIcon = copied ? Check : Copy
  const busy = isBusyState(sample.state)
  const visibleText = sample.draftText ?? sample.text
  const count = parseNumbers(visibleText).length
  const replacementFailed = (sample.state === 'rejected' || sample.state === 'stopped') && Boolean(sample.text.trim())
  const unaccepted = !sample.text.trim() && Boolean(sample.draftText?.trim()) && !busy
  const emptyFailure = mode === 'api' && sample.state === 'rejected' && !visibleText
  const failure = sample.state === 'rejected' && (
    <div role="status" className={cn('flex min-w-0 flex-col items-start gap-1', emptyFailure && 'items-center text-center')}>
      <p className="text-body text-destructive [overflow-wrap:anywhere]">{describeSampleError(i18n, sample)}</p>
      {sample.errorText && <Button type="button" variant="link" className="h-auto min-h-9 whitespace-normal px-0" onClick={onShowError}>
        {t('detect.viewError')}
      </Button>}
    </div>
  )
  const min = minimumNumbers(challenge.expected_count)
  const promptNote = t('detect.promptNote')
  const { smooth, snappy, reduced } = useMotionPreset()

  useLayoutEffect(() => {
    const reply = replyRef.current
    if (reply && mode === 'api' && (busy || sample.state === 'done' || sample.state === 'capped')) reply.scrollTop = reply.scrollHeight
  }, [visibleText, mode, busy, sample.state])

  useEffect(() => {
    if (!confirmation) return
    const timeout = window.setTimeout(() => setConfirmation(null), 2000)
    return () => window.clearTimeout(timeout)
  }, [confirmation])

  async function copy() {
    try {
      await navigator.clipboard.writeText(challenge.prompt)
    } catch {
      setConfirmation(null)
      toast.error(t('detect.copyFailed'))
      return
    }
    setConfirmation({ challenge })
    onCopied?.()
  }

  return (
    <article id={`sample-panel-${index}`} className="fp-card flex min-w-0 flex-col gap-3 p-4" data-warning={anomalous || undefined} aria-label={t('detect.sample', { n: index + 1 })}>
      <div className="flex h-9 items-center justify-between gap-2">
        <span className="text-card-title">{t('detect.sample', { n: index + 1 })}</span>
        <div className="flex items-center gap-1">
          {onCollapse && <Button variant="ghost" size="sm" onClick={onCollapse} aria-label={`${t('detect.collapse')} ${t('detect.sample', { n: index + 1 })}`}>
            {t('detect.collapse')}<ChevronDown data-icon="inline-end" className="rotate-180" />
          </Button>}
          <StateBadge sample={sample} expected={challenge.expected_count} />
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger render={<DropdownMenuTrigger render={<Button variant="ghost" size="icon-lg" aria-label={t('detect.more')} />} />}>
                <MoreVertical />
              </TooltipTrigger>
              <TooltipContent>{t('detect.more')}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                {sample.errorText && <DropdownMenuItem onClick={onShowError}>{t('detect.viewError')}</DropdownMenuItem>}
                <DropdownMenuItem disabled={busy || locked || !visibleText} onClick={() => onChange('')}>{t('detect.clearReply')}</DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="relative h-px bg-border">
        {busy && <PixelShader effect="march" cell={2} className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 text-muted-foreground/60" />}
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex h-6 items-center justify-between">
          <span className="text-meta text-muted-foreground">{t('detect.prompt')}</span>
          <Button variant="ghost" size="sm" onClick={copy}
            className={cn('h-6 px-2', copied ? 'text-success hover:text-success' : 'text-primary hover:text-primary')}>
            <CopyIcon data-icon="inline-start" aria-hidden />
            <span className="grid" aria-live="polite" aria-atomic="true">
              <span className={cn('col-start-1 row-start-1', copied && 'invisible')}>{t('detect.copy')}</span>
              <span className={cn('col-start-1 row-start-1', !copied && 'invisible')}>{t('detect.copied')}</span>
            </span>
          </Button>
        </div>
        {/* The original prompt reserves its space while the optional question is visible. */}
        <div className="grid min-w-0 grid-cols-1">
          <motion.div className="relative col-start-1 row-start-1 flex min-w-0 flex-col gap-1"
            inert={!!poll} initial={false} animate={{ opacity: poll ? 0 : 1 }}
            transition={reduced ? snappy : { duration: 0.1, delay: poll ? 0 : 0.1 }}>
            <AnimatePresence initial={false} mode="popLayout">
              <motion.div
                key={challenge.id}
                initial={reduced ? false : { opacity: 0, y: 8, filter: 'blur(4px)' }}
                animate={{ opacity: 1, y: 0, filter: 'blur(0px)', transitionEnd: { filter: 'none' } }}
                exit={{ opacity: 0, y: -8, filter: 'blur(4px)' }}
                transition={{ ...smooth, delay: reduced ? 0 : index * 0.06 }}
              >
                <PromptText text={challenge.prompt} />
              </motion.div>
            </AnimatePresence>
            {promptNote && <p className="text-meta text-muted-foreground">{promptNote}</p>}
          </motion.div>
          <AnimatePresence key={challenge.id}>
            {poll && <motion.div key="poll" className="col-start-1 row-start-1 flex min-w-0 flex-col gap-1 overflow-clip"
              initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0, transition: reduced ? snappy : { duration: 0.1 } }}
              transition={reduced ? snappy : { height: snappy, opacity: { duration: 0.14, delay: 0.1 } }}>
              {poll}
              <p className="mt-auto text-body text-muted-foreground">{t('detect.pollLength', { count: number(challenge.expected_count) })}</p>
            </motion.div>}
          </AnimatePresence>
        </div>
      </div>
      <div className="h-px bg-border" />
      <div className="flex min-h-0 flex-col gap-1">
        <label htmlFor={emptyFailure ? undefined : replyId} className="flex h-6 items-center text-meta text-muted-foreground">{t('detect.reply')}</label>
        {emptyFailure ? (
          <div id={replyId} className="flex h-48 shrink-0 items-center justify-center overflow-auto rounded-lg border border-dashed border-input p-3">
            {failure}
          </div>
        ) : busy || visibleText || mode === 'manual' ? (
          <div className="relative">
            <Textarea
              ref={replyRef}
              id={replyId}
              value={visibleText}
              readOnly={busy || locked}
              aria-busy={busy}
              aria-describedby={replacementFailed || unaccepted || sample.state === 'rejected' ? `${replyId}-status` : undefined}
              onChange={e => onChange(e.target.value)}
              placeholder={t('detect.replyPlaceholder')}
              aria-label={`${t('detect.sample', { n: index + 1 })} · ${t('detect.reply')}`}
              className="fp-reply text-body"
              spellCheck={false}
            />
            {busy && !visibleText && <PixelShader effect="rain" className="absolute inset-px rounded-[calc(var(--radius)-1px)] text-muted-foreground/30" />}
          </div>
        ) : (
          <button
            type="button"
            id={replyId}
            className="fp-reply relative isolate flex w-full items-center justify-center overflow-hidden rounded-lg border border-dashed border-input text-body text-muted-foreground hover:bg-muted disabled:opacity-50"
            disabled={!canSample || locked}
            onClick={onResample}
          >
            <PixelShader effect="dither" className="absolute inset-0 -z-10 text-muted-foreground/20" />
            {t('detect.waitingSample')}
          </button>
        )}
        {!emptyFailure && (sample.state === 'rejected' || replacementFailed || unaccepted) && <div id={`${replyId}-status`} className="flex flex-col gap-1">
          {failure}
          {replacementFailed && <p className="text-meta text-muted-foreground">{t('detect.previousReplyKept')}</p>}
          {unaccepted && <p className="text-meta text-muted-foreground">{t('detect.partialReplyHelp')}</p>}
        </div>}
      </div>
      <div className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
        <span>
          {t('detect.numbers', { count })}
          {visibleText.trim() && count < min ? ` · ${t('detect.numbersNeeded', { min })}` : ''}
          {sample.elapsedMs !== undefined ? ` · ${t('detect.seconds', { s: (sample.elapsedMs / 1000).toFixed(1) })}` : ''}
          {sample.throughput && !busy && <>
            {' · '}
            <Tooltip>
              <TooltipTrigger render={<span className="cursor-help underline decoration-dotted underline-offset-2" />}>
                {t('detect.ttft', { s: (sample.throughput.ttftMs / 1000).toFixed(1) })}
                {sample.throughput.tokensPerSecond !== undefined && ` · ${t('detect.tps', { n: `${sample.throughput.estimated ? '≈' : ''}${Math.round(sample.throughput.tokensPerSecond)}` })}`}
              </TooltipTrigger>
              <TooltipContent className="max-w-64">{t('detect.throughputHelp')}</TooltipContent>
            </Tooltip>
          </>}
        </span>
        {busy ? (
          <Button variant="ghost" size="sm" className="h-6 px-2 text-primary hover:text-primary" onClick={onStop}>{t('detect.stop')}</Button>
        ) : mode === 'api' && (sample.text || sample.state === 'rejected' || sample.state === 'stopped') ? (
          <Button variant="ghost" size="sm" className="h-6 px-2 text-primary hover:text-primary" disabled={!canSample || locked} onClick={onResample}>{t('detect.resample')}</Button>
        ) : null}
      </div>
      <span className="sr-only">{number(count)}</span>
    </article>
  )
}

function PromptText({ text }: { text: string }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const promptId = useId()
  return (
    <div className="flex flex-col items-start gap-1">
      <p id={promptId} className={cn('text-body whitespace-pre-wrap [overflow-wrap:anywhere]', !open && 'line-clamp-4')}>{text}</p>
      <Button variant="ghost" size="sm" className="h-6 px-0 text-primary hover:bg-transparent hover:text-primary" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={promptId}>
        {t(open ? 'detect.collapse' : 'detect.expand')}
        <ChevronDown data-icon="inline-end" className={cn('transition-transform', open && 'rotate-180')} />
      </Button>
    </div>
  )
}


/** `extra` is a fourth entry after the samples, such as the tokenizer probe. */
export function SampleStrip({ samples, challenges, expanded, anomalous, onToggle, extra, idPrefix = 'sample' }: { samples: Pick<SampleUI, 'text'>[]; challenges: Challenge[]; expanded: number | null; anomalous: number[]; onToggle: (i: number) => void; extra?: ReactNode; idPrefix?: string }) {
  const { t } = useI18n()
  return (
    <div className={cn('grid gap-2', extra ? 'grid-cols-4' : 'grid-cols-3')}>
      {samples.map((sample, i) => (
        <button
          key={challenges[i].id}
          type="button"
          id={`${idPrefix}-trigger-${i}`}
          className={cn('fp-card flex h-11 min-w-0 items-center justify-between gap-2 px-3 text-left text-body hover:bg-muted', expanded === i && 'bg-muted')}
          data-warning={anomalous.includes(i) || undefined}
          aria-expanded={expanded === i}
          aria-controls={expanded === i ? `${idPrefix}-panel-${i}` : undefined}
          onClick={() => onToggle(i)}
        >
          <span className="truncate">
            {t('detect.sample', { n: i + 1 })}
            <span className="hidden text-muted-foreground sm:inline"> · {t('detect.numbers', { count: parseNumbers(sample.text).length })}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1">
            {anomalous.includes(i) && <TriangleAlert className="size-4 text-warning" aria-hidden="true" />}
            <ChevronDown className={cn('size-4 transition-transform', expanded === i && 'rotate-180')} />
          </span>
        </button>
      ))}
      {extra}
    </div>
  )
}
