import { useEffect, useRef, useState } from 'react'
import { isServiceTier, type ServiceTier } from '@lmfpd/shared/completion-request'
import { isApiFormat, type ApiConfig } from '@lmfpd/shared/types'

export interface WebApiConfig extends ApiConfig {
  customHeaders: string
  serviceTier: ServiceTier
  relaxed: boolean
  autoVerify: boolean
  /** Probe the tokenizer alongside sampling and show it as reference information beside the result. */
  tokenizerProbe: boolean
  /** Send each prompt as an image of its text, so that a relay cannot route requests by prompt keywords. */
  image: boolean
}

export interface ApiProfile extends WebApiConfig {
  id: string
  name: string
}

interface StoredApiProfiles {
  activeId: string
  profiles: ApiProfile[]
}

export interface ApiProfileManager {
  profiles: ApiProfile[]
  activeId: string
  isActiveDirty: boolean
  select: (id: string) => void
  create: (name?: string, template?: Partial<WebApiConfig>) => void
  duplicate: (suffix: string) => void
  remove: () => boolean
  rename: (name: string) => void
  save: () => boolean
}

const PROFILES_STORAGE_KEY = 'fingerpoint-detect-profiles-v1'

export const defaultConfig: WebApiConfig = {
  baseUrl: 'https://openrouter.ai/api/v1',
  apiKey: '',
  customHeaders: '',
  model: '',
  effort: '',
  format: 'openai',
  serviceTier: 'default',
  stream: true,
  parallel: true,
  relaxed: true,
  autoVerify: true,
  tokenizerProbe: false,
  image: false,
}

const configFields = ['baseUrl', 'apiKey', 'customHeaders', 'model', 'effort', 'format', 'serviceTier', 'stream', 'parallel', 'relaxed', 'autoVerify', 'tokenizerProbe', 'image'] as const

function isDirty(profile: ApiProfile, saved: ApiProfile) {
  return profile.name !== saved.name || configFields.some(field => profile[field] !== saved[field])
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
}

function readProfile(id: string, raw: unknown): ApiProfile | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const profile: ApiProfile = { ...defaultConfig, id, name: '' }
  for (const field of ['name', 'baseUrl', 'apiKey', 'customHeaders', 'model', 'effort'] as const) {
    if (typeof obj[field] === 'string') profile[field] = obj[field]
  }
  if (isApiFormat(obj.format)) profile.format = obj.format
  if (isServiceTier(obj.serviceTier)) profile.serviceTier = obj.serviceTier
  for (const field of ['stream', 'parallel', 'relaxed', 'autoVerify', 'tokenizerProbe', 'image'] as const) {
    if (typeof obj[field] === 'boolean') profile[field] = obj[field]
  }
  return profile
}

function persist({ activeId, profiles }: StoredApiProfiles) {
  if (profiles.length === 0) localStorage.removeItem(PROFILES_STORAGE_KEY)
  else localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify({ activeId, profiles }))
}

function readProfiles(cleanupLegacy = false): StoredApiProfiles {
  const raw = localStorage.getItem(PROFILES_STORAGE_KEY)
  const parsed = raw ? JSON.parse(raw) : null
  if (!Array.isArray(parsed?.profiles)) return { activeId: '', profiles: [] }

  // Older builds wrote live edits to profiles and kept the saved values separately.
  // Use only the IDs and ordering from that list, never a draft's fields.
  const legacy = parsed.savedProfiles !== undefined
  const profiles: ApiProfile[] = []
  for (const entry of parsed.profiles) {
    if (typeof entry?.id !== 'string' || !entry.id.trim()) continue
    const id = entry.id.trim()
    const profile = readProfile(id, legacy ? parsed.savedProfiles?.[id] : entry)
    if (profile) profiles.push(profile)
  }
  const activeId = profiles.some(p => p.id === parsed.activeId) ? parsed.activeId : profiles[0]?.id ?? ''
  const saved = { activeId, profiles }
  if (legacy && cleanupLegacy) persist(saved)
  return saved
}

function restore(): StoredApiProfiles {
  try { return readProfiles() } catch { return { activeId: '', profiles: [] } }
}

export function useApiConfig(onPersistError?: () => void, replayModel?: string | null) {
  const [saved, setSaved] = useState(restore)
  const [initial] = useState<ApiProfile>(() => ({ ...defaultConfig, id: generateId(), name: 'OpenRouter' }))
  // A dev link opens a separate unsaved profile without touching the user's keys or active profile.
  const [drafts, setDrafts] = useState(() => {
    const drafts = new Map<string, ApiProfile>()
    if (import.meta.env.DEV && replayModel) {
      const id = generateId()
      drafts.set(id, { ...defaultConfig, id, name: 'Local replay', baseUrl: location.origin + '/__replay/v1', model: replayModel, apiKey: 'dev-only' })
    }
    return drafts
  })
  const [selectedId, select] = useState(() => drafts.keys().next().value ?? (saved.activeId || initial.id))
  const onError = useRef(onPersistError)
  onError.current = onPersistError

  useEffect(() => {
    function sync(event?: StorageEvent) {
      if (event && event.key !== null && event.key !== PROFILES_STORAGE_KEY) return
      try {
        setSaved(readProfiles(true))
      } catch {
        onError.current?.()
      }
    }
    sync()
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  // Each tab overlays its own edits on the saved profiles, even when another tab saves.
  const byId = new Map(saved.profiles.map(p => [p.id, p]))
  for (const [id, draft] of drafts) byId.set(id, draft)
  if (!byId.size) byId.set(initial.id, initial)
  const profiles = [...byId.values()]
  const active = byId.get(selectedId) ?? byId.get(saved.activeId) ?? profiles[0]
  const stored = saved.profiles.find(p => p.id === active.id)
  const baseline = stored ?? (active.id === initial.id ? initial : undefined)

  function update(patch: Partial<WebApiConfig> & { name?: string }) {
    setDrafts(previous => {
      const profile = { ...(previous.get(active.id) ?? active), ...patch }
      const next = new Map(previous)
      if (stored && !isDirty(profile, stored)) next.delete(active.id)
      else next.set(active.id, profile)
      return next
    })
  }

  function create(name = '', template?: Partial<WebApiConfig>) {
    const profile = { ...defaultConfig, ...template, id: generateId(), name }
    setDrafts(previous => {
      const next = new Map(previous)
      // Keep the starter profile selectable without saving it alongside the new one.
      if (active === initial) next.set(initial.id, initial)
      return next.set(profile.id, profile)
    })
    select(profile.id)
  }

  function commit(change: (current: StoredApiProfiles) => StoredApiProfiles) {
    try {
      // Read the other profiles from storage so neither this tab's drafts nor stale copies get written.
      const next = change(readProfiles())
      persist(next)
      setSaved(next)
      return true
    } catch {
      onError.current?.()
      return false
    }
  }

  function discardDraft() {
    setDrafts(previous => {
      const next = new Map(previous)
      next.delete(active.id)
      return next
    })
  }

  function save() {
    const ok = commit(({ profiles }) => {
      const index = profiles.findIndex(p => p.id === active.id)
      if (index < 0) profiles.push(active)
      else profiles[index] = active
      return { activeId: active.id, profiles }
    })
    if (ok) discardDraft()
    return ok
  }

  function remove() {
    const other = profiles.find(p => p.id !== active.id)
    if (!other) return false
    if (stored) {
      const ok = commit(current => {
        const remaining = current.profiles.filter(p => p.id !== active.id)
        const activeId = current.activeId === active.id ? remaining[0]?.id ?? '' : current.activeId
        return { activeId, profiles: remaining }
      })
      if (!ok) return false
    }
    discardDraft()
    select(other.id)
    return true
  }

  const manager: ApiProfileManager = {
    profiles,
    activeId: active.id,
    isActiveDirty: !baseline || isDirty(active, baseline),
    select,
    create,
    duplicate: suffix => {
      const name = active.name || active.model
      create(name ? name + suffix : '', active)
    },
    remove,
    rename: name => update({ name }),
    save,
  }

  return [active, update, manager] as const
}

export const configComplete = (c: WebApiConfig) => Boolean(c.baseUrl.trim() && c.apiKey.trim() && c.model.trim())
