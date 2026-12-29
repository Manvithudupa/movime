import { describe, it, expect } from 'vitest'
import {
  filterRankSearchResults,
  searchRelevanceScore,
  normalizeSearchText,
  minimumRelevanceScore,
  stripInternalScores,
  DIRECT_MATCH_SCORE,
  damerauLevenshtein,
  fuzzyTitleSimilarity,
  compactSearchText,
  buildFallbackQueries,
  findSearchCorrection,
  hasStrongMatch,
  MAX_FALLBACK_QUERIES,
} from '../searchFilter'

// Minimal TMDB multi-search result shape.
const item = (over: Record<string, unknown>) => ({
  id: 1,
  media_type: 'movie',
  title: '',
  overview: 'a harmless description',
  popularity: 10,
  ...over,
})

const ids = (rows: { id: number }[]) => rows.map((r) => r.id).sort((a, b) => a - b)

describe('searchRelevanceScore', () => {
  it('ranks exact, prefix, word-prefix and contains matches in order', () => {
    const query = 'dune'
    expect(searchRelevanceScore(query, 'Dune')).toBe(1.0)
    expect(searchRelevanceScore(query, 'Dune: Part Two')).toBe(0.92)
    expect(searchRelevanceScore(query, 'The Dune Story')).toBe(0.86)
    expect(searchRelevanceScore(query, 'A Dune Abridged Cut')).toBe(0.86)
    expect(searchRelevanceScore(query, '')).toBe(0)
  })

  it('ignores punctuation and casing when comparing', () => {
    expect(normalizeSearchText('  Spider-Man:  No Way Home ')).toBe('spider man no way home')
    expect(searchRelevanceScore('spider man', 'Spider-Man')).toBe(1.0)
  })

  it('demands a tighter match for short queries', () => {
    expect(minimumRelevanceScore('dune')).toBe(0.86)
    expect(minimumRelevanceScore('dune 2')).toBe(0.6)
    expect(minimumRelevanceScore('dune part two')).toBe(0.5)
  })
})

describe('typo tolerance', () => {
  it('counts a transposition as one edit', () => {
    expect(damerauLevenshtein('inceptoin', 'inception')).toBe(1)
    expect(damerauLevenshtein('avengres', 'avengers')).toBe(1)
    expect(damerauLevenshtein('鬼滅の刃', '鬼滅の刃')).toBe(0)
  })

  it('compares compact text and word windows', () => {
    expect(fuzzyTitleSimilarity('spiderman', 'Spider-Man')).toBe(1)
    expect(fuzzyTitleSimilarity('the dark nigth', 'The Dark Knight')).toBeGreaterThanOrEqual(0.8)
    expect(fuzzyTitleSimilarity('demon slyer', 'Demon Slayer: Kimetsu no Yaiba')).toBeGreaterThanOrEqual(0.8)
    expect(compactSearchText('Spider-Man: No Way Home')).toBe('spidermannowayhome')
  })

  it('finds every required misspelling', () => {
    const cases: Array<[string, string]> = [
      ['intersteller', 'Interstellar'],
      ['inceptoin', 'Inception'],
      ['avengres', 'The Avengers'],
      ['spiderman', 'Spider-Man'],
      ['the dark nigth', 'The Dark Knight'],
      ['demon slyer', 'Demon Slayer: Kimetsu no Yaiba'],
    ]

    for (const [query, title] of cases) {
      const score = searchRelevanceScore(query, title)
      expect(score, `${query} -> ${title}`).toBeGreaterThanOrEqual(minimumRelevanceScore(query))
      const ranked = filterRankSearchResults([item({ id: 1, title })], query)
      expect(ranked, `${query} -> ${title}`).toHaveLength(1)
    }
  })
})

describe('Unicode-aware search', () => {
  it('keeps Japanese and Hindi characters instead of stripping them', () => {
    expect(normalizeSearchText('鬼滅の刃：無限列車編')).toBe('鬼滅の刃 無限列車編')
    expect(normalizeSearchText('नमस्ते दुनिया!')).toBe('नमस्ते दुनिया')
  })

  it('finds Japanese and Hindi titles', () => {
    const japanese = filterRankSearchResults(
      [item({ id: 1, media_type: 'tv', title: undefined, name: '鬼滅の刃' })],
      '鬼滅の刃'
    )
    expect(ids(japanese)).toEqual([1])

    const hindi = filterRankSearchResults(
      [item({ id: 2, media_type: 'movie', title: 'नमस्ते दुनिया' })],
      'नमस्ते'
    )
    expect(ids(hindi)).toEqual([2])
  })
})

describe('filterRankSearchResults', () => {
  it('blocks listed movie ids but keeps TV shows with the same id', () => {
    const results = [
      item({ id: 106862, media_type: 'movie', title: 'Blocked Movie' }),
      item({ id: 106862, media_type: 'tv', title: undefined, name: 'Blocked Movie' }),
    ]
    const ranked = filterRankSearchResults(results, 'blocked movie')
    expect(ranked).toHaveLength(1)
    expect(ranked[0].media_type).toBe('tv')
  })

  it('keeps a directly named older title (Hilda Hurricane regression)', () => {
    const results = [
      item({
        id: 72351,
        media_type: 'tv',
        title: undefined,
        name: 'Hilda Hurricane',
        first_air_date: '1998-05-27',
        overview: 'a young model becomes the city celebrity',
        popularity: 0.6,
      }),
    ]

    const ranked = filterRankSearchResults(results, 'hilda hurricane')

    expect(ids(ranked)).toEqual([72351])
    expect(ranked[0].__rel).toBe(1.0)
  })

  it('does not apply a year cutoff (Spider-Man 2002 stays visible)', () => {
    const results = [
      item({
        id: 557,
        title: 'Spider-Man',
        release_date: '2002-05-01',
        popularity: 80,
      }),
    ]

    const ranked = filterRankSearchResults(results, 'spiderman')

    expect(ids(ranked)).toEqual([557])
    expect(ranked[0].__rel).toBe(1.0)
  })

  it('keeps older loose matches instead of hiding them by release year', () => {
    const old = item({ id: 1, title: 'Internal Stellar', release_date: '1998-01-01' })
    const modern = item({ id: 2, title: 'Internal Stellar', release_date: '2014-01-01' })

    expect(filterRankSearchResults([old], 'interstellar')).toHaveLength(1)
    expect(ids(filterRankSearchResults([modern], 'interstellar'))).toEqual([2])
  })

  it('keeps a directly named title even when its release date is old', () => {
    const results = [
      item({ id: 1, title: 'Old Classic', release_date: '1994-01-01' }),
    ]
    expect(ids(filterRankSearchResults(results, 'old classic'))).toEqual([1])
  })

  it('only keeps watchable, non-blocked titles', () => {
    const results = [
      item({ id: 1, title: 'Dune' }),
      item({ id: 106862, title: 'Blocked Movie' }),
      item({ id: 3, media_type: 'person', name: 'Dune' }),
      item({ id: 4, title: 'Dune XXX' }),
    ]

    const ranked = filterRankSearchResults(results, 'dune')

    expect(ids(ranked)).toEqual([1])
  })

  it('keeps adult content when the query explicitly asks for it', () => {
    const results = [
      item({ id: 1, title: 'Sex Tape' }),
      item({ id: 2, title: 'Dune' }),
    ]

    const ranked = filterRankSearchResults(results, 'sex tape')

    expect(ids(ranked)).toEqual([1])
  })

  it('hides reality shows the query only loosely matches', () => {
    const results = [
      item({ id: 1, title: 'Inter stellar reality', genre_ids: [10764] }),
      item({ id: 2, title: 'Interstellar' }),
    ]

    // Both are typo matches (not direct matches), so the reality filter applies.
    expect(ids(filterRankSearchResults(results, 'intersteller'))).toEqual([2])
  })

  it('keeps reality shows when the query explicitly asks for reality', () => {
    const results = [item({ id: 1, title: 'Reality Interstellar', genre_ids: [10764] })]

    expect(ids(filterRankSearchResults(results, 'reality interstellar'))).toEqual([1])
  })

  it('keeps a reality show the user named directly', () => {
    const results = [
      item({ id: 1, title: 'Reality Show Dune', genre_ids: [10764] }),
      item({ id: 2, title: 'Dune' }),
    ]

    // "Dune" is a whole word in the reality title, so it is a direct match and
    // the catalogue-quality filter must not hide it.
    expect(ids(filterRankSearchResults(results, 'dune'))).toEqual([1, 2])
  })

  it('keeps a direct match even when a short query threshold would drop it', () => {
    const results = [item({ id: 1, title: 'Mahim', release_date: '2024-05-10' })]
    expect(ids(filterRankSearchResults(results, 'him'))).toEqual([1])
  })

  it('sorts by relevance, then popularity', () => {
    const results = [
      item({ id: 1, title: 'Dune: Part Two', popularity: 999 }),
      item({ id: 2, title: 'Dune', popularity: 5 }),
    ]

    // The exact title beats the prefix tier despite far lower popularity.
    expect(filterRankSearchResults(results, 'dune').map((r) => r.id)).toEqual([2, 1])

    // Same tier — popularity breaks the tie.
    const tied = [
      item({ id: 3, title: 'Dune Abridged', popularity: 1, release_date: '2020-01-01' }),
      item({ id: 4, title: 'Dune Extended', popularity: 50, release_date: '2020-01-01' }),
    ]
    expect(filterRankSearchResults(tied, 'dune').map((r) => r.id)).toEqual([4, 3])
  })
})

describe('fallback queries and corrections', () => {
  it('caps fallback queries and skips very short queries', () => {
    const fallbacks = buildFallbackQueries('the dark nigth extra words here')
    expect(fallbacks.length).toBeGreaterThan(0)
    expect(fallbacks.length).toBeLessThanOrEqual(MAX_FALLBACK_QUERIES)
    expect(new Set(fallbacks).size).toBe(fallbacks.length)
    expect(buildFallbackQueries('ab')).toEqual([])
    expect(buildFallbackQueries('')).toEqual([])

    const single = buildFallbackQueries('intersteller')
    expect(single).toContain('interstell')
    expect(single.length).toBeLessThanOrEqual(MAX_FALLBACK_QUERIES)
  })

  it('detects strong matches and strips internal scores', () => {
    expect(hasStrongMatch([{ __rel: DIRECT_MATCH_SCORE }])).toBe(true)
    expect(hasStrongMatch([{ __rel: DIRECT_MATCH_SCORE - 0.01 }])).toBe(false)

    const stripped = stripInternalScores([{ id: 1, title: 'Dune', __rel: 0.92 }])
    expect(stripped).toEqual([{ id: 1, title: 'Dune' }])
    expect('__rel' in stripped[0]).toBe(false)
  })

  it('shows a correction for close misspellings only', () => {
    const cases: Array<[string, string]> = [
      ['intersteller', 'Interstellar'],
      ['inceptoin', 'Inception'],
      ['avengres', 'The Avengers'],
      ['the dark nigth', 'The Dark Knight'],
      ['demon slyer', 'Demon Slayer: Kimetsu no Yaiba'],
    ]

    for (const [query, title] of cases) {
      const ranked = filterRankSearchResults([item({ id: 1, title })], query)
      expect(findSearchCorrection(query, ranked), query).toBe(title)
    }

    // "spiderman" is already a direct match for "Spider-Man" once punctuation
    // and spaces are ignored, so no correction label is needed.
    const spider = filterRankSearchResults([item({ id: 557, title: 'Spider-Man' })], 'spiderman')
    expect(findSearchCorrection('spiderman', spider)).toBeNull()
  })
})

describe('typo ranking and short typos', () => {
  it('ranks a Damerau-Levenshtein typo above a subsequence-only match', () => {
    const results = [
      item({ id: 1, title: 'A Very Long Engagement Stories', popularity: 999 }),
      item({ id: 2, title: 'The Avengers', popularity: 1 }),
    ]

    const ranked = filterRankSearchResults(results, 'avengres')

    expect(ranked.map((r) => r.id)).toEqual([2, 1])
  })

  it('bases the correction on the best typo match, not a subsequence result', () => {
    const results = [
      item({ id: 1, title: 'A Very Long Engagement Stories', popularity: 999 }),
      item({ id: 2, title: 'The Avengers', popularity: 1 }),
    ]

    const ranked = filterRankSearchResults(results, 'avengres')
    expect(findSearchCorrection('avengres', ranked)).toBe('The Avengers')
  })

  it('finds short typos like dnue and jokr without unrelated titles', () => {
    const results = [
      item({ id: 1, title: 'Dune' }),
      item({ id: 2, title: 'Dune: Part Two' }),
      item({ id: 3, title: 'Joker' }),
      item({ id: 4, title: 'A Very Long Engagement Stories' }),
      item({ id: 5, title: 'The Dark Knight' }),
      item({ id: 6, title: 'Blade Runner 2049' }),
    ]

    expect(filterRankSearchResults(results, 'dnue').map((r) => r.id)).toEqual([1, 2])
    expect(filterRankSearchResults(results, 'jokr').map((r) => r.id)).toEqual([3])
  })

  it('does not flood short queries with unrelated titles', () => {
    const results = [
      item({ id: 1, title: 'The Dark Knight' }),
      item({ id: 2, title: 'A Very Long Engagement Stories' }),
      item({ id: 3, title: 'Blade Runner 2049' }),
    ]

    expect(filterRankSearchResults(results, 'dnue')).toEqual([])
    expect(filterRankSearchResults(results, 'jokr')).toEqual([])
  })
})

describe('autocomplete / full-search agreement', () => {
  const results = [
    item({ id: 1, title: 'Dune', release_date: '2021-10-22', popularity: 100 }),
    item({ id: 2, title: 'Dune: Part Two', release_date: '2024-03-01', popularity: 90 }),
    item({ id: 3, title: 'Dune (1984)', release_date: '1984-12-14', popularity: 20 }),
    item({ id: 4, title: 'Dune Drifter', release_date: '2020-01-01', popularity: 5 }),
    item({ id: 5, title: 'The Dune Story', release_date: '2019-01-01', popularity: 4 }),
    item({ id: 6, media_type: 'person', name: 'Dune' }),
    item({ id: 7, title: 'Dune XXX' }),
  ]

  it('offers nothing in the dropdown that the results page hides', () => {
    const ranked = filterRankSearchResults(results, 'dune')
    // What each surface shows: dropdown = top 6, page = top 40 (capped at 60).
    const autocompleteSet = ids(ranked.slice(0, 6))
    const pageSet = ids(ranked.slice(0, 40))

    for (const id of autocompleteSet) {
      expect(pageSet).toContain(id)
    }
    expect(pageSet).toEqual(ids(ranked))
  })
})
