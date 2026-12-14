import { parseArgs } from 'node:util'
import { SERVICE_TIERS, type ServiceTier } from '@lmfpd/shared/completion-request'
import type { DetectionOptions } from '@lmfpd/shared/detect-request'
import { TOKENIZER_MODEL } from '@lmfpd/shared/tokenizer-posterior'
import { PROBE_TIMEOUT_MS } from '@lmfpd/shared/tokenizer-probe'
import type { ApiConfig } from '@lmfpd/shared/types'

const TIER_ALIASES: Record<string, ServiceTier> = { f: 'fast', uf: 'ultrafast', slow: 'flex', priority: 'fast', standard: 'default' }
const FORMATS = { responses: 'responses', chatcompletion: 'openai', message: 'anthropic', gemini: 'gemini' } as const
export type CliApi = keyof typeof FORMATS
export const cliApiFormat = (api: CliApi): ApiConfig['format'] => FORMATS[api]

export function parseApi(value: string): CliApi {
  const input = value.toLowerCase()
  const api = input === 'cc' ? 'chatcompletion' : (Object.keys(FORMATS) as CliApi[]).find(name => input && name.startsWith(input))
  if (!api) throw new Error('--api must be a prefix of responses, chatcompletion, message, or gemini (or cc).')
  return api
}

export interface DetectionTarget {
  model: string
  profile?: string
}

export interface DetectOptions extends DetectionOptions {
  api: CliApi
  models: string[]
  input?: string
  output?: string
  bank?: string
  challenges?: string
  json: boolean
  updateCheck: boolean
  tokenizerBank?: string
  /** Send each prompt as an image; `detect.ts` then loads `renderPrompt`. */
  image: boolean
  codexCli: boolean
  codexCliPath: string
  codexProfiles?: string[] | 'all' | 'list'
}

function parseModels(values: string[] | undefined, envModel: string | undefined): string[] {
  const raw = values?.length ? values : envModel ? [envModel] : []
  return raw.flatMap(item => item.split(',')).map(item => item.trim()).filter(Boolean)
}

export function positiveInteger(value: string, name: string, maximum = Number.MAX_SAFE_INTEGER) {
  const number = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1 || number > maximum) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}.`)
  }
  return number
}

export function parseOptions(args: string[], env = process.env, command: 'detect' | 'tokenizer' = 'detect'): DetectOptions | undefined {
  const standalone = command === 'tokenizer'
  const { values } = parseArgs({ args: args.map(arg => arg === '-ns' ? '--no-stream' : arg), options: {
    model: { type: 'string', short: 'm', multiple: true }, apikey: { type: 'string', short: 'k' }, baseurl: { type: 'string', short: 'b' },
    api: { type: 'string', short: 'a' }, count: { type: 'string' }, parallel: { type: 'string', short: 'p' },
    repeat: { type: 'string', short: 'n' }, strict: { type: 'boolean', short: 's' },
    'no-stream': { type: 'boolean' }, timeout: { type: 'string' }, effort: { type: 'string', short: 'e' },
    'service-tier': { type: 'string', short: 't' },
    input: { type: 'string' }, output: { type: 'string' }, bank: { type: 'string' },
    challenges: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    'base-url': { type: 'string' }, 'api-key': { type: 'string' },
    'no-update-check': { type: 'boolean' }, tokenizer: { type: 'boolean' },
    'max-probes': { type: 'string' }, 'tokenizer-bank': { type: 'string' }, image: { type: 'boolean' },
    'codex-cli': { type: 'boolean' }, 'codex-cli-path': { type: 'string' },
    'codex-profile': { type: 'string', short: 'P', multiple: true },
    'codex-profile-all': { type: 'boolean', short: 'A' },
    'codex-profiles': { type: 'boolean', short: 'L' },
  }, strict: true, allowPositionals: false })
  if (values.help) return undefined
  if (standalone) {
    const unsupported = (['count', 'repeat', 'strict', 'bank', 'challenges', 'tokenizer', 'no-update-check', 'image',
      'codex-cli', 'codex-cli-path', 'codex-profile', 'codex-profile-all', 'codex-profiles'] as const)
      .filter(name => values[name] !== undefined)
    if (unsupported.length) throw new Error(`fpd tokenizer does not use ${unsupported.map(name => `--${name}`).join(', ')}. Use fpd detect for number fingerprint detection.`)
  }
  if (values['codex-profiles'] && Object.keys(values).some(name => !['codex-profiles', 'json', 'no-update-check'].includes(name))) {
    throw new Error('--codex-profiles only lists local names. Use -P NAME or -A to run detection.')
  }
  if (values['codex-profile-all'] && values['codex-profile']) throw new Error('Choose either -P NAME or -A.')
  const codexProfiles = values['codex-profiles'] ? 'list' : values['codex-profile-all'] ? 'all'
    : values['codex-profile']?.flatMap(value => value.split(',').map(name => name.trim()))
  const codexCli = !!codexProfiles || !!values['codex-cli'] || values['codex-cli-path'] !== undefined
  if (codexCli && values.input) throw new Error('--codex-cli cannot be combined with --input; it uses local Codex CLI processes for live sampling.')
  if (codexCli) {
    const unsupported = (['api', 'apikey', 'api-key', 'baseurl', 'base-url', 'service-tier', 'no-stream', 'image', 'tokenizer', 'max-probes', 'tokenizer-bank'] as const)
      .filter(name => values[name] !== undefined).map(name => `--${name}`)
    if (unsupported.length) throw new Error(`--codex-cli does not use ${unsupported.join(', ')}. Pass only the model, effort, sampling, and output options.`)
  }
  const api = parseApi(values.api ?? 'responses')
  // Aliases come first, so `f` means fast rather than flex.
  const tierInput = (values['service-tier'] ?? 'default').toLowerCase()
  const serviceTier = Object.hasOwn(TIER_ALIASES, tierInput) ? TIER_ALIASES[tierInput] : SERVICE_TIERS.find(tier => tier.startsWith(tierInput))
  if (!tierInput || !serviceTier) throw new Error('--service-tier must be flex, default, fast, or ultrafast, a prefix, or an alias: f, uf, slow, priority, standard.')
  if (!values.input && api === 'gemini' && serviceTier === 'ultrafast') throw new Error('Gemini API service tiers are default, flex, and priority (fast).')
  const count = positiveInteger(values.count ?? '3', '--count', 3)
  const parallel = standalone ? positiveInteger(values.parallel ?? '4', '--parallel', 4)
    : Math.min(positiveInteger(values.parallel ?? '3', '--parallel', 3), count)
  const repeat = positiveInteger(values.repeat ?? '1', '--repeat')
  const timeout = Number(values.timeout ?? (standalone ? String(PROBE_TIMEOUT_MS / 1000) : '120'))
  if (!Number.isFinite(timeout) || timeout < 0.001 || timeout > 2_147_483.647) {
    throw new Error('--timeout must be between 0.001 and 2147483.647 seconds.')
  }
  if (values.input && (repeat !== 1 || values.challenges || values.count !== undefined)) {
    throw new Error('--input cannot be combined with --repeat, --challenges, or --count.')
  }
  if (values.strict && count !== 3) {
    throw new Error('--strict requires --count 3. Use relaxed mode for one or two samples without confidence scores.')
  }
  const maxProbes = positiveInteger(values['max-probes'] ?? String(TOKENIZER_MODEL.maximumProbes), '--max-probes', 60)
  if (maxProbes < TOKENIZER_MODEL.minimumProbes) throw new Error(`--max-probes must be an integer from ${TOKENIZER_MODEL.minimumProbes} to 60.`)
  // Without --tokenizer, the probe options are mistakes; with --input, no request is sent, but --tokenizer-bank still
  // recomputes a probe saved in the file.
  const unused = (values.input ? ['tokenizer', 'max-probes', 'image'] as const : standalone || values.tokenizer ? [] : ['max-probes', 'tokenizer-bank'] as const)
    .filter(name => values[name] !== undefined).map(name => `--${name}`)
  if (unused.length) {
    const names = unused.join(' and '), verb = unused.length === 1 ? 'applies' : 'apply'
    throw new Error(values.input
      ? `${names} ${verb} only to live detection. --input sends no requests. It shows the tokenizer probe saved in the file, if any. Remove ${names}.`
      : `${names} ${verb} only to the tokenizer probe. Add --tokenizer to run the probe, or remove ${names}.`)
  }
  // A shell-wide MODEL must not silently override every selected profile.
  const models = parseModels(values.model, codexProfiles ? undefined : env.MODEL)
  if (standalone && models.length > 1) {
    throw new Error('fpd tokenizer checks one model at a time.')
  }
  if (values.input && models.length > 1) {
    throw new Error('--input cannot be combined with multiple models.')
  }
  const config: ApiConfig = {
    model: models[0] ?? '',
    apiKey: (values.apikey ?? values['api-key'] ?? env.API_KEY ?? '').trim(),
    baseUrl: (values.baseurl ?? values['base-url'] ?? env.BASE_URL ?? '').trim(),
    format: cliApiFormat(api),
    serviceTier, stream: !values['no-stream'], effort: values.effort ?? '',
  }
  if (codexCli) {
    config.apiKey = ''
    config.baseUrl = ''
  }
  if (!values.input) {
    if (codexProfiles && values.model && !config.model) throw new Error('Pass a nonempty --model or omit it to use the Codex profile model.')
    if (!config.model && !codexProfiles) throw new Error('Set --model or the MODEL environment variable.')
    if (!codexCli) {
      for (const [name, value, variable] of [['apikey', config.apiKey, 'API_KEY'], ['baseurl', config.baseUrl, 'BASE_URL']]) {
        if (!value) throw new Error(`Set --${name} or the ${variable} environment variable.`)
      }
    }
  }
  return {
    config, api, models, count, parallel, repeat, timeoutMs: Math.round(timeout * 1000),
    strict: !!values.strict, json: !!values.json,
    updateCheck: !values['no-update-check'] && !env.FPD_NO_UPDATE_CHECK && !env.NO_UPDATE_NOTIFIER,
    input: values.input, output: values.output, bank: values.bank, challenges: values.challenges,
    tokenizer: standalone ? !values.input : !!values.tokenizer, maxProbes, tokenizerBank: values['tokenizer-bank'],
    image: !!values.image, codexCli, codexProfiles,
    codexCliPath: (values['codex-cli-path'] ?? env.CODEX_CLI ?? 'codex').trim() || 'codex',
  }
}
