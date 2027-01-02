import { PALETTE_SIZE } from '@lmfpd/shared/palette'
import type { Analysis } from '@lmfpd/shared/types'
import type { I18n } from '@/i18n'
import avatarUrl from '@/assets/branding/logo.webp'
import type { ResultWarnings } from '@/lib/result-confidence'

const SCALE = 2, WIDTH = 1200, PAD = 64, RIGHT = WIDTH - PAD, GAP = 48, BRAND = 64
/** The palette is as tall as the hero text at its largest; its lower edge is the baseline of the confidence. */
const CELL = 19, ART = PALETTE_SIZE * CELL
const HERO_TOP = PAD + BRAND + 56, HERO_BOTTOM = HERO_TOP + ART
const RUNNERS_UP = 3

const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

/** design.md「导出图片」：1200px 宽、2x、当前主题色；不含凭据、请求地址和用户输入的原文。 */
export async function renderResultImage(result: Analysis, palette: string[] | null, i18n: I18n, warnings: ResultWarnings): Promise<Blob> {
  const [top, ...others] = result.results
  if (!top) throw new Error('No scored candidates')
  const avatar = new Image()
  avatar.src = avatarUrl
  await Promise.all([avatar.decode(), document.fonts.ready])
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas unavailable')

  const fg = cssVar('--foreground'), muted = cssVar('--muted-foreground'), sans = cssVar('--font-sans')
  const font = (size: number, weight = 400, family = sans) => `${weight} ${size}px ${family}`
  const text = (value: string, x: number, baseline: number, style: string, color: string, align: CanvasTextAlign = 'left') => {
    ctx.font = style
    ctx.fillStyle = color
    ctx.textAlign = align
    ctx.fillText(value, x, baseline)
  }
  const percent = (value: number | null) => value === null ? '—' : i18n.percent(value)
  /** `size`, or the smaller size at which `value` fits in `width`. */
  const fit = (value: string, size: number, weight: number, width: number) => {
    ctx.font = font(size, weight)
    return Math.min(size, size * width / ctx.measureText(value).width)
  }

  // Resizing clears the canvas, so measure the localized warnings and disclaimer before drawing.
  const warningFont = font(22, 500), warningX = PAD + 28, lineHeight = 30
  const blocks: { lines: string[]; baseline: number }[] = []
  let warningHeight = 0
  ctx.font = warningFont
  const addWarning = (title: string) => {
    const lines = wrap(ctx, title, RIGHT - warningX)
    blocks.push({ lines, baseline: HERO_BOTTOM + 56 + warningHeight })
    warningHeight += 52 + (lines.length - 1) * lineHeight
  }
  if (warnings?.replay?.references.length) addWarning(i18n.t('replay.library'))
  if (warnings?.replay?.pairs.length) addWarning(i18n.t('replay.repeated'))
  if (warnings?.anomalous_samples) {
    addWarning(i18n.t('detect.anomalousSamples', { samples: warnings.anomalous_samples.join(', ') }))
  }
  if (warnings?.low_confidence) addWarning(i18n.t('detect.lowConfidence'))
  const runnersTop = HERO_BOTTOM + 64 + warningHeight
  const footerTop = runnersTop + 96
  ctx.font = font(18)
  const disclaimer = wrap(ctx, i18n.t('detect.disclaimer'), 880)
  const height = footerTop + 44 + (disclaimer.length - 1) * 28 + PAD
  canvas.width = WIDTH * SCALE
  canvas.height = height * SCALE
  ctx.scale(SCALE, SCALE)
  ctx.fillStyle = cssVar('--background')
  ctx.fillRect(0, 0, WIDTH, height)

  ctx.drawImage(avatar, PAD, PAD, BRAND, BRAND)
  text(i18n.t('app.name'), PAD + 80, PAD + 26, font(28, 500, cssVar('--font-brand-title')), fg)
  text('by Ikaleio', PAD + 80, PAD + 57, font(24, 400, cssVar('--font-brand-byline')), muted)
  text('lm.ikale.io', RIGHT, PAD + 42, font(28, 600), fg, 'right')

  if (palette) {
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(RIGHT - ART, HERO_TOP, ART, ART, 8)
    ctx.clip()
    palette.forEach((color, i) => {
      ctx.fillStyle = color
      ctx.fillRect(RIGHT - ART + i % PALETTE_SIZE * CELL, HERO_TOP + Math.floor(i / PALETTE_SIZE) * CELL, CELL, CELL)
    })
    ctx.restore()
  }

  const score = percent(top.probability)
  text(score, PAD, HERO_BOTTOM, font(72, 600), fg)
  const captionX = PAD + ctx.measureText(score).width + 20
  text(i18n.t('detect.confidence'), captionX, HERO_BOTTOM - 28, font(20), muted)
  text(i18n.t('detect.imageScope', { samples: result.used_outputs }), captionX, HERO_BOTTOM, font(20), muted)
  // The label follows the cap height of the name, which shrinks when it is too long.
  const nameSize = fit(top.display_name, 112, 600, (palette ? RIGHT - ART - GAP : RIGHT) - PAD)
  const nameBaseline = HERO_BOTTOM - 104
  text(top.display_name, PAD, nameBaseline, font(nameSize, 600), fg)
  text(i18n.t(top.probability === null ? 'detect.topUncertain' : 'detect.topLabel'), PAD, nameBaseline - nameSize * .74 - 24, font(24), muted)
  for (const { lines, baseline } of blocks) {
    ctx.fillStyle = cssVar('--warning')
    ctx.fillRect(PAD, baseline - 15, 14, 14)
    lines.forEach((line, i) => text(line, warningX, baseline + i * lineHeight, warningFont, fg))
  }

  const column = (RIGHT - PAD - (RUNNERS_UP - 1) * GAP) / RUNNERS_UP
  others.slice(0, RUNNERS_UP).forEach((candidate, i) => {
    const x = PAD + i * (column + GAP), barWidth = column - 84
    text(i18n.number(i + 2), x, runnersTop + 16, font(20), muted)
    text(candidate.display_name, x + 28, runnersTop + 16, font(fit(candidate.display_name, 20, 500, column - 28), 500), fg)
    text(percent(candidate.probability), x + column, runnersTop + 50, font(20), muted, 'right')
    if (candidate.probability === null) return
    bar(ctx, x, runnersTop + 40, barWidth, cssVar('--muted'))
    if (candidate.probability > 0) bar(ctx, x, runnersTop + 40, barWidth * candidate.probability, cssVar('--primary'))
  })

  ctx.fillStyle = cssVar('--border')
  ctx.fillRect(PAD, footerTop, RIGHT - PAD, 1)
  disclaimer.forEach((line, i) => text(line, PAD, footerTop + 44 + i * 28, font(18), muted))
  text(i18n.date(new Date()), RIGHT, footerTop + 44, font(18), muted, 'right')

  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('canvas export failed')
  return blob
}

export function downloadResultImage(blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `fingerprint-${new Date().toISOString().slice(0, 10)}.png`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Lines of `value` in the current font, broken between words of the page language; punctuation stays with the word before it. */
function wrap(ctx: CanvasRenderingContext2D, value: string, width: number) {
  const words: string[] = []
  for (const { segment, isWordLike } of new Intl.Segmenter(document.documentElement.lang, { granularity: 'word' }).segment(value)) {
    if (isWordLike || !words.length) words.push(segment)
    else words[words.length - 1] += segment
  }
  const lines = ['']
  for (const word of words) {
    const line = lines[lines.length - 1]
    if (line && ctx.measureText((line + word).trimEnd()).width > width) lines.push(word)
    else lines[lines.length - 1] += word
  }
  return lines
}

function bar(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, color: string) {
  ctx.beginPath()
  ctx.roundRect(x, y, width, 6, Math.min(3, width / 2))
  ctx.fillStyle = color
  ctx.fill()
}
