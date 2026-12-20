import { useState } from 'react'
import { Combobox } from '@base-ui/react/combobox'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronDown, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n'

// Match name fragments in any order, keeping version digits together (5-5 = 5.5).
const normalize = (value: string) => value.toLowerCase().replace(/[\s._/-]+/g, '')

export function PollModelPicker({ models, onSelect }: { models: string[]; onSelect: (id: string) => void }) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const terms = query.replace(/(\d)[._-](?=\d)/g, '$1').split(/[\s._/-]+/).filter(Boolean).map(normalize)
  const filtered = models.filter(id => {
    const name = normalize(id)
    return terms.every(term => name.includes(term))
  })
  const rows = useVirtualizer({
    enabled: !!list, count: filtered.length, getScrollElement: () => list,
    estimateSize: () => 36, overscan: 5,
  })
  return (
    <Combobox.Root<string> items={models} filteredItems={filtered} virtualized autoHighlight modal={false}
      onOpenChange={(next, details) => {
        if (!next) setQuery('')
        else if (details.trigger && details.trigger.getBoundingClientRect().top < 170) {
          details.trigger.scrollIntoView({ block: 'center' })
        }
      }}
      onInputValueChange={value => { setQuery(value); rows.scrollToOffset(0) }}
      onItemHighlighted={(_, { index, reason }) => {
        if (reason === 'keyboard' && index >= 0) rows.scrollToIndex(index, { align: 'auto' })
      }}
      onValueChange={id => { if (id) onSelect(id) }}>
      <Combobox.Trigger render={<Button variant="outline" size="sm" />}>
        {t('detect.pollModels')}<ChevronDown data-icon="inline-end" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner side="top" sideOffset={6} className="z-50" collisionAvoidance={{ side: 'none', align: 'shift' }}>
          <Combobox.Popup className="flex h-66 max-h-(--available-height) w-72 max-w-[calc(100vw-2rem)] flex-col gap-1 rounded-lg bg-popover p-1.5 text-popover-foreground shadow-md ring-1 ring-foreground/10 transition-opacity duration-100 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none">
            <div className="relative shrink-0">
              <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Combobox.Input render={<Input className="pl-8" />} aria-label={t('library.search')} placeholder={t('library.search')} spellCheck={false} />
            </div>
            <Combobox.Empty className="px-2 py-1 text-body text-muted-foreground empty:hidden">{t('api.modelsNoMatch')}</Combobox.Empty>
            <Combobox.List ref={setList} aria-label={t('detect.pollModels')} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <div className="relative" style={{ height: rows.getTotalSize() }}>
                {rows.getVirtualItems().map(({ index, start, size }) => (
                  <Combobox.Item key={filtered[index]} index={index} value={filtered[index]}
                    aria-setsize={filtered.length} aria-posinset={index + 1}
                    className="absolute inset-x-0 top-0 flex cursor-pointer items-center rounded-md px-2 text-body data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                    style={{ height: size, transform: `translateY(${start}px)` }}>
                    <span className="truncate">{filtered[index]}</span>
                  </Combobox.Item>
                ))}
              </div>
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  )
}
