import type { ReactNode } from 'react'
import Link from 'fumadocs-core/link'
import { ArrowRight } from 'lucide-react'
import { appUrl } from '@/lib/shared'

/** Opens the detector, which is another app next to the docs, so it is a plain link. */
export function DetectButton({ children }: { children: ReactNode }) {
  return (
    <a href={`${appUrl}#/`} className="not-prose inline-flex h-10 items-center gap-2 rounded-lg bg-fd-primary px-4 text-sm font-medium text-fd-primary-foreground transition-colors hover:bg-fd-primary/85">
      {children}
      <ArrowRight aria-hidden="true" className="size-4" />
    </a>
  )
}

/** A list of situations, each leading to the page that handles it. */
export function Choices({ children }: { children: ReactNode }) {
  return <ul className="not-prose my-5 divide-y overflow-hidden rounded-(--radius-card) border bg-fd-card">{children}</ul>
}

export function Choice({ title, href, children }: { title: string; href: string; children: ReactNode }) {
  return (
    <li>
      <Link href={href} className="group flex items-center gap-4 px-4 py-3.5 transition-colors hover:bg-fd-accent/60 focus-visible:-outline-offset-2">
        <span className="grid min-w-0 flex-1 gap-x-4 gap-y-0.5 sm:grid-cols-[13rem_minmax(0,1fr)]">
          <span className="text-sm font-medium">{title}</span>
          <span className="text-sm text-fd-muted-foreground">{children}</span>
        </span>
        <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-fd-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-fd-foreground motion-reduce:transition-none" />
      </Link>
    </li>
  )
}
