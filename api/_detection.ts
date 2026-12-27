import { imageSize } from '@fumari/image-size'
import { GEMINI_THINKING_LEVELS, isServiceTier } from '../shared/completion-request'
import type { ApiFormat } from '../shared/types'
import { rejection } from '../worker/main.js'

// The longest built-in challenge is 1,127 UTF-16 units. The relay also caps the whole JSON envelope at 128 KiB.
const MAX_TEXT = 2048
const MAX_CAPTION = 256
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])

type Fields = Record<string, unknown>

function requireInput(condition: unknown): asserts condition {
  if (!condition) throw rejection(400, 'Use a single user prompt with text and at most one inline image. Tools and extra fields are not supported.')
}

// Check nested objects as well as the envelope. Only fields used by the detection page go upstream.
function fields(value: unknown, ...allowed: string[]): Fields {
  requireInput(value && typeof value === 'object' && !Array.isArray(value))
  requireInput(Object.keys(value).every(key => allowed.includes(key)))
  return value as Fields
}

function text(value: unknown, limit: number) {
  requireInput(typeof value === 'string' && value.trim())
  if (value.length > limit) throw rejection(413, `The field exceeds the ${limit} character limit.`)
}

function checkBitmap(mime: unknown, base64: unknown) {
  requireInput(typeof mime === 'string' && typeof base64 === 'string')
  const type = mime.toLowerCase().replace(/^image\/jpg$/, 'image/jpeg')
  requireInput(IMAGE_TYPES.has(type) && base64.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(base64))

  // The browser sends PNGs. Only decode their header and trailer. JPEG dimensions can follow EXIF.
  const png = type === 'image/png'
  const bytes = atob(png ? base64.slice(0, 32) : base64)
  if (png) {
    requireInput(base64.length >= 60 && bytes.startsWith('\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR'))
    requireInput(atob(base64.slice(-20)).endsWith('\x00\x00\x00\x00IEND\xaeB\x60\x82'))
  }
  const data = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) data[i] = bytes.charCodeAt(i)
  const info = imageSize(data)
  requireInput(info?.mime === type && info.width <= 2048 && info.height <= 2048)
}

function checkImage(format: ApiFormat, part: unknown) {
  if (format === 'gemini') {
    const { mimeType, data } = fields(fields(part, 'inlineData').inlineData, 'mimeType', 'data')
    return checkBitmap(mimeType, data)
  }
  if (format === 'anthropic') {
    const image = fields(part, 'type', 'source')
    const source = fields(image.source, 'type', 'media_type', 'data')
    requireInput(image.type === 'image' && source.type === 'base64')
    return checkBitmap(source.media_type, source.data)
  }
  const image = fields(part, 'type', 'image_url', 'detail')
  requireInput(image.type === (format === 'responses' ? 'input_image' : 'image_url'))
  requireInput(image.detail === undefined || image.detail === 'auto')
  const url = format === 'responses' ? image.image_url : fields(image.image_url, 'url').url
  requireInput(typeof url === 'string')
  const prefix = /^data:(image\/[a-z]+);base64,/i.exec(url)
  requireInput(prefix)
  checkBitmap(prefix[1], url.slice(prefix[0].length))
}

function checkPrompt(format: ApiFormat, turns: unknown) {
  if (format === 'responses' && typeof turns === 'string') return text(turns, MAX_TEXT)
  requireInput(Array.isArray(turns) && turns.length === 1)
  const key = format === 'gemini' ? 'parts' : 'content'
  const message = fields(turns[0], 'role', key)
  requireInput(message.role === 'user')
  const parts = message[key]
  if (format !== 'gemini' && typeof parts === 'string') return text(parts, MAX_TEXT)
  requireInput(Array.isArray(parts) && (parts.length === 1 || parts.length === 2))
  if (parts.length === 2) checkImage(format, parts[0])
  const last = parts.at(-1)
  const block = format === 'gemini' ? fields(last, 'text') : fields(last, 'type', 'text')
  if (format !== 'gemini') requireInput(block.type === (format === 'responses' ? 'input_text' : 'text'))
  text(block.text, parts.length === 2 ? MAX_CAPTION : MAX_TEXT)
}

export function validateCompletion(format: ApiFormat, body: Fields) {
  if (format === 'gemini') {
    fields(body, 'contents', 'service_tier', 'generationConfig')
    if (body.service_tier !== undefined) requireInput(body.service_tier === 'flex' || body.service_tier === 'priority')
    if (body.generationConfig !== undefined) {
      const { thinkingConfig } = fields(body.generationConfig, 'thinkingConfig')
      const config = fields(thinkingConfig, 'thinkingLevel', 'thinkingBudget')
      requireInput(Object.keys(config).length === 1)
      const { thinkingLevel, thinkingBudget } = config
      if (typeof thinkingLevel === 'string') requireInput(GEMINI_THINKING_LEVELS.includes(thinkingLevel.toLowerCase()))
      else requireInput(typeof thinkingBudget === 'number' && Number.isInteger(thinkingBudget) && thinkingBudget >= -1 && thinkingBudget <= 2_147_483_647)
    }
    return checkPrompt(format, body.contents)
  }

  text(body.model, 512)
  const tier = format === 'anthropic' ? body.speed : body.service_tier
  if (tier !== undefined) requireInput(isServiceTier(tier))
  if (format === 'responses') {
    fields(body, 'model', 'stream', 'input', 'store', 'reasoning', 'service_tier')
    requireInput(body.store === undefined || body.store === false)
    if (body.reasoning !== undefined) text(fields(body.reasoning, 'effort').effort, 128)
    return checkPrompt(format, body.input)
  }
  if (format === 'anthropic') {
    fields(body, 'model', 'stream', 'messages', 'max_tokens', 'thinking', 'output_config', 'speed')
    const limit = body.max_tokens
    requireInput(typeof limit === 'number' && Number.isInteger(limit) && limit > 0 && limit <= 8192)
    if (body.thinking !== undefined) {
      const { type } = fields(body.thinking, 'type')
      requireInput(type === 'disabled' || type === 'adaptive')
    }
    if (body.output_config !== undefined) text(fields(body.output_config, 'effort').effort, 128)
  } else {
    fields(body, 'model', 'stream', 'messages', 'stream_options', 'reasoning_effort', 'service_tier', 'chat_template_kwargs')
    if (body.stream_options !== undefined) requireInput(fields(body.stream_options, 'include_usage').include_usage === true)
    if (body.chat_template_kwargs !== undefined) requireInput(fields(body.chat_template_kwargs, 'thinking').thinking === false)
    if (body.reasoning_effort !== undefined) text(body.reasoning_effort, 128)
  }
  checkPrompt(format, body.messages)
}
