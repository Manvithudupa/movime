import { describe, it, expect } from 'vitest'
import type { ContinueWatchingItem } from '../store'
import {
  getRealSeasons,
  findSavedEntry,
  findSavedProgressForTarget,
  resolveTargetSeason,
  resolveTargetEpisode,
  getNextEpisodeTarget,
  canPersistProgress,
} from '../watchProgress'

const entry = (overrides: Partial<ContinueWatchingItem> = {}): ContinueWatchingItem => ({
  id: 'cw-1',
  content_id: 1399,
  content_type: 'tv',
  title: 'Game of Thrones',
  poster_path: null,
  backdrop_path: null,
  season_number: 1,
  episode_number: 2,
  episode_title: 'The Kingsroad',
  progress_seconds: 300,
  duration_seconds: 3000,
  progress_percentage: 10,
  is_completed: false,
  updated_at: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

describe('getRealSeasons', () => {
  it('drops specials and sorts seasons numerically', () => {
    const seasons = getRealSeasons([
      { season_number: 0, episode_count: 2 },
      { season_number: 3, episode_count: 10 },
      { season_number: 1, episode_count: 8 },
      { season_number: 2, episode_count: 9 },
    ])
    expect(seasons.map((s) => s.season_number)).toEqual([1, 2, 3])
    expect(getRealSeasons(null)).toEqual([])
  })
})

describe('saved entry lookup', () => {
  it('finds the newest entry for the same id and type', () => {
    const older = entry({ id: 'old', episode_number: 1, updated_at: '2025-01-01T00:00:00.000Z' })
    const newer = entry({ id: 'new', episode_number: 5, updated_at: '2026-01-01T00:00:00.000Z' })
    const other = entry({ content_id: 999, episode_number: 7 })

    const found = findSavedEntry([older, other, newer], 1399, 'tv')
    expect(found?.id).toBe('new')
    expect(findSavedEntry([older], 1399, 'movie')).toBeNull()
  })

  it('only returns saved progress for the exact TV episode', () => {
    const saved = entry({ season_number: 2, episode_number: 3 })
    expect(findSavedProgressForTarget([saved], 1399, 'tv', 2, 3)?.id).toBe('cw-1')
    expect(findSavedProgressForTarget([saved], 1399, 'tv', 2, 4)).toBeNull()
    expect(findSavedProgressForTarget([saved], 1399, 'tv', 1, 3)).toBeNull()

    const movie = entry({ content_id: 603, content_type: 'movie', season_number: null, episode_number: null })
    expect(findSavedProgressForTarget([movie], 603, 'movie')?.content_id).toBe(603)
  })
})

describe('canPersistProgress', () => {
  it('blocks progress saves until auth loading finishes and the saved-entry load succeeds', () => {
    expect(canPersistProgress({ authLoading: true, progressLoadStatus: 'ready' })).toBe(false)
    expect(canPersistProgress({ authLoading: false, progressLoadStatus: 'idle' })).toBe(false)
    expect(canPersistProgress({ authLoading: false, progressLoadStatus: 'loading' })).toBe(false)
    expect(canPersistProgress({ authLoading: false, progressLoadStatus: 'error' })).toBe(false)
    expect(canPersistProgress({ authLoading: false, progressLoadStatus: 'ready' })).toBe(true)
  })
})

describe('resolveTargetSeason', () => {
  const seasons = [
    { season_number: 1, episode_count: 10 },
    { season_number: 2, episode_count: 12 },
    { season_number: 3, episode_count: 8 },
  ]

  it('uses a valid URL season first', () => {
    const saved = entry({ season_number: 2, episode_number: 4 })
    expect(resolveTargetSeason(seasons, 3, saved)).toBe(3)
  })

  it('resumes the saved season when no valid URL season is given', () => {
    const saved = entry({ season_number: 2, episode_number: 4 })
    expect(resolveTargetSeason(seasons, undefined, saved)).toBe(2)
  })

  it('falls back safely when an old renumbered saved season does not exist', () => {
    const oldRenumbered = entry({ season_number: 9, episode_number: 400 })
    expect(resolveTargetSeason(seasons, undefined, oldRenumbered)).toBe(1)
    expect(resolveTargetSeason(seasons, 5, oldRenumbered)).toBe(1)
  })

  it('skips season 0 from the season list', () => {
    expect(
      resolveTargetSeason([{ season_number: 0, episode_count: 1 }, { season_number: 2, episode_count: 4 }], undefined, null)
    ).toBe(2)
  })
})

describe('resolveTargetEpisode', () => {
  const episodes = [
    { episode_number: 1 },
    { episode_number: 2 },
    { episode_number: 3 },
  ]

  it('uses a valid requested episode first', () => {
    expect(
      resolveTargetEpisode({
        episodes,
        selectedSeason: 2,
        seasonFromQuery: 2,
        episodeFromQuery: 3,
        savedEntry: entry({ season_number: 2, episode_number: 1 }),
      })
    ).toBe(3)
  })

  it('resumes the saved episode for the selected season without URL params', () => {
    expect(
      resolveTargetEpisode({
        episodes,
        selectedSeason: 2,
        savedEntry: entry({ season_number: 2, episode_number: 2 }),
      })
    ).toBe(2)
  })

  it('ignores a saved episode from another season', () => {
    expect(
      resolveTargetEpisode({
        episodes,
        selectedSeason: 2,
        savedEntry: entry({ season_number: 1, episode_number: 3 }),
      })
    ).toBe(1)
  })

  it('handles old renumbered values that do not exist in TMDB safely', () => {
    const oldRenumbered = entry({ season_number: 2, episode_number: 400 })
    expect(
      resolveTargetEpisode({
        episodes,
        selectedSeason: 2,
        savedEntry: oldRenumbered,
      })
    ).toBe(1)
    // An invalid requested episode also falls back instead of going out of range.
    expect(
      resolveTargetEpisode({
        episodes,
        selectedSeason: 2,
        seasonFromQuery: 2,
        episodeFromQuery: 999,
        savedEntry: oldRenumbered,
      })
    ).toBe(1)
  })

  it('falls back to episode 1 when season data has no episodes', () => {
    expect(
      resolveTargetEpisode({
        episodes: [],
        selectedSeason: 1,
        savedEntry: entry(),
      })
    ).toBe(1)
  })
})

describe('getNextEpisodeTarget', () => {
  const seasons = [
    { season_number: 1, episode_count: 3 },
    { season_number: 2, episode_count: 2 },
  ]
  const episodes = [{ episode_number: 1 }, { episode_number: 2 }, { episode_number: 3 }]

  it('returns the next episode in the same season', () => {
    expect(
      getNextEpisodeTarget({ seasons, episodes, selectedSeason: 1, selectedEpisode: 2 })
    ).toEqual({ seasonNumber: 1, episodeNumber: 3 })
  })

  it('moves to episode 1 of the next real season after the last episode', () => {
    expect(
      getNextEpisodeTarget({ seasons, episodes, selectedSeason: 1, selectedEpisode: 3 })
    ).toEqual({ seasonNumber: 2, episodeNumber: 1 })
  })

  it('returns null at the end of the last season', () => {
    expect(
      getNextEpisodeTarget({
        seasons,
        episodes: [{ episode_number: 1 }, { episode_number: 2 }],
        selectedSeason: 2,
        selectedEpisode: 2,
      })
    ).toBeNull()
  })

  it('returns null when episodes are not loaded or the episode is unknown', () => {
    expect(
      getNextEpisodeTarget({ seasons, episodes: [], selectedSeason: 1, selectedEpisode: 1 })
    ).toBeNull()
    expect(
      getNextEpisodeTarget({ seasons, episodes, selectedSeason: 1, selectedEpisode: 99 })
    ).toBeNull()
  })
})
