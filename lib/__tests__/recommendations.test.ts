import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchDiscoverSimilar: vi.fn(),
}))

vi.mock('../utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils')>()
  return {
    ...actual,
    fetchDiscoverSimilar: mocks.fetchDiscoverSimilar,
  }
})

import { rankRecommendations, loadRecommendations } from '../recommendations'
import type { RecommendationCandidate } from '../recommendations'

const movieSeed = {
  id: 603,
  title: 'Gladiator',
  media_type: 'movie',
  genres: [{ id: 28, name: 'Action' }],
  original_language: 'en',
  recommendations: { results: [] as RecommendationCandidate[] },
}

describe('rankRecommendations', () => {
  it('blocks listed movie ids but keeps TV candidates with the same id', () => {
    const candidates = [
      { id: 106862, title: 'Blocked Movie', media_type: 'movie', genre_ids: [28], original_language: 'en', poster_path: '/b.jpg' },
      { id: 106862, name: 'Blocked Show', media_type: 'tv', genre_ids: [28], original_language: 'en', poster_path: '/t.jpg' },
    ]
    const ranked = rankRecommendations(movieSeed, 'movie', candidates)
    expect(ranked).toHaveLength(1)
    expect(ranked[0].media_type).toBe('tv')
  })

  it('removes the current title, blocked, adult and posterless items and ranks genre/language', () => {
    const candidates = [
      { id: 603, title: 'Some Other Cut', media_type: 'movie', genre_ids: [28], original_language: 'en', poster_path: '/x.jpg' },
      { id: 106862, title: 'Blocked Movie', media_type: 'movie', genre_ids: [28], original_language: 'en', poster_path: '/b.jpg' },
      { id: 4, title: 'Adult XXX Party', media_type: 'movie', genre_ids: [28], original_language: 'en', poster_path: '/a.jpg' },
      { id: 5, title: 'No Poster', media_type: 'movie', genre_ids: [28], original_language: 'en' },
      { id: 1, title: 'Same Genre Lang', media_type: 'movie', genre_ids: [28], original_language: 'en', poster_path: '/1.jpg', popularity: 100 },
      { id: 2, title: 'Same Genre Only', media_type: 'movie', genre_ids: [28], original_language: 'fr', poster_path: '/2.jpg', popularity: 50 },
      { id: 3, title: 'Same Lang Only', media_type: 'movie', genre_ids: [35], original_language: 'en', poster_path: '/3.jpg', popularity: 60 },
    ]

    const ranked = rankRecommendations(movieSeed, 'movie', candidates)

    expect(ranked.map((r) => r.id)).toEqual([1, 3, 2])
    expect(ranked.every((r) => r.media_type === 'movie')).toBe(true)
  })

  it('keeps anime recommendations anime and preserves each card media_type', () => {
    const animeSeed = {
      id: 1,
      name: 'Demon Slayer',
      media_type: 'tv',
      genres: [{ id: 16, name: 'Animation' }],
      original_language: 'ja',
      origin_country: ['JP'],
      recommendations: { results: [] as RecommendationCandidate[] },
    }

    const candidates = [
      { id: 10, name: 'Anime TV', media_type: 'tv', genre_ids: [16], original_language: 'ja', poster_path: '/10.jpg', popularity: 10 },
      { id: 11, name: 'Anime Movie', media_type: 'movie', genre_ids: [16], origin_country: ['JP'], poster_path: '/11.jpg', popularity: 10 },
      { id: 12, name: 'Western Cartoon', media_type: 'movie', genre_ids: [16], original_language: 'en', origin_country: ['US'], poster_path: '/12.jpg', popularity: 100 },
      { id: 13, name: 'Live Action', media_type: 'tv', genre_ids: [18], original_language: 'ja', poster_path: '/13.jpg', popularity: 100 },
    ]

    const ranked = rankRecommendations(animeSeed, 'tv', candidates)

    expect(ranked.map((r) => r.id).sort((a, b) => Number(a) - Number(b))).toEqual([10, 11])
    expect(ranked.find((r) => r.id === 10)?.media_type).toBe('tv')
    expect(ranked.find((r) => r.id === 11)?.media_type).toBe('movie')
  })
})

describe('loadRecommendations', () => {
  beforeEach(() => {
    mocks.fetchDiscoverSimilar.mockReset()
  })

  it('uses TMDB recommendations when useful items remain', async () => {
    const seed = {
      ...movieSeed,
      recommendations: {
        results: [
          { id: 1, title: 'Action Pick', media_type: 'movie', genre_ids: [28], original_language: 'en', poster_path: '/1.jpg' },
        ],
      },
    }

    const result = await loadRecommendations(seed, 'movie')

    expect(result.map((r) => r.id)).toEqual([1])
    expect(mocks.fetchDiscoverSimilar).not.toHaveBeenCalled()
  })

  it('falls back to discover with the same genres and language when recommendations are empty', async () => {
    mocks.fetchDiscoverSimilar.mockResolvedValue({
      results: [
        { id: 20, title: 'Discover Action', media_type: 'movie', genre_ids: [28], original_language: 'en', poster_path: '/20.jpg', popularity: 5 },
        { id: 21, title: 'Unrelated', media_type: 'movie', genre_ids: [35], original_language: 'fr', poster_path: '/21.jpg', popularity: 50 },
      ],
    })

    const result = await loadRecommendations(movieSeed, 'movie')

    expect(mocks.fetchDiscoverSimilar).toHaveBeenCalledWith('movie', [28], 'en')
    expect(result.map((r) => r.id)).toEqual([20, 21])
  })

  it('does not call discover when there are no genres to match', async () => {
    const seed = { ...movieSeed, genres: [], genre_ids: [] }
    const result = await loadRecommendations(seed, 'movie')

    expect(result).toEqual([])
    expect(mocks.fetchDiscoverSimilar).not.toHaveBeenCalled()
  })
})
