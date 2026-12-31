import { useState } from 'react'
import { ChevronDown, TriangleAlert } from 'lucide-react'
import type { ReferenceMatch, Replay } from '@lmfpd/shared/replay'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useI18n, type I18n } from '@/i18n'

function summary({ references, pairs }: Replay, t: I18n['t']) {
  if (references.length === 3) return t('replay.allReferences')
  if (references.length === 2) return t('replay.twoReferences', { a: references[0].sample, b: references[1].sample })
  if (references.length) return t('replay.oneReference', { n: references[0].sample })
  if (pairs.length === 3) return t(pairs.every(p => !p.edits) ? 'replay.allExact' : 'replay.allSimilar')
  if (pairs.length === 2) return t('replay.twoPairs')
  const { a, b, edits } = pairs[0]
  return t(edits ? 'replay.pairSimilar' : 'replay.pairExact', { a, b })
}

export function ReplayWarning({ replay }: { replay: Replay }) {
  const [open, setOpen] = useState(false)
  const { t } = useI18n()
  const { references, pairs } = replay
  if (!references.length && !pairs.length) return null
  const distance = (edits: number, n: number) => t('replay.distance', { edits, limit: Math.floor(n / 50) })
  function referenceDetail({ edits, reply_length, reference_length }: ReferenceMatch) {
    const n = Math.min(reply_length, reference_length)
    if (edits) return distance(edits, n)
    if (reply_length === reference_length) return t('replay.identical', { n })
    return t(reply_length < reference_length ? 'replay.shortReply' : 'replay.longReply', { n })
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Alert variant="warning" className="p-4">
        <TriangleAlert aria-hidden="true" />
        <AlertTitle className="flex items-center justify-between gap-2">
          <span>{t(references.length ? 'replay.library' : 'replay.repeated')}</span>
          <CollapsibleTrigger render={<Button type="button" variant="ghost" size="sm"
            className="-my-1 -me-2 px-2 text-primary hover:text-primary max-md:-my-3 max-md:h-11" />}>
            {t(open ? 'replay.hide' : 'replay.details')}
            <ChevronDown data-icon="inline-end" className={open ? 'rotate-180' : ''} />
          </CollapsibleTrigger>
        </AlertTitle>
        <AlertDescription className="min-w-0 max-md:mt-2.5">{summary(replay, t)}</AlertDescription>
        <CollapsibleContent className="col-span-full min-w-0">
          <ul className="mt-3 divide-y border-t text-body text-muted-foreground">
            {references.map(m => (
              <li key={m.sample} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 pt-3 not-last:pb-3 md:ps-6">
                <span className="font-medium text-foreground">{t('detect.sample', { n: m.sample })}</span>
                <span className="min-w-0 [overflow-wrap:anywhere] md:w-56">{m.model}</span>
                <span>{referenceDetail(m)}</span>
              </li>
            ))}
            {pairs.map(({ a, b, edits, length }) => (
              <li key={a + '-' + b} className="flex flex-wrap items-baseline gap-x-6 gap-y-1 pt-3 not-last:pb-3 md:ps-6">
                <span className="font-medium text-foreground md:min-w-28">{t('replay.pair', { a, b })}</span>
                <span>{edits ? distance(edits, length) : t('replay.prefix', { n: length })}</span>
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </Alert>
    </Collapsible>
  )
}
