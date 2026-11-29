import { SteemValidationError } from '../errors.js'
import { normalizeTag } from '../helpers/metadata.js'
import type {
  SessionEvent,
  SessionPayload,
  SessionSignalSummary,
  SessionTrackMeta,
  SessionTrackerOptions,
  StorageLike
} from './types.js'

const DEFAULT_STORAGE_KEY = 'substeem_anon_v1'
const PAYLOAD_VERSION = 1

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>()
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value)
    },
    removeItem: (key) => {
      store.delete(key)
    }
  }
}

function resolveStorage(custom?: StorageLike): StorageLike {
  if (custom) return custom
  try {
    const g = globalThis as { window?: unknown; localStorage?: StorageLike }
    // Avoid triggering Node 25+ ExperimentalWarning on SSR / Node runtimes without window
    if (typeof g.window === 'undefined') {
      return createMemoryStorage()
    }
    const ls = g.localStorage
    if (ls && typeof ls.getItem === 'function' && typeof ls.setItem === 'function') {
      const probeKey = '__substeem_ls_probe__'
      ls.setItem(probeKey, '1')
      ls.removeItem?.(probeKey)
      return ls
    }
  } catch {
    // Restricted browser contexts (sandboxed iframes / Safari private mode) throw on access
  }
  return createMemoryStorage()
}

function normalizePermlink(permlink: string): string {
  const trimmed = permlink.trim()
  if (!trimmed) {
    throw new SteemValidationError('Post identifier (permlink) must be a non-empty string', {
      field: 'permlink',
      value: permlink,
      reason: 'empty_permlink'
    })
  }
  return trimmed
}

function emptyPayload(): SessionPayload {
  return {
    version: PAYLOAD_VERSION,
    session_id: `anon_${Math.random().toString(36).slice(2, 10)}`,
    events: [],
    chips: {},
    seen: [],
    updatedAt: Date.now()
  }
}

/**
 * Pure TypeScript, SSR-safe anonymous session tracker for Steem frontends.
 * Captures dwell time, clicks, skips, topic chips, and seen posts in `localStorage`
 * (or an automatic in-memory fallback outside the browser) within a bounded footprint.
 */
export class SessionTracker {
  private readonly storageKey: string
  private readonly storage: StorageLike
  private readonly maxEvents: number
  private readonly maxSeen: number
  private readonly minDwellSeconds: number
  private payload: SessionPayload

  constructor(options: SessionTrackerOptions = {}) {
    this.storageKey = options.storageKey?.trim() || DEFAULT_STORAGE_KEY
    this.storage = resolveStorage(options.storage)
    this.maxEvents = Math.max(1, options.maxEvents ?? 200)
    this.maxSeen = Math.max(1, options.maxSeen ?? 500)
    this.minDwellSeconds = Math.max(0, options.minDwellSeconds ?? 3)
    this.payload = this.load()
  }

  /**
   * Records a dwell-time signal (in seconds) on a post identifier (e.g. `"@alice/post-slug"`).
   */
  trackDwell(permlink: string, seconds: number, meta?: SessionTrackMeta): void {
    const target = normalizePermlink(permlink)
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new SteemValidationError('Dwell duration must be a finite non-negative number', {
        field: 'seconds',
        value: seconds,
        reason: 'invalid_duration'
      })
    }

    this.markSeenInternal(target)
    this.pushEvent({
      type: 'dwell',
      target,
      author: meta?.author,
      tags: this.cleanTags(meta?.tags),
      value: Math.round(seconds * 100) / 100,
      timestamp: Date.now()
    })
    this.persist()
  }

  /**
   * Records a click/open event on a post identifier.
   */
  trackClick(permlink: string, meta?: SessionTrackMeta): void {
    const target = normalizePermlink(permlink)
    this.markSeenInternal(target)
    this.pushEvent({
      type: 'click',
      target,
      author: meta?.author,
      tags: this.cleanTags(meta?.tags),
      value: 1,
      timestamp: Date.now()
    })
    this.persist()
  }

  /**
   * Records a fast scroll-past / explicit skip signal on a post identifier.
   */
  trackSkip(permlink: string, meta?: SessionTrackMeta): void {
    const target = normalizePermlink(permlink)
    this.markSeenInternal(target)
    this.pushEvent({
      type: 'skip',
      target,
      author: meta?.author,
      tags: this.cleanTags(meta?.tags),
      value: 1,
      timestamp: Date.now()
    })
    this.persist()
  }

  /**
   * Records topic chip selection or explicit tag interest adjustment.
   */
  trackChip(tag: string, delta = 1): void {
    const clean = normalizeTag(tag)
    if (!clean) {
      throw new SteemValidationError('Topic chip tag must be a non-empty string', {
        field: 'tag',
        value: tag,
        reason: 'empty_tag'
      })
    }
    if (!Number.isFinite(delta)) {
      throw new SteemValidationError('Chip weight delta must be finite', {
        field: 'delta',
        value: delta,
        reason: 'invalid_delta'
      })
    }

    this.bumpTags([clean], delta)
    this.pushEvent({
      type: 'chip',
      target: clean,
      tags: [clean],
      value: delta,
      timestamp: Date.now()
    })
    this.persist()
  }

  /**
   * Records a vote signal on a post identifier (`weightPercent` in `[-100, 100]`, default `100`).
   */
  trackVote(permlink: string, weightPercent = 100, meta?: SessionTrackMeta): void {
    const target = normalizePermlink(permlink)
    if (!Number.isFinite(weightPercent)) {
      throw new SteemValidationError('Vote weight must be a finite number', {
        field: 'weightPercent',
        value: weightPercent,
        reason: 'invalid_weight'
      })
    }

    this.markSeenInternal(target)
    const normalized = Math.max(-1, Math.min(1, weightPercent / 100))
    this.pushEvent({
      type: 'vote',
      target,
      author: meta?.author,
      tags: this.cleanTags(meta?.tags),
      value: Math.round(normalized * 1000) / 1000,
      timestamp: Date.now()
    })
    this.persist()
  }

  /**
   * Unified event-tracking helper supporting `'dwell'`, `'click'`, `'skip'`, and `'vote'`.
   * For `'dwell'`, `valueOrWeight` is seconds; for `'vote'`, `valueOrWeight` is `weightPercent` (default `100`).
   */
  trackEvent(
    permlink: string,
    type: 'dwell' | 'click' | 'skip' | 'vote',
    valueOrWeight?: number,
    meta?: SessionTrackMeta
  ): void {
    if (type === 'dwell') {
      this.trackDwell(permlink, valueOrWeight ?? 0, meta)
    } else if (type === 'click') {
      this.trackClick(permlink, meta)
    } else if (type === 'vote') {
      this.trackVote(permlink, valueOrWeight ?? 100, meta)
    } else {
      this.trackSkip(permlink, meta)
    }
  }

  /**
   * Replaces selected topic chips with normalized tags (each weighted at `1`).
   */
  setChips(chips: string[]): void {
    const next: Record<string, number> = {}
    for (const raw of chips) {
      if (typeof raw !== 'string') continue
      const clean = normalizeTag(raw)
      if (clean) next[clean] = 1
    }
    this.payload.chips = next
    this.persist()
  }

  /**
   * Marks a post as seen so subsequent feeds can deduplicate or downrank it.
   */
  markSeen(permlink: string): void {
    const target = normalizePermlink(permlink)
    if (this.markSeenInternal(target)) {
      this.persist()
    }
  }

  hasSeen(permlink: string): boolean {
    return this.payload.seen.includes(permlink.trim())
  }

  getSeen(): string[] {
    return [...this.payload.seen]
  }

  getChips(): Record<string, number> {
    return { ...this.payload.chips }
  }

  getEvents(): SessionEvent[] {
    return this.payload.events.map((e) => ({
      ...e,
      ...(e.tags ? { tags: [...e.tags] } : {})
    }))
  }

  /**
   * Returns a cloned snapshot of the current session payload without clearing storage.
   */
  getPayload(): SessionPayload {
    return {
      version: this.payload.version,
      session_id: this.payload.session_id,
      events: this.getEvents(),
      chips: this.getChips(),
      seen: this.getSeen(),
      updatedAt: this.payload.updatedAt
    }
  }

  /**
   * Alias for `getPayload()`.
   */
  read(): SessionPayload {
    return this.getPayload()
  }

  /**
   * Derives decayed tag & author affinity weights from recorded session micro-signals.
   */
  getSignalWeights(nowMs = Date.now()): SessionSignalSummary {
    return summarizeSessionPayload(this.payload, nowMs)
  }

  /**
   * Exports the current anonymous session payload for attaching to a login / Keychain
   * authentication request, then clears local session state.
   */
  exportAndClear(): SessionPayload {
    const snapshot = this.getPayload()
    this.clear()
    return snapshot
  }

  /**
   * Clears all tracked events, chips, and seen IDs from memory and storage.
   */
  clear(): void {
    this.payload = emptyPayload()
    try {
      if (this.storage.removeItem) {
        this.storage.removeItem(this.storageKey)
      } else {
        this.storage.setItem(this.storageKey, JSON.stringify(this.payload))
      }
    } catch {
      // Ignore storage failures when clearing
    }
  }

  private cleanTags(tags?: readonly string[]): string[] | undefined {
    if (!tags || tags.length === 0) return undefined
    const unique = new Set<string>()
    for (const raw of tags) {
      if (typeof raw !== 'string') continue
      const t = normalizeTag(raw)
      if (t) unique.add(t)
    }
    return unique.size > 0 ? [...unique] : undefined
  }

  private bumpTags(tags: readonly string[], delta: number): void {
    for (const raw of tags) {
      if (typeof raw !== 'string') continue
      const key = normalizeTag(raw)
      if (!key) continue
      const next = (this.payload.chips[key] ?? 0) + delta
      // Keep scores bounded and rounded for compact serialization
      const bounded = Math.max(-10, Math.min(50, Math.round(next * 1000) / 1000))
      if (bounded === 0) {
        delete this.payload.chips[key]
      } else {
        this.payload.chips[key] = bounded
      }
    }
  }

  private markSeenInternal(target: string): boolean {
    const idx = this.payload.seen.indexOf(target)
    if (idx !== -1 && idx === this.payload.seen.length - 1) return false
    if (idx !== -1) {
      // Refresh recency order
      this.payload.seen.splice(idx, 1)
    }
    this.payload.seen.push(target)
    if (this.payload.seen.length > this.maxSeen) {
      this.payload.seen.splice(0, this.payload.seen.length - this.maxSeen)
    }
    return true
  }

  private pushEvent(event: SessionEvent): void {
    this.payload.events.push(event)
    if (this.payload.events.length > this.maxEvents) {
      this.payload.events.splice(0, this.payload.events.length - this.maxEvents)
    }
  }

  private load(): SessionPayload {
    try {
      const raw = this.storage.getItem(this.storageKey)
      if (!raw) return emptyPayload()
      const parsed = JSON.parse(raw) as Partial<SessionPayload>
      if (!parsed || typeof parsed !== 'object') return emptyPayload()

      const events = Array.isArray(parsed.events)
        ? parsed.events.slice(-this.maxEvents).filter((e) => e && typeof e.target === 'string')
        : []
      const seen = Array.isArray(parsed.seen)
        ? parsed.seen.slice(-this.maxSeen).filter((s): s is string => typeof s === 'string')
        : []
      const chips: Record<string, number> = {}
      if (parsed.chips && typeof parsed.chips === 'object') {
        for (const [k, v] of Object.entries(parsed.chips)) {
          if (typeof v === 'number' && Number.isFinite(v)) {
            chips[normalizeTag(k)] = v
          }
        }
      }

      return {
        version: typeof parsed.version === 'number' ? parsed.version : PAYLOAD_VERSION,
        session_id:
          typeof parsed.session_id === 'string' && parsed.session_id
            ? parsed.session_id
            : `anon_${Math.random().toString(36).slice(2, 10)}`,
        events,
        chips,
        seen,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
      }
    } catch {
      return emptyPayload()
    }
  }

  private persist(): void {
    this.payload.updatedAt = Date.now()
    try {
      this.storage.setItem(this.storageKey, JSON.stringify(this.payload))
    } catch {
      // Storage quota full or blocked: keep state in memory without crashing UI
    }
  }
}

/**
 * Pure helper converting a serialized `SessionPayload` into aggregated tag & author weights
 * (with gentle 24-hour exponential recency decay on events).
 */
export function summarizeSessionPayload(
  payload: SessionPayload,
  nowMs = Date.now()
): SessionSignalSummary {
  const tags: Record<string, number> = {}
  const authors: Record<string, number> = {}

  for (const [chip, score] of Object.entries(payload.chips || {})) {
    if (typeof score === 'number' && Number.isFinite(score)) {
      const key = normalizeTag(chip)
      if (key) tags[key] = (tags[key] ?? 0) + score
    }
  }

  const HALF_LIFE_MS = 24 * 60 * 60 * 1000
  for (const ev of payload.events || []) {
    const ageMs = Math.max(0, nowMs - (ev.timestamp || nowMs))
    const decay = Math.pow(0.5, ageMs / HALF_LIFE_MS)

    let authorDelta = 0
    let tagDelta = 0
    if (ev.type === 'click') {
      authorDelta = 0.8 * decay
      tagDelta = 0.3 * decay
    } else if (ev.type === 'dwell') {
      const sec = Math.max(0, ev.value ?? 0)
      if (sec >= 3) {
        const strength = Math.min(2.5, Math.log1p(sec / 10))
        authorDelta = strength * 0.6 * decay
        tagDelta = strength * 0.4 * decay
      }
    } else if (ev.type === 'vote') {
      const weight = Number.isFinite(ev.value) ? (ev.value as number) : 1
      authorDelta = 1.5 * weight * decay
      tagDelta = 0.8 * weight * decay
    } else if (ev.type === 'skip') {
      authorDelta = -0.35 * decay
      tagDelta = -0.15 * decay
    }

    const author = ev.author?.trim().toLowerCase()
    if (author && authorDelta !== 0) {
      authors[author] = (authors[author] ?? 0) + authorDelta
    }
    if (ev.tags && tagDelta !== 0) {
      for (const raw of ev.tags) {
        const key = normalizeTag(raw)
        if (key) tags[key] = (tags[key] ?? 0) + tagDelta
      }
    }
  }

  return {
    tags,
    authors,
    seen: new Set(payload.seen || []),
    eventCount: payload.events?.length ?? 0
  }
}
