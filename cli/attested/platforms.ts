import type { ApiConfig, ApiFormat } from '../../shared/types'
import { samplingEndpoint } from '../sampling'

interface Vendor { models: RegExp; family: string; familyName: string; format: ApiFormat; highEffort: string }
const vendors = {
  openai: { models: /^gpt-/, family: 'gpt', familyName: 'GPT', format: 'responses', highEffort: 'max' },
  anthropic: { models: /^claude-/, family: 'claude', familyName: 'Claude', format: 'anthropic', highEffort: 'xhigh' },
  google: { models: /^gemini-/, family: 'gemini', familyName: 'Gemini', format: 'gemini', highEffort: 'high' },
} satisfies Record<string, Vendor>
type VendorId = keyof typeof vendors
type Route = [channel: string, base: string]

const openrouter = 'https://openrouter.ai/api/v1'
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
  openrouter: {
    openai: ['openrouter/openai', openrouter],
    anthropic: ['openrouter/anthropic', openrouter],
    google: ['openrouter/google-vertex/us', openrouter],
  },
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
  label: string
  family: string
  familyName: string
}

export function targetFor({ platform, model, deployment, effort = 'low', highEffort }: TargetOptions): Target {
  const available = routes[platform]
  if (!available) throw new Error(`Unknown platform: ${platform}. Use one of ${Object.keys(routes).join(', ')}.`)
  // The model becomes part of some request URLs.
  if (!(platform === 'openrouter' ? /^[a-z0-9-]+\/[\w.-]+$/ : /^[\w.@-]+$/).test(model)) throw new Error(`Invalid model ID for ${platform}: ${model}`)
  if (deployment && (platform !== 'azure' || !/^[\w.-]+$/.test(deployment))) throw new Error('Set deployment only for azure, to the deployment name.')

  const [prefix, name] = platform === 'openrouter' ? model.split('/') : ['', model]
  const candidates = Object.keys(available) as VendorId[]
  const vendorId = candidates.find(id => prefix ? id === prefix : candidates.length === 1 || vendors[id].models.test(name))
  if (!vendorId) throw new Error(`${platform} sampling supports ${candidates.join(', ')} models. Open an issue to add the vendor of ${model}.`)
  const vendor = vendors[vendorId], [channel, base] = available[vendorId]!

  const config: ApiConfig = {
    model: deployment || model,
    baseUrl: channel === 'google-vertex/anthropic/global' ? `${base}/models/${model}:streamRawPredict` : base,
    apiKey: '',
    format: platform === 'openrouter' && vendorId === 'google' ? 'openai' : vendor.format,
    effort,
    stream: true,
  }
  const high = highEffort || (effort === 'default' ? 'skip' : vendor.highEffort)
  return {
    platform, model, deployment, channel, config, effort,
    highEffort: high === 'skip' || high === effort ? undefined : high,
    label: referenceLabel(name), family: vendor.family, familyName: vendor.familyName,
    endpoint: samplingEndpoint(config, channel),
  }
}

/** Reference labels drop snapshot dates and write version numbers with dots: claude-mythos-5-2 becomes claude-mythos-5.2. */
function referenceLabel(name: string) {
  const label = name.replace(/(?:[@-]\d{8}|-\d{4}-\d{2}-\d{2})$/, '')
  return label.startsWith('claude-') ? label.replace(/-(\d+)-(\d+)$/, '-$1.$2') : label
}
