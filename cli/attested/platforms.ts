import type { ApiConfig, ApiFormat } from '../../shared/types'
import { samplingEndpoint } from '../sampling'
import { fetchJson } from './auth'

interface Vendor { models: RegExp; family: string; familyName: string; format: ApiFormat; highEffort: string }
const vendors = {
  openai: { models: /^gpt-/, family: 'gpt', familyName: 'GPT', format: 'responses', highEffort: 'max' },
  anthropic: { models: /^claude-/, family: 'claude', familyName: 'Claude', format: 'anthropic', highEffort: 'xhigh' },
  google: { models: /^gemini-/, family: 'gemini', familyName: 'Gemini', format: 'gemini', highEffort: 'high' },
} satisfies Record<string, Vendor>
type VendorId = keyof typeof vendors
type Route = [channel: string, base: string]

const googleCloud = 'https://aiplatform.googleapis.com/v1/projects/redacted/locations/global/publishers/'
// Contributors choose the model, never the address: a signed batch proves where its requests went.
// `redacted` stands for the contributor's project or resource, which stays out of the evidence.
const routes: Record<string, Partial<Record<VendorId, Route>>> = {
  openai: { openai: ['openai/direct', 'https://api.openai.com/v1'] },
  anthropic: { anthropic: ['anthropic/direct', 'https://api.anthropic.com/v1'] },
  gemini: { google: ['google-ai-studio', 'https://generativelanguage.googleapis.com/v1beta'] },
  'google-cloud': {
    openai: ['google-vertex/openai/global', googleCloud + 'openai/v1'],
    anthropic: ['google-vertex/anthropic/global', googleCloud + 'anthropic'],
    google: ['google-vertex/global', googleCloud + 'google'],
  },
  azure: {
    openai: ['azure/openai', 'https://redacted.openai.azure.com/openai/v1'],
    anthropic: ['azure/anthropic', 'https://redacted.services.ai.azure.com/anthropic/v1'],
  },
}

// OpenRouter resells most models through many hosts. Requests are pinned to the one run or chosen by the model's own vendor.
const openRouterVendors: Record<string, { provider: string; family: string; familyName: string; format?: ApiFormat; highEffort?: string }> = {
  openai: { provider: 'openai', ...vendors.openai },
  // The cross-effort check of Claude uses xhigh rather than max.
  anthropic: { provider: 'anthropic', ...vendors.anthropic },
  google: { provider: 'google-vertex/us', family: 'gemini', familyName: 'Gemini' },
  amazon: { provider: 'amazon-bedrock', family: 'ergo', familyName: 'Amazon Ergo' },
  'bytedance-seed': { provider: 'seed', family: 'seed', familyName: 'Seed' },
  deepseek: { provider: 'deepseek', family: 'deepseek', familyName: 'DeepSeek' },
  meta: { provider: 'meta', family: 'muse', familyName: 'Muse' },
  minimax: { provider: 'minimax', family: 'minimax', familyName: 'MiniMax' },
  mistralai: { provider: 'mistral', family: 'mistral', familyName: 'Mistral' },
  moonshotai: { provider: 'moonshotai', family: 'kimi', familyName: 'Kimi' },
  qwen: { provider: 'alibaba', family: 'qwen', familyName: 'Qwen' },
  stepfun: { provider: 'stepfun', family: 'step', familyName: 'Step' },
  tencent: { provider: 'tencent', family: 'hunyuan', familyName: 'Hunyuan' },
  'x-ai': { provider: 'xai', family: 'grok', familyName: 'Grok' },
  xiaomi: { provider: 'xiaomi', family: 'mimo', familyName: 'MiMo' },
  'z-ai': { provider: 'z-ai', family: 'glm', familyName: 'GLM' },
}

export interface TargetOptions { platform: string; model: string; deployment?: string; effort?: string; highEffort?: string }

export interface Target {
  platform: string
  model: string
  deployment?: string
  channel: string
  endpoint: string
  config: ApiConfig
  effort: string
  /** Second effort for the cross-effort check. Absent when the model has only one. */
  highEffort?: string
  /** Output token limit at `highEffort`. */
  highOutput: number
  label: string
  family: string
  familyName: string
}

// Answers at the highest effort can take this many tokens, mostly for reasoning.
const highOutputLimit = 64_000
interface Limits { effort: string; highEffort?: string; highOutput: number }
const effortOrder = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** What OpenRouter lists for a model: its lowest and highest thinking effort, and the output limit of the pinned provider. */
async function openRouterLimits(model: string, provider: string, preferredHigh?: string): Promise<Limits> {
  const api = 'https://openrouter.ai/api/v1/models'
  const { data } = await fetchJson<{ data: { id: string; reasoning?: { supported_efforts?: string[] | null } }[] }>('OpenRouter model list', api, {})
  const entry = data.find(item => item.id === model)
  if (!entry) throw new Error(`OpenRouter does not list ${model}. Copy the model ID from its page.`)
  const hosts = await fetchJson<{ data: { endpoints: { tag: string; max_completion_tokens: number | null }[] } }>('OpenRouter provider list', `${api}/${model}/endpoints`, {})
  const own = hosts.data.endpoints.filter(({ tag }) => tag === provider || tag.startsWith(provider + '/'))
  if (!own.length) throw new Error(`On OpenRouter, ${model} is not available from ${provider}, the only provider we accept for it.`)
  const highOutput = Math.min(highOutputLimit, ...own.map(host => host.max_completion_tokens ?? highOutputLimit))

  const supported = effortOrder.filter(effort => entry.reasoning?.supported_efforts?.includes(effort))
  if (!supported.length) return { effort: 'default', highOutput }
  return { effort: supported[0], highEffort: preferredHigh && supported.includes(preferredHigh) ? preferredHigh : supported.at(-1), highOutput }
}

/** `effort` and `highEffort` are only set when the contributor overrides them; `skip` leaves out the high effort. */
export async function targetFor({ platform, model, deployment, effort, highEffort }: TargetOptions): Promise<Target> {
  if (deployment && (platform !== 'azure' || !/^[\w.-]+$/.test(deployment))) throw new Error('Set deployment only for azure, to the deployment name.')
  let name = model, channel: string, base: string, vendor: { family: string; familyName: string; format?: ApiFormat }, defaults: Limits
  // The model becomes part of some request URLs, so its characters are limited.
  if (platform === 'openrouter') {
    const [, prefix, id] = /^([a-z0-9-]+)\/([\w.-]+)$/.exec(model) ?? []
    if (!prefix) throw new Error(`Invalid OpenRouter model ID: ${model}. It looks like qwen/qwen4-35b-a3b, without a suffix such as :free.`)
    const entry = openRouterVendors[prefix]
    if (!entry) throw new Error(`No trusted OpenRouter provider is set for ${prefix} yet. Open an issue to add it.`)
    name = id
    vendor = entry
    channel = 'openrouter/' + entry.provider
    base = 'https://openrouter.ai/api/v1'
    defaults = await openRouterLimits(model, entry.provider, entry.highEffort)
  } else {
    const available = routes[platform]
    if (!available) throw new Error(`Unknown platform: ${platform}. Use one of ${[...Object.keys(routes), 'openrouter'].join(', ')}.`)
    if (!/^[\w.@-]+$/.test(model)) throw new Error(`Invalid model ID: ${model}`)
    const candidates = Object.keys(available) as VendorId[]
    const id = candidates.find(id => candidates.length === 1 || vendors[id].models.test(model))
    if (!id) throw new Error(`${platform} sampling supports ${candidates.join(', ')} models. Open an issue to add the vendor of ${model}.`)
    vendor = vendors[id]
    ;[channel, base] = available[id]!
    if (channel === 'google-vertex/anthropic/global') base += `/models/${model}:streamRawPredict`
    defaults = { effort: 'low', highEffort: vendors[id].highEffort, highOutput: highOutputLimit }
  }

  const config: ApiConfig = { model: deployment || model, baseUrl: base, apiKey: '', format: vendor.format ?? 'openai', effort: effort || defaults.effort, stream: true }
  const high = highEffort || (config.effort === 'default' ? 'skip' : defaults.highEffort)
  return {
    platform, model, deployment, channel, config, effort: config.effort,
    highEffort: high === 'skip' || high === config.effort ? undefined : high, highOutput: defaults.highOutput,
    label: referenceLabel(name), family: vendor.family, familyName: vendor.familyName,
    endpoint: samplingEndpoint(config, channel),
  }
}

/** Reference labels drop snapshot dates and write version numbers with dots: claude-mythos-5-2 becomes claude-mythos-5.2. */
function referenceLabel(name: string) {
  const label = name.replace(/(?:[@-]\d{8}|-\d{4}-\d{2}-\d{2})$/, '')
  return label.startsWith('claude-') ? label.replace(/-(\d+)-(\d+)$/, '-$1.$2') : label
}
