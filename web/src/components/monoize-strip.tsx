import { ArrowUpRight } from 'lucide-react'
import { useI18n, type Locale } from '@/i18n'
import { useAdEvents } from '@/lib/use-ad-events'

function MonoizeMark() {
  return (
    <svg viewBox="0 0 112 84" className="w-5 shrink-0" aria-hidden="true">
      <path fill="currentColor" d="M0 84V42A42 42 0 0 1 42 0H54V12.606Q70 18 70 42V84H42V28A14 14 0 0 0 28 42V84Z" />
      <path className="fill-primary" d="M54 12.606A42 42 0 0 1 84 0H112V84H84V28A14 14 0 0 0 70 42A35 35 0 0 0 54 12.606Z" />
    </svg>
  )
}

/** The site root always opens in English, so name the language. French and Russian have no page of their own. */
const SITE_PATHS: Record<Locale, string> = { zh: 'zh', 'zh-Hant': 'zh-TW', ja: 'ja', en: 'en', fr: 'en', ru: 'en' }

/** Our own project, not a paid slot. One line at every width, because it stands above the samples. */
export function MonoizeStrip() {
  const { t, locale } = useI18n()
  // The copy differs per language, so its reach is counted per language too.
  const { view, link } = useAdEvents<HTMLAnchorElement>('monoize', 'locale', locale)
  return (
    <a
      ref={view}
      href={`https://monoize.dev/${SITE_PATHS[locale]}`}
      target="_blank"
      rel="noopener"
      className="fp-cli-panel group flex-nowrap!"
      {...link}
    >
      <MonoizeMark />
      <span className="hidden shrink-0 text-muted-foreground md:inline">{t('monoize.label')}</span>
      <strong className="min-w-0 truncate font-medium">{t('monoize.title')}</strong>
      <span className="hidden min-w-0 truncate text-muted-foreground xl:inline">{t('monoize.body')}</span>
      <span className="fp-cli-link ms-auto shrink-0 group-hover:underline">
        <span className="hidden sm:inline">{t('monoize.link')}</span>
        <ArrowUpRight className="size-3.5" aria-hidden="true" />
      </span>
    </a>
  )
}
