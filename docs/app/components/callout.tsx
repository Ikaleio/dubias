import type { HTMLAttributes, ReactNode } from 'react'
import { CircleCheck, CircleX, Info, Lightbulb, TriangleAlert } from 'lucide-react'

const tones = {
  info: { icon: Info, color: 'text-fd-primary' },
  idea: { icon: Lightbulb, color: 'text-fd-primary' },
  warning: { icon: TriangleAlert, color: 'text-fd-warning' },
  error: { icon: CircleX, color: 'text-fd-error' },
  success: { icon: CircleCheck, color: 'text-fd-success' },
}

type CalloutProps = Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  /** Fumadocs' names; `warn` and `tip` are its aliases of `warning` and `info`. */
  type?: keyof typeof tones | 'warn' | 'tip'
  title?: ReactNode
  icon?: ReactNode
}

/** A card like the page's tables and lists; only the icon carries the state colour. */
export function Callout({ type = 'info', title, icon, children, className, ...props }: CalloutProps) {
  const { icon: Icon, color } = tones[type === 'warn' ? 'warning' : type === 'tip' ? 'info' : type]
  return (
    <div {...props} className={`my-6 flex gap-3 rounded-(--radius-card) border bg-fd-card px-4 py-3.5 text-sm leading-6 text-fd-card-foreground ${className ?? ''}`}>
      <span className={`flex h-6 shrink-0 items-center [&>svg]:size-[1.125rem] ${color}`}>{icon ?? <Icon aria-hidden="true" />}</span>
      <div className="min-w-0 flex-1">
        {title && <p className="my-0! font-semibold">{title}</p>}
        <div className={`prose-no-margin ${title ? 'mt-0.5 text-fd-card-foreground/80' : ''}`}>{children}</div>
      </div>
    </div>
  )
}
