import { useAdEvents } from '@/lib/use-ad-events'

/** Sponsor copy stays as the sponsor wrote it, in every interface language. */
const SPONSOR = {
  text: 'ISIF.NET 🇭🇰🇯🇵🇸🇬🇰🇷🇺🇸大陆优化服务器 月付3欧起',
  href: 'https://cloud.isif.net/ref?affiliation_code=lmfpd',
}

type SponsorSlot = 'promo' | 'result'

/**
 * A plain-text ad in the sponsor color, sized like the text around it, linking to the sponsor's site.
 * Sends `sponsor-view` and `sponsor-click` with its `slot`.
 */
export function SponsorLink({ slot }: { slot: SponsorSlot }) {
  const { view, link } = useAdEvents<HTMLAnchorElement>('sponsor', 'slot', slot)
  return (
    <a
      ref={view}
      href={SPONSOR.href}
      target="_blank"
      rel="sponsored noopener noreferrer"
      className="fp-highlight-link"
      {...link}
    >
      {SPONSOR.text}
    </a>
  )
}
