import { useEffect, useState } from 'react'
import { Combobox } from '@base-ui/react/combobox'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useI18n } from 'fumadocs-ui/contexts/i18n'
import { Check, ChevronsUpDown, Search } from 'lucide-react'
import { modelMatcher } from '../../../web/src/lib/model-search'

const text = {
  zh: { choose: '选择模型', search: '搜索模型', none: '没有匹配的模型' },
  en: { choose: 'Choose a model', search: 'Search models', none: 'No matching models' },
}

type Model = { id: string; name: string; family: string }

/** The model name as a button that opens a searchable, virtualized list, like the detector's poll picker. */
export function ModelSelect<T extends Model>({ models, value, onChange }: { models: T[]; value: T; onChange: (model: T) => void }) {
  const { locale } = useI18n()
  const t = locale === 'en' ? text.en : text.zh
  const [query, setQuery] = useState('')
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const matches = modelMatcher(query)
  const filtered = models.filter(model => matches(`${model.name} ${model.family}`))
  const rows = useVirtualizer({
    enabled: !!list, count: filtered.length, getScrollElement: () => list,
    estimateSize: () => 36, overscan: 5,
  })

  // The list mounts when the popup opens; start at the current model.
  useEffect(() => {
    if (list) rows.scrollToIndex(models.indexOf(value), { align: 'center' })
  }, [list])

  return (
    <Combobox.Root<T> items={models} filteredItems={filtered} virtualized autoHighlight modal={false}
      value={value}
      itemToStringLabel={model => model.name}
      onValueChange={model => { if (model) onChange(model) }}
      onOpenChange={open => { if (!open) setQuery('') }}
      onInputValueChange={next => { setQuery(next); rows.scrollToOffset(0) }}
      onItemHighlighted={(_, { index, reason }) => {
        if (reason === 'keyboard' && index >= 0) rows.scrollToIndex(index, { align: 'auto' })
      }}>
      <Combobox.Trigger aria-label={`${t.choose}: ${value.name}`} className="group -mx-1.5 inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-sm font-medium hover:bg-fd-accent data-popup-open:bg-fd-accent">
        {value.name}
        <ChevronsUpDown aria-hidden="true" className="size-3.5 text-fd-muted-foreground group-hover:text-fd-foreground" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner align="start" sideOffset={6} className="z-50">
          <Combobox.Popup className="flex h-80 max-h-(--available-height) w-80 max-w-[calc(100vw-2rem)] flex-col rounded-lg bg-fd-popover text-fd-popover-foreground shadow-md ring-1 ring-fd-foreground/10 transition-opacity duration-100 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none">
            <div className="flex shrink-0 items-center gap-2 border-b px-3 text-fd-muted-foreground">
              <Search aria-hidden="true" className="size-4 shrink-0" />
              <Combobox.Input aria-label={t.search} placeholder={t.search} spellCheck={false} className="h-10 min-w-0 flex-1 bg-transparent text-base text-fd-foreground outline-none placeholder:text-fd-muted-foreground md:text-sm" />
            </div>
            <Combobox.Empty className="px-3 py-6 text-center text-sm text-fd-muted-foreground empty:hidden">{t.none}</Combobox.Empty>
            <Combobox.List ref={setList} aria-label={t.choose} className="min-h-0 flex-1 scroll-py-1 overflow-y-auto overscroll-contain p-1 data-empty:hidden">
              <div className="relative" style={{ height: rows.getTotalSize() }}>
                {rows.getVirtualItems().map(({ index, start, size }) => {
                  const model = filtered[index]
                  return (
                    <Combobox.Item key={model.id} index={index} value={model}
                      aria-setsize={filtered.length} aria-posinset={index + 1}
                      className="absolute inset-x-0 top-0 flex cursor-pointer items-center gap-2 rounded-md px-2 text-sm data-highlighted:bg-fd-accent data-highlighted:text-fd-accent-foreground"
                      style={{ height: size, transform: `translateY(${start}px)` }}>
                      <Check aria-hidden="true" className={`size-3.5 shrink-0 ${model === value ? '' : 'invisible'}`} />
                      <span className="min-w-0 flex-1 truncate">{model.name}</span>
                      <span className="shrink-0 text-xs text-fd-muted-foreground">{model.family}</span>
                    </Combobox.Item>
                  )
                })}
              </div>
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  )
}
