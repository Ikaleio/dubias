import avatar from '../../../web/src/assets/branding/logo.webp?inline'
import { detectorCard } from '../../site.config'
import { Brand, PixelFingerprint } from './og-image'

export function DetectorCard({ host }: { host: string }) {
  const { title, description } = detectorCard
  return (
    <div className="dark" tw="relative flex flex-col w-full h-full bg-fd-background text-fd-foreground">
      <div tw="absolute flex" style={{ top: 58, left: 68 }}>
        <Brand avatar={avatar} byline="by Ikaleio" scale={2} />
      </div>
      <div tw="absolute flex flex-col" style={{ top: 174, left: 68, width: 564 }}>
        {title.map(line => (
          <div key={line} tw="font-semibold line-clamp-1 text-ellipsis" style={{ fontSize: 94, letterSpacing: -4, lineHeight: 1.03 }}>{line}</div>
        ))}
        <div tw="flex flex-col text-fd-muted-foreground" style={{ fontSize: 32, marginTop: 28, lineHeight: 1.33 }}>
          {description.map(line => <div key={line} tw="line-clamp-1 text-ellipsis">{line}</div>)}
        </div>
      </div>
      <div tw="absolute flex text-fd-muted-foreground line-clamp-1 text-ellipsis" style={{ left: 68, bottom: 51, maxWidth: 564, fontSize: 26 }}>{host}</div>
      <div tw="absolute" style={{ top: 91, right: 68 }}>
        <PixelFingerprint size={32} cell={14} tw="text-fd-foreground" />
      </div>
    </div>
  )
}
