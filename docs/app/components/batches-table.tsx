import { useState } from 'react'
import { useCopyButton } from 'fumadocs-ui/utils/use-copy-button'
import { useI18n } from 'fumadocs-ui/contexts/i18n'
import { Check, Copy, Search } from 'lucide-react'
import archives from '../../content/batches.json'

const text = {
  zh: { filter: '按模型或渠道筛选', copy: '复制 SHA-256', none: '没有匹配的批次', count: '{n} 个文件' },
  en: { filter: 'Filter by model or channel', copy: 'Copy SHA-256', none: 'No matching batches', count: '{n} files' },
}

type Archive = (typeof archives)[number]

function size(bytes: number) {
  return bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`
}

function Row({ archive, copyLabel }: { archive: Archive; copyLabel: string }) {
  const [copied, copy] = useCopyButton(() => navigator.clipboard.writeText(archive.sha256))
  return (
    <li className="flex flex-col gap-1 px-4 py-2.5">
      <a href={archive.url} className="self-start text-sm font-medium wrap-anywhere hover:underline hover:underline-offset-4">{archive.name}</a>
      <div className="flex min-w-0 items-center gap-3 text-xs text-fd-muted-foreground">
        <span className="shrink-0">{archive.date}</span>
        <span className="shrink-0">{size(archive.bytes)}</span>
        <button type="button" onClick={copy} aria-label={`${copyLabel}: ${archive.name}`} title={copyLabel} className="inline-flex min-w-0 items-center gap-1.5 rounded-md hover:text-fd-foreground">
          <code className="truncate">{archive.sha256}</code>
          {copied ? <Check aria-hidden="true" className="size-3.5 shrink-0 text-fd-success" /> : <Copy aria-hidden="true" className="size-3.5 shrink-0" />}
        </button>
      </div>
    </li>
  )
}

/** Every published sample archive with its download link and SHA-256, from `content/batches.json`. */
export default function BatchesTable() {
  const { locale } = useI18n()
  const t = locale === 'en' ? text.en : text.zh
  const [query, setQuery] = useState('')
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const matches = archives.filter(archive => words.every(word => archive.name.toLowerCase().includes(word)))
  return (
    <div className="not-prose my-6 rounded-(--radius-card) border bg-fd-card">
      <label className="flex items-center gap-2 border-b px-4 text-fd-muted-foreground">
        <Search aria-hidden="true" className="size-4 shrink-0" />
        <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t.filter} aria-label={t.filter} className="h-11 min-w-0 flex-1 bg-transparent text-base text-fd-foreground outline-none placeholder:text-fd-muted-foreground md:text-sm" />
        <span role="status" className="shrink-0 text-xs">{t.count.replace('{n}', String(matches.length))}</span>
      </label>
      {matches.length
        ? <ul tabIndex={0} className="max-h-[32rem] divide-y overflow-y-auto">{matches.map(archive => <Row key={archive.url} archive={archive} copyLabel={t.copy} />)}</ul>
        : <p className="px-4 py-6 text-center text-sm text-fd-muted-foreground">{t.none}</p>}
    </div>
  )
}
