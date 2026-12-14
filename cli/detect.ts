import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Bank } from '@lmfpd/shared/types'
import { supportsSharedDetector } from '@lmfpd/shared/shared-detector'
import { assertTokenizerBank, type TokenizerBank } from '@lmfpd/shared/tokenizer-bank'
import { errorMessage, requestEndpoint } from '@lmfpd/shared/detect-request'
import { runDetection } from '@lmfpd/shared/detect-run'
import { parseOptions, type DetectionTarget } from './detect-options'
import { codexExecutable, requestCodexCliSample, selectCodexProfiles } from './codex-cli'
import { analyzeInput, loadChallenges, readDetector, readJson, serializeMultiResult, serializeResult, type ModelDetectionEntry } from './detect-run'
import { startUpdateCheck } from './detect-update'
import type { UpdateCheck } from './detect-update'
import { createDisplay } from './detect-ui'
import type { DetectionDisplay } from './detect-ui'
import { printHelp } from './detect-help'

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
      const profiles = options.codexProfiles && await selectCodexProfiles(options.codexProfiles)
      if (options.codexProfiles === 'list') {
        if (options.json) console.log(JSON.stringify({ profiles }))
        else if (profiles?.length) console.log(profiles.join('\n'))
        else process.stderr.write('No Codex profiles found. Check CODEX_HOME or ~/.codex.\n')
        return
      }
      if (options.codexCli) options.codexCliPath = await codexExecutable(options.codexCliPath)
      const models = options.models.length ? options.models : ['']
      const targets: DetectionTarget[] = profiles
        ? profiles.flatMap(profile => models.map(model => ({ profile, model })))
        : models.map(model => ({ model }))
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
      if (!options.json) display = createDisplay(options, targets[0], bank.models.length, cancel, tokenizerBank)
      const batch = targets.length > 1
      const startedAt = Date.now()
      const entries: ModelDetectionEntry[] = []
      for (const [index, target] of targets.entries()) {
        if (batch && abort.signal.aborted) break
        const progress = { index: index + 1, total: targets.length, ...target, startedAt, entries }
        if (batch) display?.setBatch(progress)
        const modelOptions = { ...options, config: { ...options.config, model: target.model } }
        const codexRequest = options.codexCli ? requestCodexCliSample.bind(null, options.codexCliPath, target.profile) : undefined
        const state = options.input ? await analyzeInput(options, bank, detector, tokenizerBank)
          : await runDetection(modelOptions, bank, detector, next => display?.update(next), abort.signal, challenges, tokenizerBank, codexRequest)
        entries.push({ ...target, state })
        if (batch) display?.setBatch(progress)
        if (display) display.update(state)
        else if (state.tokenizerWarning) process.stderr.write(`Warning: ${state.tokenizerWarning}\n`)
      }
      const serialized = batch ? serializeMultiResult(entries, targets.length, options, bank, tokenizerBank, startedAt)
        : serializeResult(entries[0], options, bank, tokenizerBank)
      if (options.output) await writeFile(options.output, serialized, { mode: 0o600 })
      if (options.json) process.stdout.write(serialized)
      const updateNotice = stopUpdateCheck?.()
      const cancelled = entries.some(({ state }) => state.cancelled) || (batch && abort.signal.aborted)
      await display?.finish(options.output, undefined, cancelled ? undefined : updateNotice)
      display = undefined
      // Stopping only the trailing tokenizer probe keeps every round but still exits as a cancellation.
      if (cancelled || abort.signal.aborted) process.exitCode = process.exitCode || 130
      else if (entries.some(({ state }) => state.rounds.some(round => round.error))) process.exitCode = 1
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
