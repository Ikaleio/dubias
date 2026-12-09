import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, Loader2 } from 'lucide-react'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { modelListFailure, resolveReasoningEfforts, type ListedModel } from '@lmfpd/shared/model-list'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n'
import { describeError, rawMessage } from '@/lib/errors'
import { fetchModelsForConfig } from '@/lib/model-list-client'
import { useConnectionRoute } from '@/lib/use-connection-route'
import type { ApiProfile, WebApiConfig } from '@/lib/config'
import { cn } from '@/lib/utils'

interface Props {
  config: ApiProfile
  update: (patch: Partial<WebApiConfig>) => void
  disabled: boolean
  models: ListedModel[] | null
  onModelsChange: (models: ListedModel[] | null) => void
}

export function ModelPicker({ config, update, disabled, models, onModelsChange }: Props) {
  const i18n = useI18n()
  const { t } = i18n
  const { resolve, checking } = useConnectionRoute()
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [failure, setFailure] = useState<unknown>(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const abortRef = useRef<AbortController | null>(null)
  const busy = disabled || loading || checking

  const query = config.model.trim().toLowerCase()
  const filtered = useMemo(() => {
    if (!models) return []
    if (!query) return models
    return models.filter(model => {
      const name = model.name?.toLowerCase() ?? ''
      return model.id.toLowerCase().includes(query) || name.includes(query)
    })
  }, [models, query])

  const activeIndex = highlight < filtered.length ? highlight : 0
  const virtualizer = useVirtualizer({
    count: filtered.length,
    enabled: open,
    getScrollElement: () => listRef.current,
    estimateSize: () => 36,
    overscan: 8,
    rangeExtractor: range => {
      const indices = defaultRangeExtractor(range)
      // Keep the combobox's active descendant mounted during pointer scrolling.
      if (activeIndex < indices[0]) indices.unshift(activeIndex)
      else if (activeIndex > indices[indices.length - 1]) indices.push(activeIndex)
      return indices
    },
  })

  useLayoutEffect(() => {
    if (open) virtualizer.scrollToOffset(0)
  }, [filtered, open, virtualizer])

  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    return () => document.removeEventListener('pointerdown', onPointer)
  }, [open])

  useEffect(() => () => abortRef.current?.abort(), [])

  useEffect(() => {
    abortRef.current?.abort()
    setError(null)
    setFailure(null)
    setDetailsOpen(false)
    setOpen(false)
    setLoading(false)
  }, [config.id, config.baseUrl, config.format, config.apiKey])

  function openList() {
    setHighlight(0)
    setOpen(true)
  }

  function selectModel(model: ListedModel) {
    update({ model: model.id })
    inputRef.current?.focus()
    setOpen(false)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      if (open) {
        event.preventDefault()
        setOpen(false)
      }
      return
    }
    if (!models?.length) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        openList()
        return
      }
      if (!filtered.length) return
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const next = (activeIndex + delta + filtered.length) % filtered.length
      setHighlight(next)
      virtualizer.scrollToIndex(next, { align: 'auto' })
      return
    }
    const activeModel = filtered[activeIndex]
    if (event.key === 'Enter' && open && activeModel) {
      event.preventDefault()
      selectModel(activeModel)
    }
  }

  async function fetchModels() {
    const baseUrl = config.baseUrl.trim()
    if (!baseUrl) {
      setError(t('api.modelsNeedBaseUrl'))
      setFailure(null)
      onModelsChange(null)
      return
    }
    abortRef.current?.abort()
    const abort = new AbortController()
    abortRef.current = abort
    setLoading(true)
    setError(null)
    setFailure(null)
    try {
      const route = await resolve(config)
      const list = await fetchModelsForConfig(
        { baseUrl, format: config.format, apiKey: config.apiKey.trim() },
        route,
        abort.signal,
      )
      if (abort.signal.aborted) return
      onModelsChange(list)
      if (!list.length) {
        setOpen(false)
        return
      }
      openList()
      requestAnimationFrame(() => inputRef.current?.focus())
    } catch (cause) {
      if (abort.signal.aborted) return
      onModelsChange(null)
      setOpen(false)
      setFailure(cause)
      setError(describeError(i18n, cause))
    } finally {
      if (abortRef.current === abort) setLoading(false)
    }
  }

  const status = error ? null
    : loading || checking ? t('api.fetchingModels')
      : models && !models.length ? t('api.modelsEmpty')
        : models ? t('api.modelsLoaded', { count: models.length })
          : null
  const statusId = status ? 'api-model-status' : undefined
  const errorId = error ? 'api-model-error' : undefined
  const canOpen = !!models?.length && !busy

  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor="api-model">{t('api.model')}</FieldLabel>
      <div ref={rootRef} className="relative">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-40">
            <Input
              ref={inputRef}
              id="api-model"
              data-api-required
              className="fp-mono h-9 pr-8"
              value={config.model}
              placeholder={t('api.modelPlaceholder')}
              autoComplete="off"
              spellCheck={false}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={open}
              aria-controls={open ? listId : undefined}
              aria-activedescendant={open && filtered[activeIndex] ? `${listId}-${activeIndex}` : undefined}
              aria-invalid={error ? true : undefined}
              aria-describedby={[statusId, errorId].filter(Boolean).join(' ') || undefined}
              disabled={disabled}
              onChange={e => {
                update({ model: e.target.value })
                if (models?.length) openList()
              }}
              onFocus={() => { if (models?.length && !open) openList() }}
              onBlur={() => update({ model: config.model.trim() })}
              onKeyDown={onKeyDown}
            />
            {canOpen && (
              <button
                type="button"
                tabIndex={-1}
                className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label={t('api.modelsList')}
                disabled={disabled}
                onMouseDown={event => event.preventDefault()}
                onClick={() => {
                  inputRef.current?.focus()
                  if (open) setOpen(false)
                  else openList()
                }}
              >
                <ChevronDown className={cn('size-4 transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
              </button>
            )}
          </div>
          <Button
            type="button"
            variant="outline"
            className="h-9"
            disabled={busy}
            aria-describedby="api-fetch-models-help"
            onClick={() => { void fetchModels() }}
          >
            {loading || checking
              ? <><Loader2 data-icon="inline-start" className="animate-spin" />{t('api.fetchingModels')}</>
              : models ? t('api.fetchModelsAgain') : t('api.fetchModels')}
          </Button>
        </div>
        <p id="api-fetch-models-help" className="sr-only">{t('api.fetchModelsHelp')}</p>
        {open && models && (
          <div className="absolute z-50 mt-1 w-full min-w-32 rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10">
            <div ref={listRef} id={listId} role="listbox" aria-label={t('api.modelsList')} className="max-h-62 overflow-y-auto">
              {filtered.length === 0 ? (
                <p className="px-1.5 py-1 text-sm text-muted-foreground">{t('api.modelsNoMatch')}</p>
              ) : (
                <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
                  {virtualizer.getVirtualItems().map(item => {
                    const model = filtered[item.index]
                    const selected = model.id === config.model.trim()
                    const active = item.index === activeIndex
                    return (
                      <div
                        key={model.id}
                        id={`${listId}-${item.index}`}
                        role="option"
                        aria-selected={selected}
                        aria-posinset={item.index + 1}
                        aria-setsize={filtered.length}
                        className={cn(
                          'absolute top-0 left-0 flex w-full cursor-pointer items-center gap-2 rounded-md px-1.5 text-sm outline-hidden',
                          active && 'bg-accent text-accent-foreground',
                        )}
                        style={{ height: item.size, transform: `translateY(${item.start}px)` }}
                        onMouseMove={() => setHighlight(item.index)}
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => selectModel(model)}
                      >
                        <span className="fp-mono min-w-0 truncate" title={model.id}>{model.id}</span>
                        {model.name && <span className="min-w-0 truncate text-meta text-muted-foreground" title={model.name}>{model.name}</span>}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {status && (
        <p id={statusId} role="status" aria-live="polite" className={cn('text-meta', models && models.length ? 'text-success' : 'text-muted-foreground')}>
          {status}
        </p>
      )}
      {error && (
        <div className="flex flex-col gap-1">
          <FieldError id={errorId}>{error}</FieldError>
          {failure != null && (
            <Button type="button" variant="link" className="h-auto min-h-11 w-fit px-0 py-1 text-sm" onClick={() => setDetailsOpen(true)}>
              {t('detect.viewError')}
            </Button>
          )}
        </div>
      )}
      <Dialog open={detailsOpen} onOpenChange={setDetailsOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('detect.errorDetails')}</DialogTitle>
            <DialogDescription className="sr-only">{t('detect.errorDetails')}</DialogDescription>
          </DialogHeader>
          <pre tabIndex={0} className="fp-mono rr-mask max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 text-meta [overflow-wrap:anywhere]">{failure != null ? modelListDetailText(failure) : ''}</pre>
        </DialogContent>
      </Dialog>
    </Field>
  )
}


function modelListDetailText(error: unknown): string {
  const info = modelListFailure(error)
  const lines: string[] = []
  if (info.status !== undefined) lines.push(`HTTP ${info.status}`)
  if (info.url) lines.push(info.url)
  const body = info.body?.trim() || rawMessage(error)
  if (body) {
    if (lines.length) lines.push('')
    lines.push(body)
  }
  return lines.join('\n')
}

export function EffortSuggestions({
  model,
  format,
  models,
  effort,
  disabled,
  onChange,
}: {
  model: string
  format: WebApiConfig['format']
  models: ListedModel[] | null
  effort: string
  disabled: boolean
  onChange: (effort: string) => void
}) {
  const { t } = useI18n()
  const gemini = format === 'gemini'
  const id = model.trim()
  const listed = models?.find(entry => entry.id === id)
  const resolved = listed ?? (id ? { id, ...toListed(id, format) } : null)
  const efforts = resolved?.efforts ?? []
  const defaultEfforts = gemini
    ? ['minimal', 'low', 'medium', 'high', 'xhigh']
    : ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  if (!efforts.length || !resolved) {
    return (
      <Field>
        <FieldLabel htmlFor="api-effort">{t('api.effort')}</FieldLabel>
        <Input
          id="api-effort"
          list="api-efforts"
          className="h-9"
          value={effort}
          placeholder={t('api.effortDefault')}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          onChange={e => onChange(e.target.value)}
          onBlur={() => onChange(effort.trim())}
          aria-describedby="api-effort-help"
        />
        <datalist id="api-efforts">{defaultEfforts.map(value => <option key={value} value={value} />)}</datalist>
        <FieldDescription id="api-effort-help">{t(gemini ? 'api.geminiEffortHelp' : 'api.effortHelp')}</FieldDescription>
      </Field>
    )
  }

  return (
    <Field>
      <FieldLabel htmlFor="api-effort">{t('api.effort')}</FieldLabel>
      <Input
        id="api-effort"
        list="api-efforts-suggested"
        className="h-9"
        value={effort}
        placeholder={t('api.effortDefault')}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        onChange={e => onChange(e.target.value)}
        onBlur={() => onChange(effort.trim())}
        aria-describedby="api-effort-help"
      />
      <datalist id="api-efforts-suggested">{efforts.map(value => <option key={value} value={value} />)}</datalist>
      <div className="flex flex-wrap gap-1.5">
        {efforts.map(value => (
          <Button
            key={value}
            type="button"
            variant="outline"
            size="xs"
            disabled={disabled}
            aria-pressed={effort.trim() === value}
            className={cn(effort.trim() === value && 'border-primary bg-primary/10 text-foreground')}
            onClick={() => onChange(value)}
          >
            {value}
          </Button>
        ))}
      </div>
      <FieldDescription id="api-effort-help">
        {t('api.effortSuggested')} {t(resolved.effortSource === 'api' ? 'api.effortFromApi' : 'api.effortFromTable')}
      </FieldDescription>
    </Field>
  )
}

function toListed(id: string, format: WebApiConfig['format']): Pick<ListedModel, 'efforts' | 'effortSource'> {
  const { efforts, source } = resolveReasoningEfforts(id, undefined, format)
  return { efforts, effortSource: source }
}
