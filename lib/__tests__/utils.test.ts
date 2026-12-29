// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  getVideoUrl,
  formatRuntime,
  filterAdultContent,
  fetchNetflixContent,
  isBlockedMovieId,
  getLocalStorage,
  setLocalStorage,
} from '../utils'

describe('getVideoUrl', () => {
  it('replaces placeholders for movies', () => {
    expect(getVideoUrl('CinemaOS', '123', 'movie')).toBe('https://cinemaos.in/watch/movie/123')
  })

  it('replaces placeholders for tv with season and episode', () => {
    expect(getVideoUrl('CinemaOS', '123', 'tv', 2, 5)).toBe(
      'https://cinemaos.in/watch/tv/123?season=2&episode=5'
    )
  })

  it('appends the quality hint to URLs that already have a query string', () => {
    expect(getVideoUrl('VidNest', '123', 'movie', undefined, undefined, '1080p')).toBe(
      'https://vidnest.fun/movie/123?server=gama&quality=1080p'
    )
  })

  it('skips the quality hint for auto or missing quality', () => {
    expect(getVideoUrl('VidNest', '123', 'movie', undefined, undefined, 'auto')).toBe(
      'https://vidnest.fun/movie/123?server=gama'
    )
    expect(getVideoUrl('VidNest', '123', 'movie')).toBe(
      'https://vidnest.fun/movie/123?server=gama'
    )
  })

  it('does not add a quality param to bare-path URLs', () => {
    expect(getVideoUrl('vidlink', '123', 'movie', undefined, undefined, '720p')).toBe(
      'https://vidlink.pro/movie/123'
    )
  })

  it('builds the FilmU movie URL', () => {
    expect(getVideoUrl('filmu', '123', 'movie')).toBe('https://embed.filmu.in/movie/123')
  })

  it('builds the VidRift TV URL with autoplay', () => {
    expect(getVideoUrl('vidrift', '123', 'tv', 2, 5)).toBe(
      'https://embed.vidrift.net/embed/tv/123/2/5?autoplay=1'
    )
  })

  it('returns an empty string for an unknown source', () => {
    expect(getVideoUrl('does-not-exist', '123', 'movie')).toBe('')
  })

  it('keeps the MappleTV theme colour encoded and puts quality in the query string', () => {
    const movieUrl = getVideoUrl('MappleTV', '603', 'movie', undefined, undefined, '1080p')
    const tvUrl = getVideoUrl('MappleTV', '1399', 'tv', 1, 2, '720p')

    for (const url of [movieUrl, tvUrl]) {
      expect(url).not.toContain('#')
      expect(url).toContain('theme=%239900ff')
      expect(url).toContain('?') // query string survived
      const parsed = new URL(url)
      expect(parsed.hash).toBe('')
      expect(parsed.searchParams.get('theme')).toBe('#9900ff')
      expect(parsed.searchParams.get('quality')).toBe(movieUrl === url ? '1080p' : '720p')
    }
  })
})

describe('fetchNetflixContent', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('interleaves movies and TV shows and sets media_type without dropping TV', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const isMovie = String(url).includes('discover/movie')
      const results = Array.from({ length: 15 }, (_, index) => ({
        id: isMovie ? 100 + index : 200 + index,
        title: isMovie ? `Movie ${index}` : undefined,
        name: isMovie ? undefined : `Show ${index}`,
        poster_path: '/p.jpg',
        overview: 'safe overview',
        vote_average: 7,
      }))
      return { ok: true, json: async () => ({ page: 1, results }) }
    }))

    const data = await fetchNetflixContent(1)

    expect(data.results).toHaveLength(20)
    expect(data.results[0]).toMatchObject({ id: 100, media_type: 'movie' })
    expect(data.results[1]).toMatchObject({ id: 200, media_type: 'tv' })
    expect(data.results.filter((item: { media_type?: string }) => item.media_type === 'movie')).toHaveLength(10)
    expect(data.results.filter((item: { media_type?: string }) => item.media_type === 'tv')).toHaveLength(10)
  })
})

describe('isBlockedMovieId', () => {
  it('blocks listed movie ids but never TV ids', () => {
    expect(isBlockedMovieId('106862', 'movie')).toBe(true)
    expect(isBlockedMovieId('106862')).toBe(true)
    expect(isBlockedMovieId('106862', 'tv')).toBe(false)
    expect(isBlockedMovieId('123', 'movie')).toBe(false)
    expect(isBlockedMovieId(null, 'movie')).toBe(false)
  })
})

describe('formatRuntime', () => {
  it('formats minutes into hours and minutes', () => {
    expect(formatRuntime(90)).toBe('1h 30m')
    expect(formatRuntime(45)).toBe('0h 45m')
    expect(formatRuntime(135)).toBe('2h 15m')
    expect(formatRuntime(0)).toBe('')
    expect(formatRuntime(-5)).toBe('')
  })
})

describe('filterAdultContent', () => {
  it('filters out adult content by default', () => {
    const items = [
      { id: 1, title: 'Inception', overview: 'a dream heist' },
      { id: 2, title: 'Adult XXX Party', overview: 'fun times' },
    ]
    const filtered = filterAdultContent(items)
    expect(filtered).toHaveLength(1)
    expect(filtered[0].id).toBe(1)
  })

  it('keeps everything when adult content is allowed', () => {
    const items = [{ id: 2, title: 'Adult XXX Party', overview: 'fun times' }]
    expect(filterAdultContent(items, true)).toHaveLength(1)
  })

  it('keeps mainstream titles whose synopsis uses suggestive words', () => {
    // Overviews routinely use suggestive-but-innocent language. "Murder in
    // Mahim" (a crime drama) is "...secrets of desire, greed and despair" and
    // used to be hidden from search because of the word "desire".
    const items = [
      { id: 1, title: 'Documentary', overview: 'an intimate portrait of penguins' },
      { id: 2, name: 'Murder in Mahim', overview: 'they uncover secrets of desire, greed and despair' },
    ]
    expect(filterAdultContent(items)).toHaveLength(2)
  })

  it('still filters explicit keywords in the overview', () => {
    const items = [{ id: 1, title: 'Nothing Suspicious', overview: 'a hardcore porn feature' }]
    expect(filterAdultContent(items)).toHaveLength(0)
  })

  it('matches keywords as whole words, not substrings', () => {
    // These used to be hidden because their titles merely CONTAIN a keyword
    // ("Essex" contains "sex", "Adulthood" contains "adult").
    const innocentTitles = ['Essex Boys', 'Middlesex', 'Adulthood', 'Sussex', 'Unisex Salon', 'Desirable']
    const items = innocentTitles.map((title, i) => ({ id: i + 1, title, overview: '' }))
    expect(filterAdultContent(items)).toHaveLength(innocentTitles.length)
  })

  it('still filters when the keyword appears as a real word', () => {
    const items = [
      { id: 1, title: 'Sex Education', overview: '' },
      { id: 2, title: 'Nothing Suspicious', overview: 'an explicit xxx feature' },
    ]
    expect(filterAdultContent(items)).toHaveLength(0)
  })

  it('never lets an item flagged adult slip through', () => {
    const items = [{ id: 1, title: 'Harmless Title', overview: '', adult: true }]
    expect(filterAdultContent(items)).toHaveLength(0)
  })
})

describe('localStorage helpers', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('round-trips values and returns the default when missing', () => {
    setLocalStorage('test-key', { a: 1 })
    expect(getLocalStorage('test-key', null)).toEqual({ a: 1 })
    expect(getLocalStorage('missing-key', 'fallback')).toBe('fallback')
  })
})
