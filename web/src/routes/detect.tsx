import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router'
import { AnimatePresence, motion } from 'framer-motion'
import { ArrowUpRight, Copy, Download, Loader2, MoreVertical, RefreshCw, Star, Terminal } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ApiConfigPanel } from '@/components/api-config-panel'
import { PixelShader, PixelSpinner } from '@/components/pixel-shader'
import { downloadBytes, downloadFraction, ProgressCells } from '@/components/detector-progress'
import { useDetectorDownload } from '@/lib/detector'
import { Segmented } from '@/components/segmented'
import { RecentModels } from '@/components/recent-models'
import { ManualPoll, offerManualPoll, type ManualAnswer } from '@/components/manual-poll'
import { ResultPanel } from '@/components/result-panel'
import { MonoizeStrip } from '@/components/monoize-strip'
import { SponsorLink } from '@/components/sponsor-link'
import { SampleCard, SampleStrip, isBusyState, type Mode, type SampleUI } from '@/components/sample-card'
import { TokenizerCard, TokenizerDetails, TokenizerStripButton } from '@/components/tokenizer-panel'
import { useI18n } from '@/i18n'
import * as client from '@/lib/client'
import { configComplete, useApiConfig, type WebApiConfig } from '@/lib/config'
import { describeError, redactSecrets } from '@/lib/errors'
import { downloadResultImage, renderResultImage } from '@/lib/export-image'
import { resultWarnings } from '@/lib/result-confidence'
import { useMotionPreset } from '@/lib/motion'
import { useModelMatchCelebration } from '@/lib/use-model-match-celebration'
import { trackDetection, trackEvent } from '@/lib/telemetry'
import { apiEffortLabel, apiHostname, apiStatsEnabled } from '@/lib/detection-stats'
import { SITE_PROXY } from '@/lib/route'
import { useTokenizerProbe } from '@/lib/use-tokenizer-probe'
import { useHistoryRecorder } from '@/lib/detection-history'
import { useConnectionRoute } from '@/lib/use-connection-route'
import { docsHref } from '@/lib/docs'
import { markStarVisited, REPOSITORY_URL, starPromptAllowed } from '@/lib/star'
import { toastWithStar } from '@/components/star-prompt'
import type { Analysis, Challenge, CodedError, CollectionProgress } from '@lmfpd/shared/types'
import { redactPrivateMetadata } from '@lmfpd/shared/privacy'
import { anomalousSamples } from '@lmfpd/shared/sample-distribution'

type Phase = 'edit' | 'sampling' | 'computing' | 'result'
/** A sample index, or the tokenizer probe in the fourth slot of the sample strip. */
type Expanded = number | 'tokenizer' | null
const idle = (): SampleUI => ({ text: '', state: 'idle' })
const cliCommand = 'bunx lmfpd@latest --help'
const MotionRefresh = motion.create(RefreshCw)
const replayModel = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('replay') : null

function safeError(message: string | undefined, key: string): string | undefined {
  if (!message) return undefined
  return redactPrivateMetadata(redactSecrets(message, key))
}

export default function DetectRoute() {
  const i18n = useI18n()
  const { t, percent } = i18n
  const { snappy, smooth, reduced } = useMotionPreset()
  const { pathname } = useLocation()
  const active = pathname === '/'
  const [params, setParams] = useSearchParams()
  const [mode, setMode] = useState<Mode>(() => params.get('mode') === 'api' || replayModel ? 'api' : 'manual')
  useEffect(() => {
    if (active && (params.get('mode') === 'api') !== (mode === 'api')) {
      setParams(mode === 'api' ? { mode: 'api' } : {}, { replace: true })
    }
  }, [active, mode, params, setParams])
  const tokenizer = useTokenizerProbe()
  const connection = useConnectionRoute()
  const detectorDownload = useDetectorDownload()
  const detectorFraction = downloadFraction(detectorDownload)
  const detectorBytes = downloadBytes(detectorDownload, t)

  const [challenges, setChallenges] = useState<Challenge[]>(() => client.generateChallenges(3))
  const [samples, setSamples] = useState<SampleUI[]>(() => [idle(), idle(), idle()])
  const [computing, setComputing] = useState(false)
  const [detection, setResult] = useState<{ result: Analysis; anomalous: number[] } | null>(null)
  const result = detection?.result ?? null
  const anomalous = detection?.anomalous ?? []
  const saveHistory = useHistoryRecorder(result, tokenizer.session)
  const warnings = result ? resultWarnings(result, anomalous) : undefined
  /** Palette of the answers behind `result`; it arrives after the result and stays null when it cannot be drawn. */
  const [palette, setPalette] = useState<string[] | null>(null)
  const [exporting, setExporting] = useState(false)
  const [resultModel, setResultModel] = useState<string | null>(null)
  const [poll, setPoll] = useState<'open' | ManualAnswer | null>(null)
  const pollDrawn = useRef(false)
  const [expanded, setExpanded] = useState<Expanded>(null)
  const [errorDetail, setErrorDetail] = useState<string | null>(null)
  /** Turns the rotate icon half a turn per rotation. */
  const [rotations, setRotations] = useState(0)
  const askedStar = useRef(false)
  const [config, update, profileManager] = useApiConfig(() => toast.error(t('api.profileStorageFailed')), replayModel)
  const previousProfileId = useRef(profileManager.activeId)
  const [apiConfigOpen, setApiConfigOpen] = useState(() => !configComplete(config))
  const apiConfigRef = useRef<HTMLDivElement>(null)
  /** One controller per running sample, so each card starts and stops on its own. */
  const runs = useRef(new Map<number, AbortController>())
  const verifying = useRef<object | null>(null)
  /** Changes when everything stops, the page restarts or a verification begins; a run waiting for its route then does not start. */
  const generation = useRef(0)
  const mounted = useRef(true)
  const samplesRef = useRef(samples)
  const challengesRef = useRef(challenges)
  /** The configuration of the last reply the API returned for each index, so a resample asks the same endpoint. */
  const sampled = useRef<(WebApiConfig | undefined)[]>([])
  useLayoutEffect(() => {
    if (previousProfileId.current === profileManager.activeId) return
    previousProfileId.current = profileManager.activeId
    restart()
  }, [profileManager.activeId])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      for (const controller of runs.current.values()) controller.abort()
      runs.current.clear()
    }
  }, [])

  const filled = samples.filter(s => s.text.trim()).length
  const sampling = samples.some(sample => isBusyState(sample.state))
  const phase: Phase = computing ? 'computing' : sampling ? 'sampling' : result ? 'result' : 'edit'
  const locked = sampling || computing || connection.checking
  const canSample = configComplete(config) && !computing && !connection.checking
  const probeShown = mode === 'api' && tokenizer.session.phase !== 'idle'
  useModelMatchCelebration(result, resultModel, active && mode === 'api' && phase === 'result')

  function replaceSamples(next: SampleUI[]) {
    samplesRef.current = next
    setSamples(next)
  }

  function replaceChallenges(next: Challenge[]) {
    // Poll answers describe only the prompts that were on screen when the user answered.
    pollDrawn.current = false
    setPoll(null)
    challengesRef.current = next
    setChallenges(next)
  }

  function patch(index: number, changes: Partial<SampleUI>) {
    replaceSamples(samplesRef.current.map((sample, i) => i === index ? { ...sample, ...changes } : sample))
  }

  /**
   * Stops the given samples, or all of them; other samples keep running.
   * Stopping all of them also stops the tokenizer probe, which serves every sample.
   */
  function stop(indexes?: number[]) {
    if (!indexes) {
      generation.current++
      tokenizer.stop()
    }
    const stopped = (indexes ?? [...runs.current.keys()]).filter(i => runs.current.has(i))
    if (!stopped.length) return
    for (const i of stopped) {
      runs.current.get(i)!.abort()
      runs.current.delete(i)
    }
    replaceSamples(samplesRef.current.map((sample, i) => stopped.includes(i) && isBusyState(sample.state)
      ? { ...sample, state: 'stopped', draftText: sample.text.trim() ? undefined : sample.draftText, errorCode: undefined, errorText: undefined }
      : sample))
  }

  useEffect(() => {
    if (pathname === '/') return
    // Looking up a previous result should not cancel the current run.
    if (pathname !== '/history') stop()
    setErrorDetail(null)
  }, [pathname])

  /** Opens the API configuration and focuses the first missing field. Returns whether the configuration is usable. */
  function requireConfig(requestConfig: WebApiConfig) {
    if (configComplete(requestConfig)) return true
    setApiConfigOpen(true)
    requestAnimationFrame(() => {
      const inputs = apiConfigRef.current?.querySelectorAll<HTMLInputElement>('[data-api-required]')
      Array.from(inputs ?? []).find(input => !input.value.trim())?.focus()
    })
    toast.error(t('api.incomplete'))
    return false
  }

  /** Decides the route of a run from the connection setting. Returns null when nothing may be sent. */
  async function resolveRoute(requestConfig: WebApiConfig): Promise<client.Route | null> {
    try {
      return await connection.resolve(requestConfig)
    } catch (error) {
      toast.error(describeError(i18n, error))
      if ((error as CodedError).code === 'proxy_missing') {
        setApiConfigOpen(true)
        requestAnimationFrame(() => apiConfigRef.current?.querySelector<HTMLInputElement>('#proxy-worker-url')?.focus())
      }
      return null
    }
  }

  async function sampleIndexes(requested: number[], requestConfig: WebApiConfig = config) {
    const indexes = requested.filter(i => !runs.current.has(i))
    if (!indexes.length || verifying.current || !mounted.current || connection.checking) return
    if (!requireConfig(requestConfig)) return
    const token = generation.current
    const route = await resolveRoute(requestConfig)
    if (!route || generation.current !== token || verifying.current || !mounted.current || indexes.some(i => runs.current.has(i))) return
    const frozenConfig = { ...requestConfig, parallel: indexes.length > 1 && (requestConfig.parallel ?? false) }
    const controllers = new Map(indexes.map(i => [i, new AbortController()]))
    for (const [i, controller] of controllers) runs.current.set(i, controller)
    // The probe measures the upstream itself, so one probe serves every sample drawn with this configuration.
    if (requestConfig.tokenizerProbe && tokenizer.needed(requestConfig)) void tokenizer.start(requestConfig, route)
    replaceSamples(samplesRef.current.map((sample, i) => indexes.includes(i)
      ? { ...sample, draftText: '', state: 'pending', errorCode: undefined, httpStatus: undefined, errorText: undefined, elapsedMs: undefined, throughput: undefined }
      : sample))

    const accepted: boolean[] = []
    if (frozenConfig.parallel) accepted.push(...await Promise.all(indexes.map(i => sampleOne(i, frozenConfig, controllers.get(i)!, route))))
    else for (const i of indexes) accepted.push(await sampleOne(i, frozenConfig, controllers.get(i)!, route))
    if (frozenConfig.autoVerify && accepted.every(Boolean) && samplesRef.current.every(sample => sample.text.trim())) {
      void verify()
    }
  }

  async function sampleOne(index: number, requestConfig: WebApiConfig, controller: AbortController, route: client.Route): Promise<boolean> {
    const current = () => mounted.current && runs.current.get(index) === controller
    if (!current()) return false
    const apiHost = route.kind === 'proxy' && route.endpoint === SITE_PROXY && apiStatsEnabled()
      ? apiHostname(requestConfig.baseUrl) : undefined
    let accepted = false
    let startedAt: number | undefined

    // Keep the options from this attempt even if the user edits the form before opening details.
    function errorDetails(message?: string) {
      if (!message) return undefined
      const { apiKey, format, effort, serviceTier } = requestConfig
      const settings: string[] = [format]
      if (effort && effort !== 'default') settings.push(`effort=${effort}`)
      if (serviceTier !== 'default') settings.push(`tier=${serviceTier}`)
      return safeError(`${message}\n\n${settings.join(' · ')}`, apiKey)
    }

    function applyProgress(progress: CollectionProgress) {
      const challenge = progress.challenges?.[0]
      if (!current() || !challenge || accepted) return
      const state = challenge.state ?? 'pending'
      if (state === 'requesting' && startedAt === undefined) startedAt = performance.now()
      const finished = state === 'done' || state === 'capped' || state === 'rejected'
      const elapsedMs = finished && startedAt !== undefined ? performance.now() - startedAt : undefined
      if ((state === 'done' || state === 'capped') && challenge.text.trim()) {
        accepted = true
        sampled.current[index] = requestConfig
        patch(index, { text: challenge.text, apiHost, draftText: undefined, state, elapsedMs, throughput: challenge.throughput, errorCode: undefined, httpStatus: undefined, errorText: undefined })
        setResult(null)
      } else {
        const previous = samplesRef.current[index]
        patch(index, {
          draftText: state === 'rejected' && previous.text.trim() ? undefined : challenge.text,
          state, elapsedMs, throughput: challenge.throughput,
          errorCode: state === 'rejected' ? challenge.errorCode : undefined,
          httpStatus: state === 'rejected' ? challenge.httpStatus : undefined,
          errorText: state === 'rejected' ? errorDetails(challenge.error) : undefined,
        })
      }
    }

    try {
      await client.testApi(requestConfig, [challengesRef.current[index]], applyProgress, route, controller.signal)
    } catch (error) {
      if (!current()) return false
      const coded = error as CodedError
      const sample = samplesRef.current[index]
      if (isBusyState(sample.state)) patch(index, { state: 'rejected', draftText: sample.text.trim() ? undefined : sample.draftText, errorCode: coded?.code, httpStatus: coded?.httpStatus, errorText: errorDetails(error instanceof Error ? error.message : undefined) })
    }
    if (current()) runs.current.delete(index)
    return accepted
  }

  // An edited reply or a mix of upstreams cannot be attributed to one API host.
  function sampledOrigin(analysis: Analysis) {
    if (!apiStatsEnabled() || !apiHostname(config.baseUrl)) return
    let host: string | undefined
    const efforts = new Set<string>()
    for (const { index, accepted } of analysis.diagnostics) {
      if (!accepted) continue
      const { apiHost } = samplesRef.current[index]
      const request = sampled.current[index]
      if (!apiHost || !request || request.model !== config.model || (host && host !== apiHost)) return
      host = apiHost
      efforts.add(apiEffortLabel(request.effort))
    }
    if (host) return { apiHost: host, effort: efforts.size === 1 ? [...efforts][0] : 'mixed' }
  }

  async function verify() {
    if (verifying.current || runs.current.size || !mounted.current || !samplesRef.current.some(sample => sample.text.trim())) return
    const token = {}
    verifying.current = token
    const run = ++generation.current
    const prompts = challengesRef.current
    const replies = samplesRef.current
    const outputs = replies.map((sample, i) => ({ text: sample.text, expected_count: prompts[i].expected_count }))
    setComputing(true)
    setExpanded(null)
    setPalette(null)
    try {
      // The result is the number fingerprint alone; a probe still running keeps going beside it.
      const analysis = await client.analyze(outputs)
      if (!mounted.current || verifying.current !== token) return
      const model = mode === 'api' ? config.model : null
      setResultModel(model)
      const anomalies = anomalousSamples(outputs.map((output, i) => analysis.diagnostics[i]?.accepted ? output.text : ''))
      setResult({ result: analysis, anomalous: anomalies })
      const requests = mode === 'api' ? sampled.current.filter((request, i): request is WebApiConfig =>
        !!request && !!outputs[i].text.trim() && replies[i].state !== 'idle') : []
      const savedSamples = prompts.map((challenge, i) => ({
        ...challenge,
        text: redactSecrets(replies[i].text, sampled.current[i]?.apiKey ?? config.apiKey),
        capped: replies[i].state === 'capped',
      }))
      const savePalette = saveHistory({ result: analysis, mode, anomalous: anomalies, samples: savedSamples }, requests)
      if (model) {
        const origin = sampledOrigin(analysis)
        if (origin) void trackDetection(model, analysis, origin)
      }
      if (mode === 'manual' && poll && poll !== 'open') void trackDetection(poll.model, analysis, poll)
      pollDrawn.current = true
      setPoll(null)
      // The palette only illustrates the result; a failed download leaves it out without delaying the ranking.
      client.answerPalette(outputs, analysis).then(cells => {
        if (cells) savePalette(cells)
        if (mounted.current && generation.current === run) setPalette(cells)
      }, () => {})
    } catch (error) {
      if (!mounted.current || verifying.current !== token) return
      toast.error(describeError(i18n, error, 'errors.analyze'))
    } finally {
      if (verifying.current === token) {
        verifying.current = null
        setComputing(false)
      }
    }
  }

  /** Probes again with the configuration of the probe on screen; the result on screen stays as it is. */
  async function retryProbe() {
    const requestConfig = tokenizer.session.config ?? config
    if (locked || tokenizer.busy || !requireConfig(requestConfig)) return
    const token = generation.current
    const route = await resolveRoute(requestConfig)
    if (route && generation.current === token && mounted.current) tokenizer.start(requestConfig, route)
  }

  /** Three new prompts; the replies and the result belonged to the old ones. */
  function freshPrompts() {
    replaceChallenges(client.generateChallenges(3))
    replaceSamples([idle(), idle(), idle()])
    sampled.current = []
    setResult(null)
    setExpanded(null)
  }

  function restart() {
    stop()
    tokenizer.reset()
    verifying.current = null
    setComputing(false)
    freshPrompts()
  }

  /** After a finished detection, Start over asks for a Star once per page session. */
  function restartAfterResult() {
    restart()
    window.scrollTo(0, 0)
    if (askedStar.current || !starPromptAllowed()) return
    askedStar.current = true
    toastWithStar(t('detect.restartReady'), t('detect.starAfterRestart'), 'message')
  }

  /** The probe measures the upstream rather than the prompts, so rotating keeps it. */
  function rotatePrompts() {
    if (locked) return
    setRotations(n => n + 1)
    freshPrompts()
  }

  /** Abnormal distributions follow the prompt, so retrying them needs new prompts. */
  function replacePrompts(indexes: number[]) {
    if (verifying.current || indexes.some(i => runs.current.has(i))) return
    const kept = challengesRef.current.filter((_, i) => !indexes.includes(i)).map(challenge => challenge.expected_count)
    const fresh = client.generateChallenges(indexes.length, kept)
    replaceChallenges(challengesRef.current.map((challenge, i) => indexes.includes(i) ? fresh[indexes.indexOf(i)] : challenge))
    replaceSamples(samplesRef.current.map((sample, i) => indexes.includes(i) ? idle() : sample))
    setResult(null)
    setExpanded(null)
    if (mode === 'api') void sampleIndexes(indexes, sampled.current[indexes[0]] ?? config)
  }

  function edit(i: number, text: string) {
    if (runs.current.has(i) || verifying.current) return
    patch(i, { text, apiHost: undefined, draftText: undefined, state: 'idle', errorCode: undefined, httpStatus: undefined, errorText: undefined, elapsedMs: undefined, throughput: undefined })
    setResult(null)
  }

  async function exportImage(action: 'copy' | 'save') {
    if (!result || exporting) return
    setExporting(true)
    try {
      if (action === 'copy') {
        // Start the write during the click, before the canvas waits for fonts and the logo.
        await navigator.clipboard.write([new ClipboardItem({
          'image/png': renderResultImage(result, palette, i18n, warnings),
        })])
        if (mounted.current) toast.success(t('detect.imageCopied'))
      } else {
        downloadResultImage(await renderResultImage(result, palette, i18n, warnings))
        if (mounted.current) toastWithStar(t('detect.imageSaved'), t('detect.starAfterImage'), 'success')
      }
    } catch {
      if (mounted.current) toast.error(t(action === 'copy' ? 'detect.imageCopyFailed' : 'detect.imageFailed'))
    } finally {
      if (mounted.current) setExporting(false)
    }
  }

  async function copyCliCommand() {
    try {
      await navigator.clipboard.writeText(cliCommand)
      toast.success(t('detect.cliCopied'))
    } catch {
      toast.error(t('detect.cliCopyFailed'))
    }
  }

  const emptyIndexes = samples.map((s, i) => (s.text.trim() ? -1 : i)).filter(i => i >= 0)
  const showStrip = phase === 'computing' || phase === 'result'
  const showProbeError = (detail: string) => setErrorDetail(safeError(detail, tokenizer.session.config?.apiKey ?? config.apiKey) ?? '')
  // The probe bills requests, so it can be stopped in every phase; while sampling, the action bar's Stop covers it.
  const stopProbe = tokenizer.busy && <Button variant="outline" className="h-9" onClick={tokenizer.stop}>{t('tokenizer.stop')}</Button>

  /** The probe belongs to API mode, so manual mode stops it and closes its details. */
  function changeMode(next: Mode) {
    if (locked || next === mode) return
    if (next === 'manual') {
      tokenizer.stop()
      if (expanded === 'tokenizer') setExpanded(null)
    }
    setPoll(null)
    setMode(next)
  }

  function collapseSample(index: number) {
    setExpanded(null)
    document.getElementById(`sample-trigger-${index}`)?.focus({ preventScroll: true })
  }

  function collapseProbe() {
    setExpanded(null)
    document.getElementById('tokenizer-trigger')?.focus({ preventScroll: true })
  }

  function onThirdCopy() {
    if (pollDrawn.current || challengesRef.current !== challenges || verifying.current) return
    pollDrawn.current = true
    if (!offerManualPoll()) return
    setPoll('open')
    trackEvent('manual-poll-view', { web_commit: __BUILD__.commit ?? 'unknown' })
  }

  function renderSample(index: number, collapsible = false) {
    const manualThird = index === 2 && mode === 'manual' && !collapsible
    // The source and model already count if the user goes straight to verification.
    const pending = poll !== 'open' && poll?.source === 'codex' && poll.model !== 'unknown' && !poll.effort ? poll : null
    // Keyed by slot, so a new prompt crossfades inside the card that stays.
    return <SampleCard
      key={index}
      index={index}
      challenge={challenges[index]}
      onCopied={manualThird ? onThirdCopy : undefined}
      poll={manualThird && (poll === 'open' || pending) && <ManualPoll pending={pending} onAnswer={setPoll} onDismiss={() => setPoll(null)} />}
      sample={samples[index]}
      mode={mode}
      canSample={canSample}
      locked={computing}
      onChange={text => edit(index, text)}
      onResample={() => sampleIndexes([index], sampled.current[index] ?? config)}
      onStop={() => stop([index])}
      onShowError={() => setErrorDetail(samples[index].errorText ?? null)}
      onCollapse={collapsible ? () => collapseSample(index) : undefined}
      anomalous={anomalous.includes(index)}
    />
  }

  return (
    <div className="fp-page">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h1 className="text-h1">{t('detect.title')}</h1>
        {/* Between the title and the mode switch from 1280px; below that it takes its own line under them. */}
        <RecentModels className="order-last basis-full xl:order-none xl:flex-1 xl:basis-0" />
        <Segmented label={t('detect.modeLabel')} value={mode} onChange={changeMode} disabled={locked} options={[{ value: 'manual', label: t('detect.modeManual') }, { value: 'api', label: t('detect.modeApi') }]} />
      </div>

      <div className="flex flex-col gap-2">
        <aside className="fp-cli-panel relative isolate overflow-hidden" aria-label={t('detect.cliTitle')}>
          <PixelShader effect="rain" className="absolute inset-0 -z-10 text-muted-foreground/30 [mask-image:linear-gradient(90deg,transparent_25%,#000_70%)]" />
          <div className="fp-cli-intro flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
            <div className="flex min-w-0 items-center gap-2">
              <Terminal className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <strong className="shrink-0 font-medium">{t('detect.cliTitle')}</strong>
              <span className="hidden text-muted-foreground sm:inline">{t('detect.cliDescription')}</span>
            </div>
            <button type="button" className="fp-cli-command" onClick={copyCliCommand} aria-label={t('detect.cliCopy', { command: cliCommand })} title={t('detect.cliCopy', { command: cliCommand })}>
              <code className="fp-mono text-meta"><span>bunx</span> lmfpd@latest <span>--help</span></code>
              <Copy className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
          </div>
          <div className="fp-cli-resources">
            <SponsorLink slot="promo" />
            <span className="fp-cli-links">
              <a href={docsHref(i18n.locale, 'cli')} target="_blank" rel="noopener noreferrer" className="fp-cli-link">
                <span className="sm:hidden">{t('detect.cliGuideShort')}</span>
                <span className="hidden sm:inline">{t('detect.cliGuide')}</span>
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </a>
              <a href={docsHref(i18n.locale, 'sdk')} target="_blank" rel="noopener noreferrer" className="fp-cli-link" title={t('detect.sdkDescription')}>
                <span className="sm:hidden">SDK</span>
                <span className="hidden sm:inline">{t('detect.sdkGuide')}</span>
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </a>
            </span>
          </div>
        </aside>
        <MonoizeStrip />
      </div>

      <AnimatePresence initial={false}>
        {mode === 'api' && <motion.div
          key="api-configuration"
          initial={{ height: 0, opacity: 0, marginBottom: -24 }}
          animate={{ height: 'auto', opacity: 1, marginBottom: 0 }}
          exit={{ height: 0, opacity: 0, marginBottom: -24 }}
          transition={snappy}
          className="shrink-0 overflow-hidden"
        >
          <ApiConfigPanel containerRef={apiConfigRef} open={apiConfigOpen} onOpenChange={setApiConfigOpen} config={config} update={update} profileManager={profileManager} disabled={locked} />
        </motion.div>}
      </AnimatePresence>

      <section className="flex flex-col gap-4" aria-label={t('detect.samples')}>
        {showStrip && <SampleStrip samples={samples} challenges={challenges} expanded={typeof expanded === 'number' ? expanded : null} anomalous={anomalous}
          onToggle={i => setExpanded(e => (e === i ? null : i))}
          extra={probeShown ? <TokenizerStripButton session={tokenizer.session} expanded={expanded === 'tokenizer'} onToggle={() => setExpanded(e => (e === 'tokenizer' ? null : 'tokenizer'))} /> : undefined} />}
        {showStrip ? (
          <AnimatePresence initial={false}>
            {expanded !== null && <motion.div
              key="sample-details"
              initial={{ height: 0, opacity: 0, marginTop: -16 }}
              animate={{ height: 'auto', opacity: 1, marginTop: 0 }}
              exit={{ height: 0, opacity: 0, marginTop: -16 }}
              transition={reduced ? { duration: 0 } : snappy}
              className="overflow-hidden"
            >
              {expanded === 'tokenizer'
                ? <TokenizerDetails session={tokenizer.session} onShowError={showProbeError} onCollapse={collapseProbe} onRetry={retryProbe} canRetry={!locked && config.tokenizerProbe} />
                : renderSample(expanded, true)}
            </motion.div>}
          </AnimatePresence>
        ) : <>
          <div className="fp-grid-samples">{challenges.map((_, index) => renderSample(index))}</div>
          {probeShown && <TokenizerCard session={tokenizer.session} onShowError={showProbeError} onRetry={() => void retryProbe()} canRetry={!locked && config.tokenizerProbe} />}
        </>}
      </section>

      {phase === 'computing' && (detectorDownload.status === 'loading' ? (
        // Scoring waits for the detector download; say so instead of showing a plain computing line.
        <div className="flex h-12 flex-col justify-center gap-2">
          <div className="flex items-center gap-2 text-body text-muted-foreground">
            <PixelSpinner />
            <span role="status">{t('detect.waitingDetector')}</span>
            {detectorBytes && <span className="ms-auto text-meta tabular-nums">{detectorBytes}</span>}
          </div>
          <ProgressCells value={detectorFraction} active label={t('app.detector')} className="w-full" />
        </div>
      ) : (
        <div className="flex h-12 items-center gap-2 text-body text-muted-foreground" role="status">
          <PixelSpinner />
          {t('detect.computing')}
          <PixelShader effect="scan" cell={3} className="h-6 min-w-0 flex-1 text-muted-foreground/60" />
        </div>
      ))}
      {phase === 'result' && result && <ResultPanel result={result} palette={palette} warnings={warnings} mode={mode} onReplacePrompts={() => replacePrompts(anomalous)} />}

      <div className="fp-detect-footer">
        <a href={REPOSITORY_URL} target="_blank" rel="noopener noreferrer" className="fp-star-link" onClick={markStarVisited}>
          <Star className="size-4" aria-hidden="true" />
          {t('detect.starRequest')}
        </a>
        <div className="fp-actionbar">
          {phase === 'result' && result && (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="icon-lg" aria-label={t('detect.more')} title={t('detect.more')} />}><MoreVertical /></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuGroup>
                  {tokenizer.busy && <DropdownMenuItem className="lg:hidden" onClick={tokenizer.stop}>{t('tokenizer.stop')}</DropdownMenuItem>}
                  <DropdownMenuItem onClick={() => client.exportAnalysis(result, warnings, probeShown ? client.resultTokenizer(tokenizer.session) : undefined)}>
                    <Download />{t('detect.exportJson')}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {phase === 'result' ? (
            <>
              {stopProbe && <div className="hidden lg:block">{stopProbe}</div>}
              {result && result.results.length > 0 && <>
                <Button variant="outline" disabled={exporting} onClick={() => exportImage('save')} aria-label={t('detect.saveImage')} title={t('detect.saveImage')}>
                  <Download className="sm:hidden" aria-hidden="true" />
                  <span className="hidden sm:inline">{t('detect.saveImage')}</span>
                </Button>
                <Button variant="outline" disabled={exporting} onClick={() => exportImage('copy')} aria-label={t('detect.copyImage')} title={t('detect.copyImage')}>
                  <Copy className="sm:hidden" aria-hidden="true" />
                  <span className="hidden sm:inline">{t('detect.copyImage')}</span>
                </Button>
              </>}
              <Button className="h-9" onClick={restartAfterResult}>{t('detect.restart')}</Button>
            </>
          ) : phase === 'sampling' ? (
            <>
              <Button variant="outline" className="h-9" onClick={() => stop()}>{t('detect.stop')}</Button>
              <Button className="h-9" disabled><Loader2 data-icon="inline-start" className="animate-spin" />{t('detect.sampling')}</Button>
            </>
          ) : phase === 'computing' ? (
            <>
              {stopProbe}
              <Button className="h-9" disabled>
                <PixelSpinner data-icon="inline-start" />
                {detectorDownload.status === 'loading'
                  ? <>{t('detect.waitingDetectorShort')}{detectorFraction !== null && <span className="tabular-nums">{percent(detectorFraction)}</span>}</>
                  : t('detect.computing')}
              </Button>
            </>
          ) : (
            <>
              {samples.some(s => s.text.trim() || s.draftText?.trim())
                ? <Button variant="ghost" className="h-9" onClick={restart}>{t('detect.restart')}</Button>
                : <Button variant="ghost" className="h-9" disabled={locked} onClick={rotatePrompts}>
                    <MotionRefresh data-icon="inline-start" aria-hidden="true" initial={false} animate={{ rotate: rotations * 180 }} transition={smooth} />
                    {t('detect.rotatePrompts')}
                  </Button>}
              {stopProbe}
              {mode === 'api' && emptyIndexes.length > 0 ? (
                <>
                  {filled > 0 && <Button variant="outline" className="h-9" onClick={() => verify()}>{t('detect.verifyPartial', { n: filled })}</Button>}
                  <Button className="h-9" disabled={locked} onClick={() => sampleIndexes(emptyIndexes)}>{connection.checking ? <><Loader2 data-icon="inline-start" className="animate-spin" />{t('proxy.checking')}</> : t('detect.startSampling')}</Button>
                </>
              ) : (
                <Button className="h-9" disabled={filled === 0} onClick={() => verify()}>{filled === 0 ? t('detect.verifyLocked') : filled < 3 ? t('detect.verifyPartial', { n: filled }) : t('detect.verify')}</Button>
              )}
            </>
          )}
        </div>
      </div>

      <Dialog open={active && errorDetail !== null} onOpenChange={open => !open && setErrorDetail(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('detect.errorDetails')}</DialogTitle>
            <DialogDescription className="sr-only">{t('detect.errorDetails')}</DialogDescription>
          </DialogHeader>
          <pre tabIndex={0} className="fp-mono rr-mask max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 text-meta [overflow-wrap:anywhere]">{errorDetail ?? ''}</pre>
        </DialogContent>
      </Dialog>
    </div>
  )
}
