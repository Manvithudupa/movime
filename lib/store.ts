import { create } from 'zustand';
import { getLocalStorage, setLocalStorage } from './utils';
import { findSavedEntry } from './watchProgress';

export interface WatchlistItem {
  id: string | number
  content_id: number
  content_type: 'movie' | 'tv'
  title: string
  poster_path: string | null
  status: string
  added_at: string
  updated_at: string
}

const WATCHLIST_CACHE_TTL = 60 * 1000 // 1 minute before background re-fetch

// localStorage is user-writable and can hold anything, but the stores assume
// arrays. A non-array value used to throw inside the first .map(), and in the
// watchlist fetch the catch block threw again with the same value — leaving
// `isLoading` stuck true, which made every later fetch() a no-op for the rest
// of the session. Always read lists through this guard.
const readLocalList = <T,>(key: string): T[] => {
  const stored = getLocalStorage<unknown>(key, [])
  return Array.isArray(stored) ? (stored as T[]) : []
}

interface WatchlistStore {
  items: WatchlistItem[]
  count: number
  lastFetched: number
  isLoading: boolean
  fetch: (isSignedIn: boolean) => Promise<void>
  add: (item: WatchlistItem) => void
  toggle: (item: WatchlistItem) => void
  remove: (contentId: number, contentType?: 'movie' | 'tv') => void
  updateStatus: (contentId: number, status: string, contentType?: 'movie' | 'tv') => void
  clear: () => void
  isInWatchlist: (contentId: number, contentType?: 'movie' | 'tv') => boolean
}

// TMDB shares its numeric id space between movies and TV, so content_id alone
// is NOT a unique key — a movie and a show can carry the same id. The database
// keys a row on (user_id, content_id, content_type); every matcher mirrors
// that. contentType is optional so legacy callers keep working, but passing it
// is what prevents a same-id movie/TV pair from colliding.
const matchesItem = (
  item: WatchlistItem,
  contentId: number,
  contentType?: 'movie' | 'tv'
): boolean =>
  item.content_id === contentId &&
  (contentType === undefined || item.content_type === contentType)

// Incremented whenever the store is cleared/reset so an in-flight request for
// the previous account can never write its data into the new session.
let watchlistGeneration = 0

const mapLocalWatchlist = (saved: any[]) => saved.map((item: any, i: number) => ({
  id: `local-${i}`,
  content_id: item.id || item.content_id,
  // 'movie' was a blanket default that surfaced type-less TV entries as
  // movies everywhere. Derive it the way the content components do
  // (TMDB uses `title` for movies, `name` for TV).
  content_type:
    item.type || item.content_type || (item.title ? 'movie' : 'tv'),
  title: item.title || '',
  poster_path: item.poster || item.poster_path || null,
  status: item.status || 'plan_to_watch',
  added_at: item.addedAt || item.added_at || new Date().toISOString(),
  updated_at: item.updated_at || new Date().toISOString(),
}))

export const useWatchlistStore = create<WatchlistStore>((set, get) => ({
  items: [],
  count: 0,
  lastFetched: 0,
  isLoading: false,

  fetch: async (isSignedIn: boolean) => {
    const state = get()
    const now = Date.now()

    // If cached data is fresh enough, skip fetch
    if (state.items.length > 0 && now - state.lastFetched < WATCHLIST_CACHE_TTL) {
      return
    }

    // If already loading, don't double-fetch
    if (state.isLoading) return

    const generation = watchlistGeneration
    set({ isLoading: true })

    try {
      if (isSignedIn) {
        const response = await fetch('/api/watchlist')
        if (generation !== watchlistGeneration) return
        if (response.ok) {
          const data = await response.json()
          if (generation !== watchlistGeneration) return
          const items = Array.isArray(data) ? data : []
          set({ items, count: items.length, lastFetched: Date.now(), isLoading: false })
          return
        }
        // Signed-in requests must never fall back to guest localStorage (it
        // can be stale or belong to another person). Session expiry (401/403)
        // or a server error clears the account-scoped list instead.
        set({ items: [], count: 0, lastFetched: 0, isLoading: false })
        return
      }

      const localItems = mapLocalWatchlist(readLocalList<any>('watchLater'))
      if (generation !== watchlistGeneration) return
      set({ items: localItems, count: localItems.length, lastFetched: Date.now(), isLoading: false })
    } catch (error) {
      console.error('Error fetching watchlist:', error)
      if (generation !== watchlistGeneration) return
      if (isSignedIn) {
        set({ items: [], count: 0, lastFetched: 0, isLoading: false })
        return
      }
      const localItems = mapLocalWatchlist(readLocalList<any>('watchLater'))
      set({ items: localItems, count: localItems.length, lastFetched: Date.now(), isLoading: false })
    }
  },

  add: (item) => {
    set((state) => {
      if (state.items.some(i => matchesItem(i, item.content_id, item.content_type))) {
        // Replace the matching entry with the new data
        const newItems = state.items.map(i =>
          matchesItem(i, item.content_id, item.content_type) ? { ...i, ...item } : i
        )
        return { items: newItems, count: newItems.length }
      }
      const newItems = [...state.items, item]
      return { items: newItems, count: newItems.length }
    })
  },

  // Toggle: add if absent, remove if present
  toggle: (item) => {
    set((state) => {
      if (state.items.some(i => matchesItem(i, item.content_id, item.content_type))) {
        const newItems = state.items.filter(
          i => !matchesItem(i, item.content_id, item.content_type)
        )
        return { items: newItems, count: newItems.length }
      }
      const newItems = [...state.items, item]
      return { items: newItems, count: newItems.length }
    })
  },

  remove: (contentId, contentType) => {
    set((state) => {
      const newItems = state.items.filter(i => !matchesItem(i, contentId, contentType))
      return { items: newItems, count: newItems.length }
    })
  },

  updateStatus: (contentId, status, contentType) => {
    set((state) => ({
      items: state.items.map(i =>
        matchesItem(i, contentId, contentType) ? { ...i, status } : i
      ),
    }))
  },

  clear: () => {
    watchlistGeneration++
    set({ items: [], count: 0, lastFetched: 0, isLoading: false })
  },

  isInWatchlist: (contentId, contentType) => {
    return get().items.some(i => matchesItem(i, contentId, contentType))
  },
}))

// ============================================================
// Continue Watching Store
// ============================================================

export interface ContinueWatchingItem {
  id: string | number
  content_id: number
  content_type: 'movie' | 'tv'
  title: string
  poster_path: string | null
  backdrop_path: string | null
  season_number: number | null
  episode_number: number | null
  episode_title: string | null
  progress_seconds: number
  duration_seconds: number
  progress_percentage: number
  is_completed: boolean
  updated_at: string
}

const CONTINUE_WATCHING_CACHE_TTL = 30 * 1000 // 30 seconds cache

// The home row only needs the most recent handful, while the history page
// wants the whole list. Both go through the same endpoint, so the requested
// size travels with the fetch and is remembered for cache decisions.
export const CONTINUE_WATCHING_DEFAULT_LIMIT = 20
export const CONTINUE_WATCHING_HISTORY_LIMIT = 200

export type SavedEntryLoadResult =
  | { status: 'ready'; entry: ContinueWatchingItem | null }
  | { status: 'error' }

interface ContinueWatchingStore {
  items: ContinueWatchingItem[]
  count: number
  lastFetched: number
  lastLimit: number
  isLoading: boolean
  hasLoaded: boolean
  fetch: (isSignedIn: boolean, limit?: number) => Promise<void>
  fetchSavedEntry: (
    isSignedIn: boolean,
    contentId: number,
    contentType: 'movie' | 'tv'
  ) => Promise<SavedEntryLoadResult>
  upsert: (item: Partial<ContinueWatchingItem>, isSignedIn: boolean) => Promise<void>
  remove: (contentId: number, contentType: string, isSignedIn: boolean) => Promise<boolean>
  clear: () => void
  reset: () => void
}

// Tracks the continue-watching request currently on the wire (and how many
// rows it asked for) so a larger request — the history page — can wait for a
// smaller one (the home row) instead of being dropped by the isLoading guard
// and leaving the page with a truncated list.
let continueWatchingInFlight: Promise<void> | null = null
let continueWatchingInFlightLimit = 0
// Guards against stale responses after sign-out / account switch clearing.
let continueWatchingGeneration = 0

export const useContinueWatchingStore = create<ContinueWatchingStore>((set, get) => ({
  items: [],
  count: 0,
  lastFetched: 0,
  lastLimit: 0,
  isLoading: false,
  hasLoaded: false,

  fetch: async (isSignedIn: boolean, limit: number = CONTINUE_WATCHING_DEFAULT_LIMIT) => {
    const state = get()
    const now = Date.now()

    // Skip only when the cache is fresh AND was filled with at least as many
    // rows as this caller asked for — otherwise the home row's 20-item cache
    // would make the history page (larger limit) silently show a truncated list.
    if (
      state.items.length > 0 &&
      now - state.lastFetched < CONTINUE_WATCHING_CACHE_TTL &&
      state.lastLimit >= limit
    ) {
      if (!state.hasLoaded) set({ hasLoaded: true })
      return
    }

    if (continueWatchingInFlight) {
      if (continueWatchingInFlightLimit >= limit) return
      // Wait out the smaller request, then run this one so the fuller result wins.
      await continueWatchingInFlight
    }

    const generation = continueWatchingGeneration
    set({ isLoading: true })

    const request = (async () => {
      try {
        if (isSignedIn) {
          const response = await fetch(`/api/continue-watching?limit=${limit}`)
          if (generation !== continueWatchingGeneration) return
          if (response.ok) {
            const data = await response.json()
            if (generation !== continueWatchingGeneration) return
            const items = Array.isArray(data) ? data : []
            set({ items, count: items.length, lastFetched: Date.now(), lastLimit: limit, isLoading: false, hasLoaded: true })
            return
          }
          // Session expired / unauthorized: never fall through to the guest
          // localStorage list, which may belong to another person.
          if (response.status === 401 || response.status === 403) {
            set({ items: [], count: 0, lastFetched: 0, lastLimit: 0, isLoading: false, hasLoaded: true })
            return
          }
        }

        // Try localStorage fallback (guests only)
        if (generation !== continueWatchingGeneration) return
        const saved = readLocalList<ContinueWatchingItem>('continueWatching')
        set({ items: saved, count: saved.length, lastFetched: Date.now(), lastLimit: limit, isLoading: false, hasLoaded: true })
      } catch (error) {
        console.error('Error fetching continue watching:', error)
        if (generation !== continueWatchingGeneration) return
        if (isSignedIn) {
          set({ items: [], count: 0, lastFetched: 0, lastLimit: 0, isLoading: false, hasLoaded: true })
          return
        }
        const saved = readLocalList<ContinueWatchingItem>('continueWatching')
        set({ items: saved, count: saved.length, lastFetched: Date.now(), lastLimit: limit, isLoading: false, hasLoaded: true })
      }
    })()

    continueWatchingInFlight = request
    continueWatchingInFlightLimit = limit
    try {
      await request
    } finally {
      if (continueWatchingInFlight === request) {
        continueWatchingInFlight = null
        continueWatchingInFlightLimit = 0
      }
    }
  },

  // Load the saved entry for one exact title. The recent-list fetch is capped
  // at 20 rows, so older titles are absent from it and used to look brand new
  // (and get saved back as 0). A failed or unauthorized load is reported as an
  // error so the watch page never treats it as "no saved progress".
  fetchSavedEntry: async (isSignedIn, contentId, contentType) => {
    const generation = continueWatchingGeneration
    if (isSignedIn) {
      try {
        const params = new URLSearchParams({
          content_id: String(contentId),
          content_type: contentType,
        })
        const response = await fetch(`/api/continue-watching?${params.toString()}`)
        if (generation !== continueWatchingGeneration) return { status: 'error' }
        if (!response.ok) return { status: 'error' }
        const data = await response.json()
        if (generation !== continueWatchingGeneration) return { status: 'error' }
        const rows = Array.isArray(data) ? (data as ContinueWatchingItem[]) : []
        return { status: 'ready', entry: findSavedEntry(rows, contentId, contentType) }
      } catch {
        return { status: 'error' }
      }
    }

    const saved = readLocalList<ContinueWatchingItem>('continueWatching')
    if (generation !== continueWatchingGeneration) return { status: 'error' }
    return { status: 'ready', entry: findSavedEntry(saved, contentId, contentType) }
  },

  upsert: async (item, isSignedIn) => {
    const generation = continueWatchingGeneration
    // Optimistic update — one entry per show/movie. Match by content id + type
    // only so switching to another episode updates the same continue-watching
    // card instead of creating a new one.
    const currentItems = get().items
    const existingIndex = currentItems.findIndex(
      i => i.content_id === item.content_id && 
           i.content_type === item.content_type
    )

    // Monotonic guard: opening the same movie/episode must never lower its
    // saved progress or clear a completed entry. A different episode of the
    // same show is allowed to replace the show's single continue-watching row.
    if (existingIndex >= 0) {
      const existing = currentItems[existingIndex]
      const sameTarget =
        item.content_type === 'movie' ||
        (existing.season_number === (item.season_number ?? null) &&
          existing.episode_number === (item.episode_number ?? null))
      if (sameTarget) {
        const existingSeconds = Number(existing.progress_seconds) || 0
        const incomingSeconds = Number(item.progress_seconds) || 0
        const incomingCompleted = Boolean(item.is_completed)
        const lowersProgress = incomingSeconds < existingSeconds
        if (
          (existing.is_completed && !incomingCompleted) ||
          (lowersProgress && (existing.is_completed || !incomingCompleted))
        ) {
          return
        }
      }
    }

    let updatedItems: ContinueWatchingItem[]
    if (existingIndex >= 0) {
      // Update the existing entry and drop any other stale entries for the same
      // show/movie (legacy duplicates from the old per-episode behavior). The
      // sort below re-orders by recency anyway, so position doesn't matter.
      const existingItem = currentItems[existingIndex]
      updatedItems = currentItems.filter(
        (i) => !(i.content_id === item.content_id && i.content_type === item.content_type)
      )
      updatedItems.unshift({
        ...existingItem,
        ...item,
        updated_at: new Date().toISOString(),
      } as ContinueWatchingItem)
    } else {
      const newItem: ContinueWatchingItem = {
        id: `local-${Date.now()}`,
        content_id: item.content_id!,
        content_type: item.content_type as 'movie' | 'tv',
        title: item.title || '',
        poster_path: item.poster_path || null,
        backdrop_path: item.backdrop_path || null,
        season_number: item.season_number || null,
        episode_number: item.episode_number || null,
        episode_title: item.episode_title || null,
        progress_seconds: item.progress_seconds || 0,
        duration_seconds: item.duration_seconds || 0,
        progress_percentage: item.progress_percentage || 0,
        is_completed: item.is_completed || false,
        updated_at: new Date().toISOString(),
      }
      updatedItems = [newItem, ...currentItems]
    }

    // Sort by updated_at descending
    updatedItems.sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())

    set({ items: updatedItems, count: updatedItems.length })

    // Save to localStorage as fallback
    setLocalStorage('continueWatching', updatedItems)

    // Try to sync with server (skip for guests — localStorage is their store)
    if (!isSignedIn) return
    try {
      const response = await fetch('/api/continue-watching', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      })
      if (generation !== continueWatchingGeneration) return
      if (response.ok) {
        const result = await response.json()
        if (generation !== continueWatchingGeneration) return
        if (result.item) {
          // Replace optimistic entry with server response — one entry per show/movie
          const syncedItems = get().items.map(i => 
            i.content_id === result.item.content_id && 
            i.content_type === result.item.content_type
              ? { ...result.item, id: result.item.id }
              : i
          )
          set({ items: syncedItems, count: syncedItems.length })
          // Keep localStorage mirror in sync with the server response
          setLocalStorage('continueWatching', syncedItems)
        }
      }
    } catch (error) {
      // Silently fail - localStorage fallback is available
      console.error('Error syncing continue watching:', error)
    }
  },

  remove: async (contentId, contentType, isSignedIn) => {
    const generation = continueWatchingGeneration
    const removed = get().items.filter(
      i => i.content_id === contentId && i.content_type === contentType
    )
    const newItems = get().items.filter(
      i => !(i.content_id === contentId && i.content_type === contentType)
    )
    set({ items: newItems, count: newItems.length })
    // Persist to localStorage too — otherwise guests (who skip the server
    // DELETE below) would see dismissed items reappear after a page reload.
    setLocalStorage('continueWatching', newItems)

    // Skip server sync for guests — localStorage is their store
    if (!isSignedIn) return true

    // There is one row per title, so delete by content id + type only.
    const params = new URLSearchParams({ content_id: String(contentId), content_type: contentType })

    const restoreRemoved = () => {
      if (generation !== continueWatchingGeneration) return
      const current = get().items
      const restored = [
        ...current,
        ...removed.filter(
          r => !current.some(
            i => i.content_id === r.content_id && i.content_type === r.content_type
          )
        ),
      ].sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
      set({ items: restored, count: restored.length })
      setLocalStorage('continueWatching', restored)
    }

    try {
      const response = await fetch(`/api/continue-watching?${params}`, { method: 'DELETE' })
      if (!response.ok) {
        restoreRemoved()
        return false
      }
      return true
    } catch (error) {
      console.error('Error removing continue watching:', error)
      restoreRemoved()
      return false
    }
  },

  clear: () => {
    continueWatchingGeneration++
    continueWatchingInFlight = null
    continueWatchingInFlightLimit = 0
    set({ items: [], count: 0, lastFetched: 0, lastLimit: 0, isLoading: false, hasLoaded: false })
    setLocalStorage('continueWatching', [])
  },

  // Clear in-memory state only. Used when a guest signs in: the guest's
  // localStorage list stays intact, while the signed-in fetch loads the
  // account's own list instead of reusing cached guest items.
  reset: () => {
    continueWatchingGeneration++
    continueWatchingInFlight = null
    continueWatchingInFlightLimit = 0
    set({ items: [], count: 0, lastFetched: 0, lastLimit: 0, isLoading: false, hasLoaded: false })
  },
}))
