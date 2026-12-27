import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

/**
 * Refreshes `content/batches.json`, the archive list on the data page, from the releases of the collections
 * repository. GitHub computes the SHA-256 of every asset. Run after publishing a batch.
 */
const releasesUrl = 'https://api.github.com/repos/Ikaleio/dubias-collections/releases?per_page=100'

type Release = {
  published_at: string
  assets: { name: string; size: number; digest: string | null; browser_download_url: string }[]
}

const releases: Release[] = []
for (let page = 1; ; page++) {
  const response = await fetch(`${releasesUrl}&page=${page}`, { headers: { Accept: 'application/vnd.github+json' } })
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${response.url}`)
  const batch = await response.json() as Release[]
  releases.push(...batch)
  if (batch.length < 100) break
}

const archives = releases
  .sort((a, b) => b.published_at.localeCompare(a.published_at))
  .flatMap(release => release.assets
    .filter(asset => asset.name.endsWith('.tar.zst'))
    .map(asset => {
      if (!asset.digest?.startsWith('sha256:')) throw new Error(`GitHub reports no SHA-256 for ${asset.name}`)
      return {
        name: asset.name.replace(/\.tar\.zst$/, ''),
        date: release.published_at.slice(0, 10),
        bytes: asset.size,
        sha256: asset.digest.slice('sha256:'.length),
        url: asset.browser_download_url,
      }
    }))

const target = join(resolve(import.meta.dirname, '..'), 'content/batches.json')
await writeFile(target, `${JSON.stringify(archives, null, 2)}\n`)
console.log(`${archives.length} archives written to ${target}`)
