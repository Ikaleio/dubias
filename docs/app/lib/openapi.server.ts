import { createOpenAPI, type OpenAPIOptions } from 'fumadocs-openapi/server'
import spec from '../../../worker/openapi.json'
import zh from '../../content/openapi.zh.json'
import type { Locale } from './i18n'

type Schema = Exclude<NonNullable<OpenAPIOptions['input']>, string[]>[string]

const chinese = new Map(Object.entries(zh))
const textKeys = new Set(['title', 'summary', 'description'])

/** The proxy's contract with its prose in Chinese. An untranslated text fails the build instead of showing in English. */
function chineseSpec() {
  return JSON.parse(JSON.stringify(spec), (key, value) => {
    if (!textKeys.has(key) || typeof value !== 'string') return value
    const translated = chinese.get(value)
    if (!translated) throw new Error(`content/openapi.zh.json has no translation for: ${value}`)
    return translated
  })
}

/** The contract lives next to its implementation, so a change to `worker/main.js` has its schema at hand. */
export const schemas = {
  'proxy.zh': chineseSpec(),
  // TypeScript widens the literals of an imported JSON file, so the schema type needs a cast.
  'proxy.en': spec as unknown as Schema,
} satisfies Record<`proxy.${Locale}`, Schema>

export const openapi = createOpenAPI({ input: schemas })
