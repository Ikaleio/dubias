/**
 * Where the docs are served. The build copies them into `web/dist/docs/`, so one static deployment serves the
 * detector at `/` and the docs at `/docs/`. Set `DOCS_BASE` when the site lives under a sub-path, such as a GitHub
 * Pages project site (`/dubias/docs`); the last segment stays `docs`, which the detector links to.
 *
 * The routes carry this prefix themselves instead of a React Router basename, so page URLs, the search index and
 * llms.txt all hold the public paths.
 */
export const docsBase = normalizeBase(process.env.DOCS_BASE ?? '/docs')
/** The public origin for absolute URLs in Open Graph tags and the Markdown twins, set with `SITE_ORIGIN`. */
export const siteOrigin = normalizeOrigin(process.env.SITE_ORIGIN ?? 'https://lm.ikale.io')
/**
 * The preview image of the detector's home page, relative to `docsBase`. The docs build renders it next to the pages'
 * images, and web/vite.config.ts points the detector's Open Graph tags at it.
 */
export const detectorImage = 'og/detector.png'

/** The landing page shares one English card. Arrays preserve the line breaks in the PNG. */
export const detectorCard = {
  title: ['Which model', 'answered?'],
  description: ['Dubious? Even “random” numbers', 'betray a model’s bias.'],
} as const

/** Pages that no longer exist, with the page that covers their subject now. The build leaves a redirect in their place. */
export const retiredPages = {
  'quick-start': 'web',
  'web/tokenizer': 'principles/tokenizer',
  'cli/detect': 'cli',
  'cli/tokenizer': 'cli#tokenizer',
  'cli/enroll': 'cli/sampling#enroll',
  'deployment/proxy': 'reference/proxy-api',
  'development/design': 'development',
  'development/release': 'development#release',
} as const

function normalizeBase(value: string) {
  const base = value.replace(/\/+$/, '')
  if (!/^(\/[\w.-]+)*\/docs$/.test(base)) throw new Error(`DOCS_BASE must be an absolute path ending in "/docs", got "${value}".`)
  return base
}

/** Accepts an origin in any letter case, such as `https://Owner.github.io` from the Pages workflow, and lowercases it. */
function normalizeOrigin(value: string) {
  const url = new URL(value)
  if (url.origin !== value.replace(/\/+$/, '').toLowerCase()) throw new Error(`SITE_ORIGIN must be an origin such as "https://lm.ikale.io", got "${value}".`)
  return url.origin
}
