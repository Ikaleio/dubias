import { cp, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { i18n } from '../app/lib/i18n.ts'
import { localizedUrl } from '../app/lib/urls.ts'
import { docsBase, retiredPages } from '../site.config.ts'

/**
 * Copies the pre-rendered docs into the detector's output: `docs/build/client<DOCS_BASE>` becomes `web/dist/docs`,
 * so one static deployment serves both (`DOCS_BASE` always ends in `/docs`). The docs home's data file sits next to
 * that folder (`docs.data`), where client-side navigation fetches it. The SPA fallback, which renders the docs'
 * not-found page, becomes the folder's `404.html`.
 */
const docsDir = resolve(import.meta.dirname, '..')
const built = join(docsDir, 'build/client', docsBase)
const target = resolve(docsDir, '../web/dist/docs')
const detectorIndex = resolve(docsDir, '../web/dist/index.html')

// A missing path rejects with ENOENT; it reads as "not built yet" here.
if (!(await stat(built).catch(() => null))?.isDirectory()) throw new Error(`No pre-rendered docs in ${built}; run the docs build first.`)
// The detector must be built first: publishing into an empty web/dist would deploy the docs alone.
if (!(await stat(detectorIndex).catch(() => null))?.isFile()) throw new Error(`No detector build at ${detectorIndex}; build the detector first.`)
await rm(target, { recursive: true, force: true })
await mkdir(target, { recursive: true })
await cp(built, target, { recursive: true })
await cp(`${built}.data`, `${target}.data`)
await cp(join(docsDir, 'build/client/__spa-fallback.html'), join(target, '404.html'))

// Static hosts share no redirect format, so each retired address keeps a small page that forwards to the new one.
const pageUrl = localizedUrl(docsBase)
for (const [from, to] of Object.entries(retiredPages)) {
  for (const locale of i18n.languages) {
    const url = pageUrl(to.split('/'), locale)
    const dir = join(target, locale === i18n.defaultLanguage ? '' : locale, from)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'index.html'), `<!doctype html>
<html lang="${locale}">
<meta charset="utf-8">
<title>Dubias</title>
<link rel="canonical" href="${url}">
<meta http-equiv="refresh" content="0; url=${url}">
<a href="${url}">${url}</a>
</html>
`)
  }
}
console.log(`Docs published to ${target}`)
