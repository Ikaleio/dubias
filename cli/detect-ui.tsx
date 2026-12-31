import { useEffect, useState } from 'react'
import { Box, Text, render, useInput, useWindowSize } from 'ink'
import terminalLink from 'terminal-link'
import { anomalousSamples } from '@lmfpd/shared/sample-distribution'
import type { TokenizerBank } from '@lmfpd/shared/tokenizer-bank'
import type { Analysis } from '@lmfpd/shared/types'
import { acceptedSample, cleanText, type Sample } from '@lmfpd/shared/detect-request'
import type { DetectionState } from '@lmfpd/shared/detect-run'
import type { DetectOptions } from './detect-options'
import type { ModelDetectionEntry } from './detect-run'
import type { UpdateNotice } from './detect-update'
import { StarNote } from './detect-help'
import { TokenizerResult, verdictLine } from './tokenizer-ui'

const seconds = (milliseconds: number) => `${(Math.max(0, milliseconds) / 1000).toFixed(1)}s`
/** Narrow terminals keep only the decode rate. */
function speed({ throughput }: Sample, wide: boolean) {
  if (!throughput) return ''
  const rate = throughput.tokensPerSecond === undefined ? '' : `${throughput.estimated ? '≈' : ''}${Math.round(throughput.tokensPerSecond)} tok/s`
  const ttft = `TTFT ${seconds(throughput.ttftMs)}`
  return wide || !rate ? [ttft, rate].filter(Boolean).join(' · ') : rate
}
const percentage = (value: number | null | undefined) => value == null ? '—' : `${(value * 100).toFixed(1)}%`
const labels: Record<Sample['state'], string> = {
  queued: 'Queued', waiting: 'Waiting', streaming: 'Streaming', complete: 'Complete',
  truncated: 'Capped', failed: 'Failed', cancelled: 'Cancelled',
}
const colors: Record<Sample['state'], string> = {
  queued: 'gray', waiting: 'yellow', streaming: 'cyan', complete: 'green', truncated: 'green', failed: 'red', cancelled: 'yellow',
}

function replayWarnings(analysis?: Analysis) {
  if (!analysis?.replay) return []
  const { references, pairs } = analysis.replay
  const detail = (n: number, edits: number) => edits
    ? `edit distance ${edits} (limit ${Math.floor(n / 50)})`
    : `first ${n} numbers identical`
  return [
    references.length ? 'Possible replay of reference samples. This result may be unreliable.'
      : 'Possible replay across samples. This result may be unreliable.',
    ...references.map(m => `  Sample ${m.sample} · ${m.model} · ${detail(Math.min(m.reply_length, m.reference_length), m.edits)}`),
    ...pairs.map(p => `  Samples ${p.a} and ${p.b} · ${detail(p.length, p.edits)}`),
  ]
}

function Ranking({ analysis, compact, safe }: { analysis: Analysis; compact: boolean; safe: (text: string) => string }) {
  const calibrated = analysis.probability_status === 'reference_calibrated'
  return <Box flexDirection="column" marginTop={1}>
    <Text bold color="cyan">LEADING CANDIDATES</Text>
    <Box>
      <Box width={4}><Text dimColor>#</Text></Box>
      <Box flexGrow={1}><Text dimColor>Model</Text></Box>
      <Box width={9} justifyContent="flex-end"><Text dimColor>Score</Text></Box>
      <Box width={12} justifyContent="flex-end"><Text dimColor>Confidence</Text></Box>
    </Box>
    {analysis.results.slice(0, compact ? 3 : 5).map((row, index) => <Box key={row.model}>
      <Box width={4}><Text color={index === 0 ? 'cyan' : undefined}>{index + 1}</Text></Box>
      <Box flexGrow={1} flexBasis={0}><Text wrap="truncate-end" bold={index === 0}>{safe(row.display_name)}</Text></Box>
      <Box width={9} justifyContent="flex-end"><Text>{row.score.toFixed(3)}</Text></Box>
      <Box width={12} justifyContent="flex-end"><Text color={index === 0 ? 'cyan' : undefined}>{percentage(row.probability)}</Text></Box>
    </Box>)}
    <Text dimColor>{analysis.decision === 'partial' ? 'Partial ranking · confidence unavailable'
      : analysis.evidence.method === 'exact-replay' ? 'Exact sequence match · confidence unavailable for this round'
      : calibrated ? 'Confidence is relative to the reference bank; it does not prove identity.'
      : 'Confidence unavailable for this detector.'}</Text>
    {!compact && !analysis.replay && <Text dimColor>{safe(analysis.evidence.label)}</Text>}
  </Box>
}

export interface BatchDisplayState {
  index: number
  total: number
  model: string
  startedAt: number
  finishedAt?: number
  entries: ModelDetectionEntry[]
}

function modelHeadline(state: DetectionState) {
  const scored = state.rounds.filter(round => round.analysis?.results.length)
  if (!scored.length) return { label: state.cancelled ? 'Cancelled' : 'Not scored', probability: null as number | null, scored: 0, total: state.total }
  if (scored.length === 1) {
    const analysis = scored[0].analysis!
    return { label: analysis.prediction_name, probability: analysis.probability, scored: 1, total: state.total }
  }
  const counts = new Map<string, number>()
  for (const round of scored) {
    const name = round.analysis!.prediction_name
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const top = [...counts].sort((a, b) => b[1] - a[1])[0]
  return { label: top[0], probability: null as number | null, scored: scored.length, total: state.total }
}

function Dashboard({ state, options, bankSize, tokenizerBank, cancel, saved, fatal, updateNotice, batch }: {
  state: DetectionState; options: DetectOptions; bankSize: number; tokenizerBank?: TokenizerBank; cancel: () => void; saved?: string; fatal?: string; updateNotice?: UpdateNotice; batch?: BatchDisplayState
}) {
  const [now, setNow] = useState(Date.now())
  const { columns, rows } = useWindowSize()
  const compact = rows < 32
  const done = batch ? !!batch.finishedAt : !!state.finishedAt
  useEffect(() => {
    if (done) return
    const timer = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(timer)
  }, [done])
  useInput((input, key) => { if (input === 'q' || (key.ctrl && input === 'c')) cancel() }, {
    isActive: !!process.stdin.isTTY && !done,
  })
  const safe = (value: string) => cleanText(options.config.apiKey ? value.replaceAll(options.config.apiKey, '[REDACTED]') : value)
  const activeModel = batch?.model ?? options.config.model
  const latest = state.rounds.at(-1)
  const completed = state.rounds.filter(round => round.finishedAt).length
  const scored = state.rounds.filter(round => round.analysis?.results.length).length
  const elapsed = seconds((state.finishedAt ?? now) - state.startedAt)
  const batchElapsed = batch ? seconds((batch.finishedAt ?? now) - batch.startedAt) : elapsed
  const batchScored = batch ? batch.entries.filter(({ state: entry }) => entry.rounds.some(round => round.analysis?.results.length)).length : 0
  // The rounds can be final while the run still waits for the tokenizer probe.
  const final = state.roundsFinishedAt ?? state.finishedAt
  const phase = state.cancelled ? 'Cancelled' : done ? 'Finished' : final ? 'Ranking final · tokenizer probe running' : 'Detecting'
  const spinner = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[Math.floor(now / 100) % 10]
  const history = state.rounds.filter(round => round.finishedAt)
  const visibleHistory = history.slice(compact ? -3 : -5)
  const anomalous = latest?.analysis?.results.length || latest?.analysis?.decision === 'not_model'
    ? anomalousSamples(latest.outputs.map(output => output.text)) : []
  const winnerCounts = new Map<string, number>()
  for (const round of history) {
    if (round.analysis?.results.length) {
      const name = round.analysis.prediction_name
      winnerCounts.set(name, (winnerCounts.get(name) ?? 0) + 1)
    }
  }
  const consensus = [...winnerCounts].sort((a, b) => b[1] - a[1])[0]
  const tied = consensus ? [...winnerCounts].filter(([, count]) => count === consensus[1]).length > 1 : false
  return <Box flexDirection="column" width={Math.max(30, Math.min(columns || 80, 100))} paddingX={1}>
    <Box borderStyle="round" borderColor="cyan" paddingX={1} flexDirection="column">
      <Text><Text bold color="cyan">Dubias</Text><Text dimColor> / MODEL FINGERPRINT DETECTOR (</Text><Text color="cyan">{terminalLink('lm.ikale.io', 'https://lm.ikale.io', { fallback: false })}</Text><Text dimColor>)</Text></Text>
      <Text wrap="truncate-end" bold>{options.input ? `Offline · ${safe(options.input)}` : safe(activeModel)}{batch && <Text dimColor> · model {batch.index}/{batch.total}</Text>}</Text>
      {!compact && !options.input && <Text dimColor wrap="truncate-middle">{safe(options.codexCli ? options.codexCliPath : options.config.baseUrl)}</Text>}
      <Text dimColor>{options.input ? 'Saved outputs' : `${options.codexCli ? 'codex-cli · codex exec' : `${options.api}${options.config.serviceTier === 'default' ? '' : ` · ${options.config.serviceTier}`} · ${options.config.stream ? 'SSE' : 'JSON'}`} · count ${options.count} · parallel ${options.parallel}`} · {options.strict ? 'strict' : 'relaxed'}{options.image ? ' · image' : ''} · {bankSize} models{options.tokenizer ? ' · tokenizer probe' : ''}</Text>
    </Box>
    <Box justifyContent="space-between">
      <Text bold>{done ? '●' : spinner} {phase} · round {latest?.index ?? 1}/{state.total}</Text>
      <Text dimColor>{elapsed}</Text>
    </Box>
    {!options.input && <Text dimColor>{options.codexCli
      ? `Process ${options.timeoutMs / 1000}s · deadline covers the full codex exec process`
      : `First byte ${options.timeoutMs / 1000}s${options.config.stream ? ' · no deadline after SSE starts' : ' · deadline covers the full JSON response'}`}</Text>}
    {latest && <Box flexDirection="column" marginTop={1}>
      {latest.samples.map((sample, index) => {
        const retry = sample.previousAttempts?.length ?? 0
        const retrying = !latest.finishedAt && sample.state === 'failed' && retry < options.retries
        const active = retrying || sample.state === 'waiting' || sample.state === 'streaming'
        const time = sample.startedAt ? seconds((sample.finishedAt ?? now) - sample.startedAt) : '—'
        const filled = Math.min(12, Math.round(12 * sample.count / sample.expectedCount))
        const warning = anomalous.includes(index)
        const color = warning || retrying ? 'yellow' : colors[sample.state]
        return <Box key={index} flexDirection="column">
          <Box>
            <Box width={5}><Text dimColor>#{index + 1}</Text></Box>
            <Box width={12}><Text color={color}>{active ? spinner : warning ? '!' : acceptedSample(sample) ? '✓' : sample.state === 'failed' ? '×' : '·'} {retrying ? 'Retrying' : labels[sample.state]}</Text></Box>
            {columns >= 75 && <Box width={15}><Text color={color}>{'━'.repeat(filled)}<Text dimColor>{'─'.repeat(12 - filled)}</Text></Text></Box>}
            <Box flexGrow={1}><Text>{sample.count}/{sample.expectedCount}</Text></Box>
            {retry > 0 && !retrying && <Text dimColor>retry {retry} · </Text>}
            {!active && sample.throughput && <Text dimColor>{speed(sample, columns >= 75)} · </Text>}
            <Text dimColor>{time}</Text>
          </Box>
          {sample.error && <Text color={retrying ? 'yellow' : 'red'} wrap="truncate-end">   {retrying && `Retry ${retry + 1}/${options.retries} in 1s · `}{safe(sample.error)}</Text>}
          {warning && <Text color="yellow" wrap="truncate-end">   Abnormal distribution · every number is 200 or higher</Text>}
        </Box>
      })}
    </Box>}
    {latest?.error && <Text color="yellow">{safe(latest.error)}</Text>}
    {replayWarnings(latest?.analysis).map(line => <Text key={line} color="yellow">{safe(line)}</Text>)}
    {anomalous.length > 0 && <Text color="yellow">Sample {anomalous.map(index => index + 1).join(', ')}: abnormal distribution. This result is unreliable. The prompt causes it, so {options.challenges ? 'replace these prompts in the --challenges file' : 'rerun to draw new prompts'}.</Text>}
    {latest?.analysis && latest.analysis.results.length > 0 && <Ranking analysis={latest.analysis} compact={compact} safe={safe} />}
    {tokenizerBank && <TokenizerResult run={state.tokenizer} bank={tokenizerBank} model={state.tokenizerModel ?? activeModel}
      settled={state.tokenizerSettled !== false} warning={state.tokenizerWarning} spinner={spinner} safe={safe} referenceOnly />}
    {state.total > 1 && history.length > 0 && <Box flexDirection="column" marginTop={1}>
      <Text bold color="cyan">ROUNDS <Text dimColor> · {completed}/{state.total} settled · {scored} scored</Text></Text>
      {visibleHistory.map(round => <Box key={round.index}>
        <Box width={5}><Text dimColor>#{round.index}</Text></Box>
        {round.analysis?.replay && <Text color="yellow">Possible replay · </Text>}
        <Box flexGrow={1} flexBasis={0}><Text wrap="truncate-end" color={round.error ? 'yellow' : undefined}>{safe(round.analysis?.prediction_name || 'Not scored')}</Text></Box>
        <Box width={7} justifyContent="flex-end"><Text dimColor>{round.samples.filter(acceptedSample).length}/{round.samples.length}</Text></Box>
        <Box width={10} justifyContent="flex-end"><Text>{percentage(round.analysis?.probability)}</Text></Box>
      </Box>)}
      {history.length > visibleHistory.length && <Text dimColor>Showing the last {visibleHistory.length} rounds. Use --output to save every round.</Text>}
      {final && consensus && <Text>{tied ? 'Tied lead' : 'Most frequent'}: <Text bold>{safe(consensus[0])}</Text>{tied ? ' and others' : ''} · {consensus[1]}/{scored} scored rounds</Text>}
    </Box>}
    {batch && batch.entries.length > 0 && <Box flexDirection="column" marginTop={1}>
      <Text bold color="cyan">MODELS <Text dimColor> · {batch.entries.length}/{batch.total} completed · {batchScored} scored</Text></Text>
      {batch.entries.map((entry, index) => {
        const summary = modelHeadline(entry.state)
        return <Box key={`${index}:${entry.model}`}>
          <Box width={4}><Text dimColor>#{index + 1}</Text></Box>
          <Box flexGrow={1} flexBasis={0} marginRight={1}><Text wrap="truncate-end" bold>{safe(entry.model)}</Text></Box>
          <Box flexGrow={1} flexBasis={0}><Text wrap="truncate-end" color={summary.scored ? undefined : 'yellow'}>{safe(summary.label)}</Text></Box>
          <Box width={10} justifyContent="flex-end"><Text>{summary.total > 1 ? `${summary.scored}/${summary.total}` : percentage(summary.probability)}</Text></Box>
        </Box>
      })}
    </Box>}
    <Box marginTop={1} flexDirection="column">
      {fatal && <Text color="red">{safe(fatal)}</Text>}
      {saved && <Text color="green">Saved {safe(saved)}</Text>}
      <Text dimColor>{done ? (batch ? `${batchScored}/${batch.total} models scored · ${batchElapsed}` : `${scored}/${state.total} rounds scored · ${elapsed}`)
        : final && !state.cancelled ? 'q / Ctrl+C stops the tokenizer probe and exits · the ranking stays'
        : 'q / Ctrl+C to cancel · each round waits for all requested samples'}</Text>
      {done && (batch ? batchScored > 0 : scored > 0) && !fatal && <StarNote />}
    </Box>
    {updateNotice && <Box marginTop={1} flexDirection="column">
      <Text color="yellow">Update available: {updateNotice.current} → {updateNotice.latest}</Text>
      <Text>{updateNotice.temporary ? 'Run the latest version' : 'Update'}: <Text color="cyan">{updateNotice.command}</Text></Text>
    </Box>}
  </Box>
}

export interface DetectionDisplay {
  update(state: DetectionState): void
  setBatch(batch: BatchDisplayState): void
  finish(saved?: string, fatal?: string, updateNotice?: UpdateNotice): Promise<void>
}

export function createDisplay(options: DetectOptions, bankSize: number, cancel: () => void, tokenizerBank?: TokenizerBank): DetectionDisplay {
  let state: DetectionState = { rounds: [], total: options.repeat, startedAt: Date.now(), cancelled: false }
  let batch: BatchDisplayState | undefined
  let batchIndex = 0
  const terminal = !!process.stdout.isTTY && !process.env.CI && process.env.TERM !== 'dumb'
  const view = render(<Dashboard state={state} options={options} bankSize={bankSize} tokenizerBank={tokenizerBank} cancel={cancel} />, {
    exitOnCtrlC: false, patchConsole: false, maxFps: 10, interactive: terminal,
  })
  const settled = new Set<string>()
  const clean = (text: string) => cleanText(options.config.apiKey ? text.replaceAll(options.config.apiKey, '[REDACTED]') : text)
  const prefix = () => batch ? `[${clean(batch.model)}] ` : ''
  const rerender = (saved?: string, fatal?: string, updateNotice?: UpdateNotice) =>
    view.rerender(<Dashboard state={state} options={options} bankSize={bankSize} tokenizerBank={tokenizerBank} cancel={cancel} saved={saved} fatal={fatal} updateNotice={updateNotice} batch={batch} />)
  return {
    setBatch(next: BatchDisplayState) {
      if (next.index !== batchIndex) {
        batchIndex = next.index
        settled.clear()
      }
      batch = { ...next, entries: [...next.entries] }
      rerender()
    },
    update(next: DetectionState) {
      state = next
      if (!terminal && !options.input) {
        const round = state.rounds.at(-1)
        round?.samples.forEach((sample, index) => {
          const retry = sample.previousAttempts?.length ?? 0
          const id = `${round.index}:${index}:${retry}`
          if (!sample.finishedAt || settled.has(id)) return
          settled.add(id)
          const attempt = retry ? ` (retry ${retry}/${options.retries})` : ''
          process.stderr.write(`${prefix()}[${round.index}/${state.total}] Sample ${index + 1}${attempt}: ${labels[sample.state]} (${sample.count}/${sample.expectedCount})${sample.throughput ? ` · ${speed(sample, true)}` : ''}${sample.error ? ` · ${sample.error}` : ''}\n`)
        })
        if (round?.finishedAt && !settled.has(`${round.index}`)) {
          settled.add(`${round.index}`)
          const analysis = round.analysis?.results.length ? round.analysis : undefined
          for (const line of replayWarnings(round.analysis)) {
            process.stderr.write(`${prefix()}[${round.index}/${state.total}] ${clean(line)}\n`)
          }
          process.stderr.write(`${prefix()}[${round.index}/${state.total}] ${analysis ? `Leading: ${clean(analysis.prediction_name)} · ${percentage(analysis.probability)}` : `Not scored: ${clean(round.error ?? '')}`}\n`)
        }
        if (state.roundsFinishedAt && state.tokenizerSettled === false && !state.cancelled && !settled.has('final')) {
          settled.add('final')
          process.stderr.write(`${prefix()}All rounds finished. The tokenizer probe is still running. Ctrl+C stops the probe and keeps the round results.\n`)
        }
        const run = state.tokenizer
        if (run && tokenizerBank && state.tokenizerSettled && !settled.has('tokenizer')) {
          settled.add('tokenizer')
          const answered = run.steps.filter(step => step.state === 'done').length
          const outcome = run.verdict ? verdictLine(tokenizerBank, run.verdict) : `no result${run.error ? ` (${clean(run.error.message)})` : ''}`
          process.stderr.write(`${prefix()}Tokenizer probe, reference only, ${answered} request${answered === 1 ? '' : 's'} answered: ${outcome}\n`)
        }
      }
      rerender()
    },
    async finish(saved?: string, fatal?: string, updateNotice?: UpdateNotice) {
      state = { ...state, finishedAt: state.finishedAt ?? Date.now() }
      if (batch) batch = { ...batch, finishedAt: batch.finishedAt ?? Date.now() }
      rerender(saved, fatal, updateNotice)
      await view.waitUntilRenderFlush()
      view.unmount()
    },
  }
}
