import { createElement } from 'react'
import { DetectorCard } from '@/lib/detector-card'
import { renderOg } from '@/lib/og-response'
import { siteOrigin } from '@/lib/shared'

export function loader() {
  return renderOg(createElement(DetectorCard, { host: new URL(siteOrigin).host }), 'en')
}
