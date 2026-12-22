import { strict as assert } from 'node:assert'
import { samplingEndpoint } from '../sampling'
import type { ApiConfig } from '../../shared/types'

const gpt = {
  label: 'gpt-6.1-terra', family: 'gpt', familyName: 'GPT', format: 'responses',
  model: 'gpt-6.1-terra', versions: ['gpt-6.1-terra', 'gpt-6.1-terra-2026-10-26'], upper: 'max',
} as const
const gemini = {
  label: 'gemini-4-carbon', family: 'gemini', familyName: 'Gemini', format: 'gemini',
  model: 'gemini-4-carbon', versions: ['gemini-4-carbon'], upper: 'high',
} as const
const claude = {
  label: 'claude-sonnet-5.6', family: 'claude', familyName: 'Claude', format: 'anthropic',
  model: 'claude-sonnet-5-6', versions: ['claude-sonnet-5-6'], upper: 'xhigh',
} as const
const vertex = 'https://aiplatform.googleapis.com/v1/projects/redacted/locations/global/publishers/'
export const orModel = 'openai/' + gpt.label
export const snapshot = orModel + '-20261026'
export const provider = { only: ['openai'], allow_fallbacks: false }

// Each supported task fixes a model and a transport. A donor cannot supply a URL,
// provider list, response aliases or arbitrary parameters.
const targets = {
  openrouter: { ...gpt, model: orModel, versions: [orModel, snapshot], channel: 'openrouter/openai', base: 'https://openrouter.ai/api/v1' },
  openai: { ...gpt, channel: 'openai/direct', base: 'https://api.openai.com/v1' },
  anthropic: { ...claude, channel: 'anthropic/direct', base: 'https://api.anthropic.com/v1' },
  gemini: { ...gemini, channel: 'google-ai-studio', base: 'https://generativelanguage.googleapis.com/v1beta' },
  vertex: { ...gemini, channel: 'google-vertex/global', base: vertex + 'google' },
  'vertex-openai': { ...gpt, channel: 'google-vertex/openai/global', base: vertex + 'openai/v1' },
  'vertex-anthropic': { ...claude, channel: 'google-vertex/anthropic/global', base: vertex + 'anthropic/models/' + claude.model + ':streamRawPredict' },
  azure: { ...gpt, channel: 'azure/openai', base: 'https://redacted.openai.azure.com/openai/v1' },
  'azure-anthropic': { ...claude, channel: 'azure/anthropic', base: 'https://redacted.services.ai.azure.com/anthropic/v1' },
} as const

export function targetFor(task: string, deployment = '') {
  assert(Object.hasOwn(targets, task), 'Unknown donation task')
  const target = targets[task as keyof typeof targets]
  if (target.channel.startsWith('azure/')) assert(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(deployment), 'A public deployment name is required')
  else assert(!deployment, 'Only Azure accepts a deployment name')
  const config: ApiConfig = { model: deployment || target.model, baseUrl: target.base, apiKey: '', format: target.format, effort: 'low', stream: true }
  return { ...target, task, deployment, config, endpoint: samplingEndpoint(config, target.channel), efforts: ['low', target.upper] }
}
export type Target = ReturnType<typeof targetFor>
