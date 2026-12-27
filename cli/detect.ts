import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { ImagePrompt } from '@lmfpd/shared/completion-request'
import type { Bank } from '@lmfpd/shared/types'
import { supportsSharedDetector } from '@lmfpd/shared/shared-detector'
import { assertTokenizerBank, type TokenizerBank } from '@lmfpd/shared/tokenizer-bank'
import { acceptedSample, errorMessage, requestEndpoint, requestSample, type Sample } from '@lmfpd/shared/detect-request'
import { runDetection } from '@lmfpd/shared/detect-run'
import { parseOptions, type DetectOptions } from './detect-options'
import { requestCodexCliSample } from './codex-cli'
import { analyzeInput, loadChallenges, readDetector, readJson, serializeMultiResult, serializeResult, type ModelDetectionEntry } from './detect-run'
import { startUpdateCheck } from './detect-update'
import type { UpdateCheck } from './detect-update'
import { createDisplay } from './detect-ui'
import type { DetectionDisplay } from './detect-ui'
import { printHelp } from './detect-help'

/** Keep retries inside the same round worker, with a fresh timeout for each attempt. */
function createSampleRequest({ codexCli, codexCliPath, codexStrictConfig, retries }: DetectOptions): typeof requestSample {
  const request = codexCli ? requestCodexCliSample.bind(null, codexCliPath, codexStrictConfig) : requestSample
  if (!retries) return request
  return async (options, challenge, signal, update) => {
    // The renderer randomizes both the image and the instruction. Reuse them for this challenge only.
    const { renderPrompt } = options
    if (renderPrompt) {
      let image: ImagePrompt | undefined
      options = { ...options, renderPrompt: async prompt => image ??= await renderPrompt(prompt) }
    }
    let previousAttempts: Sample[] = []
    const withHistory = (sample: Sample) => previousAttempts.length ? { ...sample, previousAttempts } : sample
    while (true) {
      const sample = await request(options, challenge, signal, current => update(withHistory(current)))
      if (acceptedSample(sample) || sample.state === 'cancelled' || signal.aborted || previousAttempts.length >= retries) {
        return withHistory(sample)
      }
      try { await delay(1000, undefined, { signal }) } catch (error) {
        if (!signal.aborted) throw error
      }
      if (signal.aborted) return withHistory(sample)
      previousAttempts = [...previousAttempts, sample]
    }
  }
}

export async function runDetectionCommand(args: string[]) {
  let key = ''
  let display: DetectionDisplay | undefined
  let stopUpdateCheck: UpdateCheck | undefined
  const abort = new AbortController()
  const cancel = () => abort.abort()
  const terminate = () => { process.exitCode = 143; abort.abort() }

  try {
    // Redact explicit credentials even when argument parsing fails.
    for (let index = 0; index < args.length; index++) {
      const argument = args[index]
      if (['--apikey', '--api-key', '-k'].includes(argument)) key = args[++index] ?? ''
      else if (/^--(apikey|api-key)=/.test(argument)) key = argument.slice(argument.indexOf('=') + 1)
      else if (argument.startsWith('-k') && argument.length > 2) key = argument.slice(2)
    }
    key ||= process.env.API_KEY ?? ''
    const options = parseOptions(args)
    if (!options) {
      await printHelp()
    } else {
      key = options.config.apiKey
      if (options.codexCli && process.platform === 'win32' && !options.codexCliPath.toLowerCase().endsWith('.exe')) {
        throw new Error('Windows requires --codex-cli-path pointing to the native codex.exe; npm .cmd shims are not supported.')
      }
      if (!options.input && !options.codexCli) {
        for (const model of options.models) requestEndpoint({ ...options.config, model })
      }
      if (options.updateCheck && !options.input && !options.json && process.stdout.isTTY && !process.env.CI && process.env.TERM !== 'dumb') {
        stopUpdateCheck = startUpdateCheck()
      }
      const [bankData, detector, challenges, tokenizerData, renderPrompt] = await Promise.all([
        readJson(options.bank ?? fileURLToPath(new URL('../data/unified_bank.json', import.meta.url))),
        readDetector(options.bank),
        loadChallenges(options.challenges, options.count),
        // --input reads a saved probe without requests, so it always needs the bank to recompute it.
        options.tokenizer || options.input ? readJson(options.tokenizerBank ?? fileURLToPath(new URL('../data/tokenizer_bank.json', import.meta.url))) : undefined,
        options.image ? import('@lmfpd/shared/prompt-image').then(async ({ PROMPT_FONT_URL, promptRenderer }) =>
          promptRenderer(new Uint8Array(await readFile(fileURLToPath(PROMPT_FONT_URL))).buffer)) : undefined,
      ])
      options.renderPrompt = renderPrompt
      const bank = bankData as Bank
      if (!Array.isArray(bank?.models) || !bank.models.length) throw new Error('The reference bank must contain a nonempty models array.')
      if (detector.schema !== 'shared-detector-v2') throw new Error('The detector artifact has an unsupported schema.')
      // Checked before any request, so a mismatched bank never spends API calls.
      if (!supportsSharedDetector(bank, detector)) throw new Error('The reference bank does not match its detector. Run fpd retrain --data-dir DIR for this bank.')
      let tokenizerBank: TokenizerBank | undefined
      if (tokenizerData !== undefined) {
        assertTokenizerBank(tokenizerData)
        tokenizerBank = tokenizerData
      }
      process.on('SIGINT', cancel)
      process.on('SIGTERM', terminate)
      if (!options.json) display = createDisplay(options, bank.models.length, cancel, tokenizerBank)
      const request = createSampleRequest(options)
      if (!options.input && options.models.length > 1) {
        const batchStartedAt = Date.now()
        const entries: ModelDetectionEntry[] = []
        for (let index = 0; index < options.models.length; index++) {
          if (abort.signal.aborted) break
          const model = options.models[index]
          const modelOptions = { ...options, config: { ...options.config, model } }
          display?.setBatch({ index: index + 1, total: options.models.length, model, startedAt: batchStartedAt, entries })
          const state = await runDetection(modelOptions, bank, detector, next => display?.update(next), abort.signal, challenges, tokenizerBank, request)
          entries.push({ model, state })
          display?.setBatch({ index: index + 1, total: options.models.length, model, startedAt: batchStartedAt, entries })
          if (display) display.update(state)
          else if (state.tokenizerWarning) process.stderr.write(`Warning: ${state.tokenizerWarning}\n`)
        }
        const cancelled = entries.some(({ state }) => state.cancelled) || abort.signal.aborted
        const serialized = serializeMultiResult(entries, options, bank, tokenizerBank, batchStartedAt)
        if (options.output) await writeFile(options.output, serialized, { mode: 0o600 })
        if (options.json) process.stdout.write(serialized)
        const updateNotice = stopUpdateCheck?.()
        await display?.finish(options.output, undefined, cancelled ? undefined : updateNotice)
        display = undefined
        if (cancelled) process.exitCode = process.exitCode || 130
        else if (entries.some(({ state }) => state.rounds.some(round => round.error))) process.exitCode = 1
      } else {
        const state = options.input ? await analyzeInput(options, bank, detector, tokenizerBank)
          : await runDetection(options, bank, detector, state => display?.update(state), abort.signal, challenges, tokenizerBank, request)
        if (display) display.update(state)
        else if (state.tokenizerWarning) process.stderr.write(`Warning: ${state.tokenizerWarning}\n`)
        const serialized = serializeResult(state, options, bank, tokenizerBank)
        if (options.output) await writeFile(options.output, serialized, { mode: 0o600 })
        if (options.json) process.stdout.write(serialized)
        const updateNotice = stopUpdateCheck?.()
        await display?.finish(options.output, undefined, state.cancelled ? undefined : updateNotice)
        display = undefined
        // Stopping only the trailing tokenizer probe keeps every round but still exits as a cancellation.
        if (state.cancelled || abort.signal.aborted) process.exitCode = process.exitCode || 130
        else if (state.rounds.some(round => round.error)) process.exitCode = 1
      }
    }
  } catch (error) {
    stopUpdateCheck?.()
    const message = errorMessage(error, key)
    if (display) await display.finish(undefined, message)
    else process.stderr.write(`Error: ${message}\nUse --help for usage.\n`)
    process.exitCode = 1
  } finally {
    stopUpdateCheck?.()
    process.removeListener('SIGINT', cancel)
    process.removeListener('SIGTERM', terminate)
  }
}
