import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { motion, useMotionValueEvent, useSpring } from 'framer-motion'
import { Info, TriangleAlert } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { FingerprintPalette } from '@/components/fingerprint-palette'
import { PixelShader } from '@/components/pixel-shader'
import { ReplayWarning } from '@/components/replay-warning'
import { SponsorLink } from '@/components/sponsor-link'
import type { Mode } from '@/components/sample-card'
import { useI18n } from '@/i18n'
import { brandLogos } from '@/lib/brand-logos'
import { listItem, listStagger, spring as motionSpring, useMotionPreset } from '@/lib/motion'
import { isUnscorable, type ResultWarnings } from '@/lib/result-confidence'
import type { Analysis } from '@lmfpd/shared/types'
import { exactReplay } from '@lmfpd/shared/replay'

const VISIBLE = 4
// gpt-6.1-sol shares this fingerprint identity; the result explains why they cannot be separated.
const ASTRA_MODEL = 'gpt-6-astra'

export function AnimatedPercent({ value, className }: { value: number; className?: string }) {
  const { percent } = useI18n()
  const { reduced } = useMotionPreset()
  const spring = useSpring(reduced ? value : 0, motionSpring.gentle)
  const [shown, setShown] = useState(reduced ? value : 0)
  useEffect(() => { if (reduced) spring.jump(value); else spring.set(value) }, [spring, value, reduced])
  useMotionValueEvent(spring, 'change', v => setShown(v))
  return <span className={className} aria-label={percent(value)}>{percent(reduced ? value : Math.min(1, Math.max(0, shown)))}</span>
}

export function ConfidenceBar({ value }: { value: number | null }) {
  const { gentle, reduced } = useMotionPreset()
  return (
    <div className="fp-bar" aria-hidden="true">
      {value !== null && (
        <motion.span style={{ width: '100%', transformOrigin: 'left' }} initial={reduced ? false : { scaleX: 0 }} animate={{ scaleX: Math.min(1, Math.max(0, value)) }} transition={gentle} />
      )}
    </div>
  )
}

export function ResultPanel({ result, palette, warnings, mode, onReplacePrompts }: { result: Analysis; palette: string[] | null; warnings: ResultWarnings; mode: Mode; onReplacePrompts?: () => void }) {
  const titleId = useId()
  const { t, percent } = useI18n()
  const [all, setAll] = useState(false)
  const { reduced } = useMotionPreset()
  const notModel = result.decision === 'not_model'
  const unscorable = isUnscorable(result)
  const sampleNumbers = warnings?.anomalous_samples
  const top = result.results[0]
  const logo = top && brandLogos[top.family]
  const topConfidence = top?.probability ?? null
  const hasScores = result.results.some(r => r.probability !== null)
  // Only collapse the trailing values that round to zero at the displayed precision.
  // Unscored candidates still have a meaningful rank.
  const zero = percent(0)
  let ranked = result.results.length
  while (ranked > 1) {
    const value = result.results[ranked - 1].probability
    if (value === null || percent(value) !== zero) break
    ranked--
  }
  const preview = Math.min(VISIBLE, ranked)
  const rows = all ? result.results : result.results.slice(0, preview)
  const section = useRef<HTMLElement>(null)

  // The samples collapse when verification starts, so a page scrolled down to them would open below the result.
  useLayoutEffect(() => {
    const el = section.current!
    if (el.closest('[role="dialog"]')) return
    const { top } = el.getBoundingClientRect()
    if (top < parseFloat(getComputedStyle(el).scrollMarginTop) || top > window.innerHeight / 2) el.scrollIntoView()
  }, [])

  return (
    <section ref={section} className="flex scroll-mt-[calc(var(--fp-topbar-height)+1.5rem)] flex-col gap-6" aria-labelledby={titleId}>
      <h2 id={titleId} className="text-section-title">{t('detect.result')}</h2>
      <div className="fp-card flex flex-col gap-1 overflow-hidden p-4">
        {unscorable ? (
          <>
            <span className="text-meta text-muted-foreground">{t('detect.result')}</span>
            <span className="text-display">{t(notModel ? 'detect.notModel' : 'detect.unscorable')}</span>
            <span className="text-body text-muted-foreground">{notModel ? t(sampleNumbers ? 'detect.notModelPromptBody' : 'detect.notModelBody') : t('detect.unscorableBody', { used: result.used_outputs })}</span>
            <PixelShader effect="static" className="mt-3 h-16 w-full rounded-lg text-muted-foreground/40" />
          </>
        ) : (
          <div className="fp-result-summary">
            <div className="flex min-w-0 flex-col-reverse items-start gap-2 sm:flex-row sm:items-center sm:gap-4">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-meta text-muted-foreground">{t('detect.topLabel')}</span>
                <Link to={`/library/${encodeURIComponent(top.model)}`} className="text-display rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [overflow-wrap:anywhere]">
                  {top.display_name}
                </Link>
                {top.family_name && <span className="text-body text-muted-foreground">{top.family_name}</span>}
              </div>
              {logo && <PixelShader effect="logo" image={logo} className="size-12 shrink-0 text-foreground sm:size-18" />}
            </div>
            {palette && <FingerprintPalette cells={palette} label={t('detect.palette')} title={t('library.paletteHint')} className="fp-result-palette size-24 bg-card" />}
            <div className="fp-result-score flex flex-col items-end gap-1 text-right">
              {topConfidence === null
                ? <span className="text-body text-muted-foreground">{t('detect.scoreUnavailable')}</span>
                : <AnimatedPercent value={topConfidence} className="text-display-number" />}
              <span className="text-meta text-muted-foreground">{t('detect.confidence')}</span>
              <span className="text-meta text-muted-foreground">
                {t('detect.resultSourceBefore')}<span className="fp-mono">lm.ikale.io</span>{t('detect.resultSourceAfter')}
              </span>
            </div>
          </div>
        )}
      </div>
      {warnings?.replay && <ReplayWarning replay={warnings.replay} />}
      {sampleNumbers && (
        <Alert variant="warning" className="p-4">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{t('detect.anomalousSamples', { samples: sampleNumbers.join(', ') })}</AlertTitle>
          {onReplacePrompts && <AlertDescription>{t('detect.anomalousHelp')}</AlertDescription>}
          {onReplacePrompts && <div className="col-start-2 mt-3">
            <Button variant="outline" size="sm" onClick={onReplacePrompts}>{t(mode === 'api' ? 'detect.anomalousReplace' : 'detect.anomalousReplaceManual')}</Button>
          </div>}
        </Alert>
      )}
      {warnings?.low_confidence && (
        <Alert variant="warning" className="p-4">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{t('detect.lowConfidence')}</AlertTitle>
        </Alert>
      )}
      {!unscorable && top.model === ASTRA_MODEL && (
        <Alert className="p-4">
          <Info aria-hidden="true" />
          <AlertTitle>{t('detect.astraNoteTitle')}</AlertTitle>
          <AlertDescription>{t('detect.astraNoteBody')}</AlertDescription>
        </Alert>
      )}
      {!unscorable && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 text-body">
          <p className="text-muted-foreground">{exactReplay(result.replay) ? t('replay.noConfidence')
            : result.used_outputs < 3 ? t('detect.partialNote', { n: result.used_outputs }) : t('detect.rankingNote')}</p>
          {onReplacePrompts && <SponsorLink slot="result" />}
        </div>
      )}
      {!unscorable && (
        <div className="fp-card fp-custom-result-list">
          <motion.ol className="px-4" variants={reduced ? undefined : listStagger} initial={reduced ? false : 'hidden'} animate="show" aria-label={t('detect.result')}>
            {rows.map((r, i) => {
              const v = r.probability
              return (
                <motion.li key={r.model} className="fp-result-row text-body" data-unscored={!hasScores || undefined} variants={!reduced && i < VISIBLE ? listItem : undefined}>
                  <span className="text-muted-foreground">{i + 1}</span>
                  <span className="fp-result-name min-w-0 break-words font-medium">{r.display_name}</span>
                  <span className="fp-result-family truncate text-muted-foreground">{r.family_name}</span>
                  {hasScores && <>
                    <ConfidenceBar value={v} />
                    <span className="fp-result-percent text-right" aria-label={t('detect.confidence')}>{v === null ? '—' : percent(v)}</span>
                  </>}
                </motion.li>
              )
            })}
            {result.results.length > preview && (
              <li className="flex min-h-12 flex-wrap items-center gap-x-3 border-t border-border">
                <Button variant="ghost" size="sm" className="h-11 px-2 text-primary hover:text-primary md:h-7" onClick={() => setAll(a => !a)} aria-expanded={all}>
                  {all ? t('detect.showLess') : t('detect.showAll', { n: result.results.length })}
                </Button>
                {!all && ranked < result.results.length && (
                  <span className="text-meta text-muted-foreground">{t('detect.zeroTail', { n: result.results.length - ranked, value: zero })}</span>
                )}
              </li>
            )}
          </motion.ol>
        </div>
      )}
      <div className="flex flex-col gap-2 text-body text-muted-foreground">
        <p>{t('detect.disclaimer')}</p>
        <details>
          <summary className="cursor-pointer">{t('detect.limitsTitle')}</summary>
          <p className="mt-2">{t('detect.limitsDetail')}</p>
          <p className="mt-2">{t('detect.limitsExamples')}</p>
        </details>
      </div>
    </section>
  )
}
