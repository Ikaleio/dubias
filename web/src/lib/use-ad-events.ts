import { useEffect, useRef, type MouseEvent } from 'react'
import { trackEvent } from '@/lib/telemetry'

/**
 * Each mount sends `<ad>-view` once at least half of the `view` element is on screen, and each click on the
 * `link` element, middle clicks included, sends `<ad>-click`. Both carry the same property, so the
 * click-through rate per value is their ratio.
 */
export function useAdEvents<T extends HTMLElement>(ad: string, property: string, value: string) {
  const view = useRef<T>(null)
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.intersectionRatio >= 0.5)) return
      trackEvent(`${ad}-view`, { [property]: value })
      observer.disconnect()
    }, { threshold: 0.5 })
    observer.observe(view.current!)
    return () => observer.disconnect()
  }, [ad, property, value])
  const trackClick = () => trackEvent(`${ad}-click`, { [property]: value })
  return {
    view,
    link: {
      onClick: trackClick,
      onAuxClick: (event: MouseEvent) => { if (event.button === 1) trackClick() },
    },
  }
}
