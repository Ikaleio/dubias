import { useMemo, useState, type PointerEvent } from 'react'
import { useI18n } from 'fumadocs-ui/contexts/i18n'
import habits, { type NumberHabit } from 'virtual:number-habits'
import { ModelSelect } from './model-select'

const text = {
  zh: {
    top: '{n} 写得最多，是平均的 {x} 倍',
    at: '{n} 是平均的 {x} 倍',
    caption: '横轴是 1 到 355，柱子越高，这个数写得越多。虚线表示平均水平。点模型名可以换成别的模型。',
  },
  en: {
    top: '{n} comes up most, {x}× the average',
    at: '{n} comes up {x}× the average',
    caption: 'Numbers 1 to 355 run left to right. A taller bar means the model wrote that number more often. The dashed line is the average. Click a model name to swap it.',
  },
}

/** The bars are clipped here; the strongest habit in the reference bank is about 4 times the average. */
const CEILING = 4
const TICKS = [1, 100, 200, 300, 355]

const byId = new Map(habits.map(habit => [habit.id, habit]))

function find(id: string) {
  const habit = byId.get(id)
  if (!habit) throw new Error(`NumberHabits: "${id}" is not in the reference bank`)
  return habit
}

/** Each count as a multiple of the count that perfectly even writing would give. */
function toRatios({ counts }: NumberHabit) {
  const average = counts.reduce((sum, count) => sum + count, 0) / counts.length
  return counts.map(count => count / average)
}

function Row({ initial }: { initial: string }) {
  const { locale } = useI18n()
  const t = locale === 'en' ? text.en : text.zh
  const [habit, setHabit] = useState(() => find(initial))
  const [hovered, setHovered] = useState<number | null>(null)
  const { ratios, top, outline } = useMemo(() => {
    const ratios = toRatios(habit)
    return {
      ratios,
      top: ratios.indexOf(Math.max(...ratios)),
      outline: `M0 ${CEILING}${ratios.map((ratio, index) => `V${(CEILING - Math.min(ratio, CEILING)).toFixed(2)}H${index + 1}`).join('')}V${CEILING}Z`,
    }
  }, [habit])
  const marked = hovered ?? top
  const summary = (index: number, template: string) => template.replace('{n}', String(index + 1)).replace('{x}', ratios[index].toFixed(1))

  function track(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    setHovered(Math.min(ratios.length - 1, Math.max(0, Math.floor((event.clientX - box.left) / box.width * ratios.length))))
  }

  return (
    <div className="px-4 pt-3 pb-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <ModelSelect models={habits} value={habit} onChange={setHabit} />
        <span className="text-xs text-fd-muted-foreground">{hovered === null ? summary(top, t.top) : summary(hovered, t.at)}</span>
      </div>
      <div role="img" aria-label={`${habit.name}: ${summary(top, t.top)}`} className="relative h-16 touch-pan-y" onPointerMove={track} onPointerLeave={() => setHovered(null)}>
        <svg viewBox={`0 0 ${ratios.length} ${CEILING}`} preserveAspectRatio="none" className="size-full text-fd-muted-foreground/60">
          <path d={outline} fill="currentColor" />
        </svg>
        <span className="pointer-events-none absolute inset-x-0 border-t border-dashed border-fd-foreground/40" style={{ bottom: `${100 / CEILING}%` }} />
        <span
          className="pointer-events-none absolute bottom-0 w-[3px] -translate-x-1/2 bg-fd-primary"
          style={{ left: `${(marked + 0.5) / ratios.length * 100}%`, height: `${Math.min(ratios[marked], CEILING) / CEILING * 100}%` }}
        />
      </div>
    </div>
  )
}

/** One row of bars per model, on a shared 1–355 axis, from the reference answers. */
export default function NumberHabitsFigure({ models }: { models: string[] }) {
  const { locale } = useI18n()
  return (
    <figure className="not-prose my-6">
      <div className="divide-y rounded-(--radius-card) border bg-fd-card">
        {models.map(model => <Row key={model} initial={model} />)}
        <div aria-hidden="true" className="relative mx-4 h-7 text-xs text-fd-muted-foreground">
          {TICKS.map((tick, index) => (
            <span
              key={tick}
              className={`absolute top-1.5 ${index === 0 ? '' : index === TICKS.length - 1 ? '-translate-x-full' : '-translate-x-1/2'}`}
              style={{ left: index === TICKS.length - 1 ? '100%' : `${(tick - 1) / 355 * 100}%` }}
            >
              {tick}
            </span>
          ))}
        </div>
      </div>
      <figcaption className="mt-2 text-xs leading-relaxed text-fd-muted-foreground">{(locale === 'en' ? text.en : text.zh).caption}</figcaption>
    </figure>
  )
}
