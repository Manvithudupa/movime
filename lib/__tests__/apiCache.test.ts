// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { searchContent, fetchContentDetails } from '../utils'

const cacheKeys = () =>
  Object.keys(localStorage).filter((key) => key.startsWith('movime_api_cache_v3'))

describe('API response cache', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('does not persist an empty payload from a failed request', async () => {
    // searchContent swallows its own errors and resolves with { results: [] }.
    // Caching that used to pin a momentary network failure for the whole TTL,
    // leaving the section blank for minutes after the connection recovered.
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('network down')
    }))

    const data = await searchContent('cache-test-failure')

    expect(data).toEqual({ results: [] })
    expect(cacheKeys()).toHaveLength(0)
  })

  it('does not cache a non-OK or TMDB error payload response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 502,
      json: async () => ({ status_code: 34, status_message: 'Resource not found' }),
    })))

    const failed = await searchContent('cache-test-http-error')
    expect(failed).toEqual({ results: [] })
    expect(cacheKeys()).toHaveLength(0)

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: false, error: 'upstream error' }),
    })))

    const errorBody = await searchContent('cache-test-error-body')
    expect(errorBody).toEqual({ results: [] })
    expect(cacheKeys()).toHaveLength(0)
  })

  it('persists a successful response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ results: [{ id: 1, title: 'Something' }] }),
    })))

    const data = await searchContent('cache-test-success')

    expect(data.results).toHaveLength(1)
    expect(cacheKeys().length).toBeGreaterThan(0)
  })

  it('requests recommendations for content details and never caches a failed details request', async () => {
    const fetchMock = vi.fn(async (_url: string) => ({
      ok: true,
      json: async () => ({ id: 603, title: 'Gladiator', recommendations: { results: [] } }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    await fetchContentDetails('603', 'movie')
    expect(String(fetchMock.mock.calls[0][0])).toContain('append_to_response=images,videos,credits,recommendations,keywords')
    expect(String(fetchMock.mock.calls[0][0])).not.toContain('similar')

    localStorage.clear()
    const failedFetch = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: 'server error' }),
    }))
    vi.stubGlobal('fetch', failedFetch)
    const failed = await fetchContentDetails('999999', 'movie')
    expect(failed).toBeNull()
    expect(cacheKeys()).toHaveLength(0)
  })
})
