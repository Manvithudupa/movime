// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  useWatchlistStore,
  useContinueWatchingStore,
  CONTINUE_WATCHING_DEFAULT_LIMIT,
  CONTINUE_WATCHING_HISTORY_LIMIT,
  type ContinueWatchingItem,
} from '../store'

function watchlistItem(overrides: Record<string, any> = {}) {
  return {
    id: 1,
    content_id: 1,
    content_type: 'movie' as const,
    title: 'Inception',
    poster_path: null,
    status: 'plan_to_watch',
    added_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  }
}

describe('watchlist store', () => {
  beforeEach(() => {
    useWatchlistStore.getState().clear()
    localStorage.clear()
  })

  it('adds and removes items', () => {
    const { add } = useWatchlistStore.getState()
    add(watchlistItem())
    expect(useWatchlistStore.getState().count).toBe(1)
    useWatchlistStore.getState().remove(1)
    expect(useWatchlistStore.getState().count).toBe(0)
  })

  it('add on an existing item replaces it (upsert)', () => {
    const { add } = useWatchlistStore.getState()
    add(watchlistItem())
    add(watchlistItem({ status: 'watching' }))
    expect(useWatchlistStore.getState().count).toBe(1)
    expect(useWatchlistStore.getState().items[0].status).toBe('watching')
  })

  it('toggle removes an existing item and adds if absent', () => {
    const { toggle } = useWatchlistStore.getState()
    toggle(watchlistItem())
    expect(useWatchlistStore.getState().count).toBe(1)
    toggle(watchlistItem())
    expect(useWatchlistStore.getState().count).toBe(0)
    toggle(watchlistItem())
    expect(useWatchlistStore.getState().count).toBe(1)
  })

  it('updates status', () => {
    const { add, updateStatus } = useWatchlistStore.getState()
    add(watchlistItem())
    updateStatus(1, 'watching')
    expect(useWatchlistStore.getState().items[0].status).toBe('watching')
  })

  it('treats a movie and a TV show sharing the same TMDB id as distinct entries', () => {
    const { add } = useWatchlistStore.getState()
    // TMDB reuses its numeric id space across media types, so this pair must
    // not collide the way the old content_id-only matcher made them.
    add(watchlistItem({ id: 7, content_id: 7, content_type: 'movie', title: 'Same Id Movie' }))
    add(watchlistItem({ id: 8, content_id: 7, content_type: 'tv', title: 'Same Id Show' }))

    expect(useWatchlistStore.getState().count).toBe(2)
    expect(useWatchlistStore.getState().isInWatchlist(7, 'movie')).toBe(true)
    expect(useWatchlistStore.getState().isInWatchlist(7, 'tv')).toBe(true)

    // Status updates and removals stay scoped to one type.
    useWatchlistStore.getState().updateStatus(7, 'watching', 'tv')
    const movie = useWatchlistStore.getState().items.find((i) => i.content_type === 'movie')
    const show = useWatchlistStore.getState().items.find((i) => i.content_type === 'tv')
    expect(movie?.status).toBe('plan_to_watch')
    expect(show?.status).toBe('watching')

    useWatchlistStore.getState().remove(7, 'movie')
    const remaining = useWatchlistStore.getState().items
    expect(remaining).toHaveLength(1)
    expect(remaining[0].content_type).toBe('tv')
  })

  it('recovers when the cached list is not an array', async () => {
    // A non-array value used to throw inside .map(), and the catch block threw
    // again with the same value — leaving isLoading stuck true, which made
    // every later fetch() a silent no-op for the rest of the session.
    localStorage.setItem('watchLater', JSON.stringify({ not: 'an array' }))

    await useWatchlistStore.getState().fetch(false)
    await useWatchlistStore.getState().fetch(false)

    expect(useWatchlistStore.getState().isLoading).toBe(false)
    expect(useWatchlistStore.getState().items).toEqual([])
    expect(useWatchlistStore.getState().count).toBe(0)
  })
})

describe('continue watching store', () => {
  beforeEach(() => {
    useContinueWatchingStore.getState().clear()
    localStorage.clear()
  })

  it('keeps a single entry per show and merges episode progress', async () => {
    const { upsert } = useContinueWatchingStore.getState()
    const base: Partial<ContinueWatchingItem> = {
      content_id: 1,
      content_type: 'tv',
      title: 'Some Show',
      poster_path: null,
      backdrop_path: null,
      season_number: 1,
      episode_number: 1,
      episode_title: 'Pilot',
      progress_seconds: 0,
      duration_seconds: 2700,
      progress_percentage: 0,
      is_completed: false,
    }

    await upsert(base, false)
    expect(useContinueWatchingStore.getState().items).toHaveLength(1)

    // Switching episodes updates the same row instead of creating a duplicate.
    await upsert(
      { ...base, episode_number: 2, episode_title: 'Second', progress_seconds: 300, progress_percentage: 11 },
      false
    )
    const items = useContinueWatchingStore.getState().items
    expect(items).toHaveLength(1)
    expect(items[0].episode_number).toBe(2)
    expect(items[0].episode_title).toBe('Second')
    expect(items[0].progress_percentage).toBe(11)

    // Persisted to localStorage for guests.
    expect(localStorage.getItem('continueWatching')).not.toBeNull()
  })

  it('refetches when a caller asks for more rows than the cache holds', async () => {
    const rows = [
      { id: 1, content_id: 1, content_type: 'movie', title: 'A' },
      { id: 2, content_id: 2, content_type: 'movie', title: 'B' },
    ]
    // Return only as many rows as the caller asked for, like the API does.
    const fetchMock = vi.fn(async (url: string) => ({
      ok: true,
      json: async () => rows.slice(0, url.includes(`limit=${CONTINUE_WATCHING_HISTORY_LIMIT}`) ? 2 : 1),
    }))
    vi.stubGlobal('fetch', fetchMock)

    // The home row asks for the small window.
    await useContinueWatchingStore.getState().fetch(true)
    expect(fetchMock.mock.calls[0][0]).toContain(`limit=${CONTINUE_WATCHING_DEFAULT_LIMIT}`)
    expect(useContinueWatchingStore.getState().items).toHaveLength(1)

    // A fresh cache for the same window is reused.
    await useContinueWatchingStore.getState().fetch(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // The history page asks for everything — a bigger limit must refetch
    // instead of being served the truncated cache.
    await useContinueWatchingStore.getState().fetch(true, CONTINUE_WATCHING_HISTORY_LIMIT)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toContain(`limit=${CONTINUE_WATCHING_HISTORY_LIMIT}`)
    expect(useContinueWatchingStore.getState().items).toHaveLength(2)

    // ...and the smaller caller is satisfied by the fuller cache.
    await useContinueWatchingStore.getState().fetch(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    vi.unstubAllGlobals()
  })

  it('never lowers progress or clears completion when reopening the same movie', async () => {
    const { upsert } = useContinueWatchingStore.getState()
    const movie: Partial<ContinueWatchingItem> = {
      content_id: 603,
      content_type: 'movie',
      title: 'Gladiator',
      progress_seconds: 500,
      duration_seconds: 1000,
      progress_percentage: 50,
      is_completed: false,
    }

    await upsert(movie, false)
    await upsert({ ...movie, progress_seconds: 10, progress_percentage: 1 }, false)
    expect(useContinueWatchingStore.getState().items[0].progress_seconds).toBe(500)

    await upsert({ ...movie, progress_seconds: 1000, progress_percentage: 100, is_completed: true }, false)
    await upsert({ ...movie, progress_seconds: 0, progress_percentage: 0, is_completed: false }, false)
    const saved = useContinueWatchingStore.getState().items[0]
    expect(saved.progress_seconds).toBe(1000)
    expect(saved.is_completed).toBe(true)
  })

  it('never lowers progress for the same TV episode but allows moving to a new episode', async () => {
    const { upsert } = useContinueWatchingStore.getState()
    const show: Partial<ContinueWatchingItem> = {
      content_id: 1399,
      content_type: 'tv',
      title: 'Game of Thrones',
      season_number: 1,
      episode_number: 1,
      episode_title: 'Winter Is Coming',
      progress_seconds: 600,
      duration_seconds: 3000,
      progress_percentage: 20,
      is_completed: false,
    }

    await upsert(show, false)
    await upsert({ ...show, progress_seconds: 5, progress_percentage: 0 }, false)
    expect(useContinueWatchingStore.getState().items[0].progress_seconds).toBe(600)

    await upsert(
      { ...show, episode_number: 2, episode_title: 'The Kingsroad', progress_seconds: 0, progress_percentage: 0 },
      false
    )
    const moved = useContinueWatchingStore.getState().items[0]
    expect(moved.episode_number).toBe(2)
    expect(moved.progress_seconds).toBe(0)
  })

  it('marks hasLoaded after a guest fetch and recovers from a non-array cache', async () => {
    expect(useContinueWatchingStore.getState().hasLoaded).toBe(false)
    localStorage.setItem('continueWatching', JSON.stringify({ not: 'an array' }))

    await useContinueWatchingStore.getState().fetch(false)

    expect(useContinueWatchingStore.getState().hasLoaded).toBe(true)
    expect(useContinueWatchingStore.getState().items).toEqual([])
  })

  it('clears signed-in continue watching on 401 instead of falling back to guest data', async () => {
    localStorage.setItem(
      'continueWatching',
      JSON.stringify([{ content_id: 1, content_type: 'movie', title: 'Guest Entry', progress_seconds: 50 }])
    )
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: 'Session expired' }),
    })))

    try {
      await useContinueWatchingStore.getState().fetch(true)
      expect(useContinueWatchingStore.getState().items).toEqual([])
      expect(useContinueWatchingStore.getState().hasLoaded).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('removes a title by content_id and content_type and sends no episode params', async () => {
    const fetchMock = vi.fn(async (_url: string) => ({ ok: true, status: 200, json: async () => ({ success: true }) }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      await useContinueWatchingStore.getState().upsert(
        {
          content_id: 1399,
          content_type: 'tv',
          title: 'Game of Thrones',
          season_number: 1,
          episode_number: 2,
          progress_seconds: 60,
          duration_seconds: 3000,
          progress_percentage: 2,
          is_completed: false,
        },
        false
      )

      const removed = await useContinueWatchingStore.getState().remove(1399, 'tv', true)
      expect(removed).toBe(true)
      expect(useContinueWatchingStore.getState().items).toEqual([])

      const url = String(fetchMock.mock.calls[0][0])
      expect(url).toContain('content_id=1399')
      expect(url).toContain('content_type=tv')
      expect(url).not.toContain('season_number')
      expect(url).not.toContain('episode_number')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('restores the item and reports failure when the server delete fails', async () => {
    const failures = [
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'fail' }) })),
      vi.fn(async () => {
        throw new Error('network down')
      }),
    ]

    for (const fetchMock of failures) {
      useContinueWatchingStore.getState().clear()
      localStorage.clear()
      vi.stubGlobal('fetch', fetchMock)
      try {
        await useContinueWatchingStore.getState().upsert(
          {
            content_id: 550,
            content_type: 'movie',
            title: 'Fight Club',
            progress_seconds: 100,
            duration_seconds: 1000,
            progress_percentage: 10,
            is_completed: false,
          },
          false
        )

        const removed = await useContinueWatchingStore.getState().remove(550, 'movie', true)
        expect(removed).toBe(false)
        const items = useContinueWatchingStore.getState().items
        expect(items).toHaveLength(1)
        expect(items[0].content_id).toBe(550)
        expect(localStorage.getItem('continueWatching')).toContain('Fight Club')
      } finally {
        vi.unstubAllGlobals()
      }
    }
  })

  it('loads the saved entry for the exact title instead of relying on the recent list', async () => {
    const savedRow = {
      id: 'row-old',
      content_id: 550,
      content_type: 'movie',
      title: 'Fight Club',
      poster_path: null,
      backdrop_path: null,
      season_number: null,
      episode_number: null,
      episode_title: null,
      progress_seconds: 900,
      duration_seconds: 1000,
      progress_percentage: 90,
      is_completed: false,
      updated_at: '2025-01-01T00:00:00.000Z',
    }
    const fetchMock = vi.fn(async (_url: string) => ({
      ok: true,
      status: 200,
      json: async () => [savedRow],
    }))
    vi.stubGlobal('fetch', fetchMock)

    try {
      const result = await useContinueWatchingStore.getState().fetchSavedEntry(true, 550, 'movie')
      const url = String(fetchMock.mock.calls[0][0])
      expect(url).toContain('content_id=550')
      expect(url).toContain('content_type=movie')
      expect(result.status).toBe('ready')
      if (result.status === 'ready') {
        expect(result.entry?.progress_seconds).toBe(900)
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('treats a failed or 401 saved-entry load as an error, never as empty progress', async () => {
    for (const status of [401, 500]) {
      vi.stubGlobal('fetch', vi.fn(async () => ({
        ok: false,
        status,
        json: async () => ({ error: 'Session expired' }),
      })))
      try {
        const result = await useContinueWatchingStore.getState().fetchSavedEntry(true, 550, 'movie')
        expect(result.status).toBe('error')
      } finally {
        vi.unstubAllGlobals()
      }
    }

    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('network down')
    }))
    try {
      const result = await useContinueWatchingStore.getState().fetchSavedEntry(true, 550, 'movie')
      expect(result.status).toBe('error')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('loads a guest saved entry from localStorage', async () => {
    localStorage.setItem(
      'continueWatching',
      JSON.stringify([
        {
          id: 'guest-1',
          content_id: 550,
          content_type: 'movie',
          title: 'Fight Club',
          poster_path: null,
          backdrop_path: null,
          season_number: null,
          episode_number: null,
          episode_title: null,
          progress_seconds: 420,
          duration_seconds: 1000,
          progress_percentage: 42,
          is_completed: false,
          updated_at: '2026-01-01T00:00:00.000Z',
        },
      ])
    )

    const result = await useContinueWatchingStore.getState().fetchSavedEntry(false, 550, 'movie')
    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.entry?.progress_seconds).toBe(420)
    }
  })

  it('ignores an in-flight saved-entry load after the user changes', async () => {
    let resolveResponse: (value: { ok: boolean; status: number; json: () => Promise<unknown[]> }) => void = () => {}
    const pending = new Promise<{ ok: boolean; status: number; json: () => Promise<unknown[]> }>((resolve) => {
      resolveResponse = resolve
    })
    const fetchMock = vi.fn(() => pending)
    vi.stubGlobal('fetch', fetchMock)

    try {
      const request = useContinueWatchingStore.getState().fetchSavedEntry(true, 550, 'movie')
      await Promise.resolve()
      expect(fetchMock).toHaveBeenCalledTimes(1)

      useContinueWatchingStore.getState().reset()
      resolveResponse({
        ok: true,
        status: 200,
        json: async () => [{ content_id: 550, content_type: 'movie', progress_seconds: 900 }],
      })

      const result = await request
      expect(result.status).toBe('error')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('ignores an in-flight signed-in response after the session is cleared', async () => {
    let resolveResponse: (value: { ok: boolean; json: () => Promise<unknown[]> }) => void = () => {}
    const pending = new Promise<{ ok: boolean; json: () => Promise<unknown[]> }>((resolve) => {
      resolveResponse = resolve
    })
    const fetchMock = vi.fn(() => pending)
    vi.stubGlobal('fetch', fetchMock)

    try {
      const request = useContinueWatchingStore.getState().fetch(true)
      await Promise.resolve()
      expect(fetchMock).toHaveBeenCalledTimes(1)

      // Simulate sign-out / account change clearing the store while in flight.
      useContinueWatchingStore.getState().clear()
      resolveResponse({
        ok: true,
        json: async () => [{ content_id: 1, content_type: 'movie', title: 'Old Account Entry' }],
      })
      await request

      expect(useContinueWatchingStore.getState().items).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
