import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  searchContent: vi.fn(),
  fetchSearchPool: vi.fn(),
}))

vi.mock('../utils', () => ({
  searchContent: mocks.searchContent,
  fetchSearchPool: mocks.fetchSearchPool,
  blockedMovieIds: [],
  filterAdultContent: (items: Array<Record<string, unknown>>, allowAdult = false) =>
    allowAdult ? items : items.filter((item) => !item?.adult),
}))

import { searchWithFallback, MAX_FALLBACK_QUERIES } from '../searchFilter'

describe('searchWithFallback', () => {
  beforeEach(() => {
    mocks.searchContent.mockReset()
    mocks.fetchSearchPool.mockReset()
    mocks.fetchSearchPool.mockResolvedValue([])
  })

  it('uses the cached pool and reports a correction when the raw query has no match', async () => {
    mocks.searchContent.mockResolvedValue({ results: [] })
    mocks.fetchSearchPool.mockResolvedValue([
      { id: 157336, title: 'Interstellar', media_type: 'movie', popularity: 90, poster_path: '/p.jpg' },
    ])

    const result = await searchWithFallback('intersteller')

    expect(result.results.map((r) => r.id)).toEqual([157336])
    expect(result.correction).toBe('Interstellar')
    expect(result.usedFallback).toBe(true)
    expect(mocks.fetchSearchPool).toHaveBeenCalledTimes(1)
    expect(mocks.searchContent.mock.calls.length).toBeLessThanOrEqual(1 + MAX_FALLBACK_QUERIES)
  })

  it('merges results from fallback queries and caps the extra requests', async () => {
    mocks.searchContent.mockImplementation(async (query: string) => {
      if (query === 'inceptoin') return { results: [] }
      if (query === 'incepto') {
        return {
          results: [
            { id: 27205, title: 'Inception', media_type: 'movie', popularity: 80, poster_path: '/i.jpg' },
          ],
        }
      }
      return { results: [] }
    })

    const result = await searchWithFallback('inceptoin')

    expect(result.results.map((r) => r.id)).toEqual([27205])
    expect(result.correction).toBe('Inception')
    expect(mocks.searchContent.mock.calls.length).toBeLessThanOrEqual(1 + MAX_FALLBACK_QUERIES)
  })

  it('does not fetch fallbacks or the pool for a strong match', async () => {
    mocks.searchContent.mockResolvedValue({
      results: [{ id: 438631, title: 'Dune', media_type: 'movie', popularity: 100 }],
    })

    const result = await searchWithFallback('Dune')

    expect(result.results.map((r) => r.id)).toEqual([438631])
    expect(result.usedFallback).toBe(false)
    expect(result.correction).toBeNull()
    expect(mocks.searchContent).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSearchPool).not.toHaveBeenCalled()
  })

  it('sends no extra requests for very short queries', async () => {
    mocks.searchContent.mockResolvedValue({ results: [] })

    const result = await searchWithFallback('ab')

    expect(result.results).toEqual([])
    expect(result.usedFallback).toBe(false)
    expect(mocks.searchContent).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSearchPool).not.toHaveBeenCalled()
  })
})
