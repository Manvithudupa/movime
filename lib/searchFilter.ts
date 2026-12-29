import {
  blockedMovieIds,
  fetchSearchPool,
  filterAdultContent,
  searchContent,
} from './utils';

// Shared search pipeline for the search page and autocomplete dropdown:
// Unicode-aware scoring, typo tolerance (Damerau-Levenshtein), capped
// fallback queries plus a cached popular/top-rated pool, and filtering.
// Both surfaces use `searchWithFallback`, so they always agree.

// A title scoring at or above this is a direct answer to the query ("title
// contains the query"), so the quality filters below must not hide it.
export const DIRECT_MATCH_SCORE = 0.72;

// Minimum compact similarity before a fuzzy match is considered a typo of a
// title (e.g. "the dark nigth" -> "The Dark Knight" is ~0.85).
const FUZZY_MATCH_MIN_SIMILARITY = 0.8;
// Short queries (4-5 compact characters) need a tighter edit distance, but one
// edit is already a large share of the word ("dnue" -> "Dune" is 0.75).
const MIN_TYPO_QUERY_LENGTH = 4;
const SHORT_TYPO_MAX_QUERY_LENGTH = 5;
const SHORT_TYPO_MIN_SIMILARITY = 0.75;
// Minimum similarity before we show "Showing results for X". Stricter than
// the match threshold so only confident corrections are shown.
const CORRECTION_MIN_SIMILARITY = 0.82;
// Typo matches occupy their own score band above loose subsequence matches,
// but still stay below DIRECT_MATCH_SCORE so exact/prefix matches win.
const TYPO_MATCH_MIN_SCORE = 0.6;
const TYPO_MATCH_MAX_SCORE = DIRECT_MATCH_SCORE - 0.02;
const SUBSEQUENCE_MATCH_MAX_SCORE = 0.52;

// Extra requests are capped: at most this many fallback text queries, plus
// the separately cached popular/top-rated pool.
export const MAX_FALLBACK_QUERIES = 4;
const MIN_FALLBACK_QUERY_LENGTH = 3;
const MAX_SEARCH_RESULTS = 60;

const SEARCH_STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'and', 'in', 'on', 'for', 'to', 'with', 'from',
  'part', 'de', 'la', 'le', 'el', 'der', 'die', 'das',
]);

type SearchRecord = Record<string, unknown>;

export type ScoredSearchResult<T> = T & { __rel: number };

export interface SearchWithFallbackResult<T = SearchRecord> {
  results: T[];
  correction: string | null;
  usedFallback: boolean;
}

/**
 * Unicode-aware normalisation. Keeps letters/marks/numbers from every script
 * (Japanese, Hindi, Cyrillic, ...) and turns punctuation into spaces.
 */
export const normalizeSearchText = (value: string): string =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// Compact form: case/punctuation/spaces ignored, used for fuzzy comparison.
export const compactSearchText = (value: string): string =>
  normalizeSearchText(value).replace(/\s+/g, '');

/**
 * Optimal string alignment Damerau-Levenshtein distance. Counts insert,
 * delete, substitute and adjacent transposition as one edit each. Uses code
 * points so non-Latin characters count as single characters.
 */
export const damerauLevenshtein = (a: string, b: string): number => {
  const left = Array.from(a);
  const right = Array.from(b);
  const m = left.length;
  const n = right.length;

  if (m === 0) return n;
  if (n === 0) return m;

  const d: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0)
  );
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + cost
      );
      if (
        i > 1 &&
        j > 1 &&
        left[i - 1] === right[j - 2] &&
        left[i - 2] === right[j - 1]
      ) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }

  return d[m][n];
};

const compactSimilarity = (a: string, b: string): number => {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(Array.from(a).length, Array.from(b).length);
  if (!maxLen) return 0;
  const distance = damerauLevenshtein(a, b);
  return Math.max(0, 1 - distance / maxLen);
};

/**
 * Best typo similarity between a query and a title. Compares compact forms
 * (spaces and punctuation ignored) and contiguous word windows of the title,
 * so "demon slyer" matches "Demon Slayer: Kimetsu no Yaiba" and "spiderman"
 * matches "Spider-Man".
 */
export const fuzzyTitleSimilarity = (query: string, title: string): number => {
  const q = normalizeSearchText(query);
  const t = normalizeSearchText(title);
  if (!q || !t) return 0;

  const qCompact = q.replace(/\s+/g, '');
  const tCompact = t.replace(/\s+/g, '');
  let best = compactSimilarity(qCompact, tCompact);

  const qWords = q.split(' ');
  const tWords = t.split(' ');
  const minWindow = Math.max(1, qWords.length - 1);
  const maxWindow = Math.min(tWords.length, qWords.length + 1);
  for (let size = minWindow; size <= maxWindow; size++) {
    for (let start = 0; start + size <= tWords.length; start++) {
      const windowCompact = tWords.slice(start, start + size).join('');
      best = Math.max(best, compactSimilarity(qCompact, windowCompact));
    }
  }
  return best;
};

/**
 * Similarity when a title qualifies as a typo of the query, else 0. Longer
 * queries need a close fuzzy match; short queries (4-5 compact characters)
 * allow one edit, which is enough for "dnue" -> "Dune" and "jokr" ->
 * "Joker" without matching unrelated titles. Queries shorter than 4 compact
 * characters are not typo-matched at all.
 */
export const typoTitleSimilarity = (query: string, title: string): number => {
  const qCompact = compactSearchText(query);
  const qLength = Array.from(qCompact).length;
  if (qLength < MIN_TYPO_QUERY_LENGTH) return 0;
  const similarity = fuzzyTitleSimilarity(query, title);
  const minSimilarity =
    qLength <= SHORT_TYPO_MAX_QUERY_LENGTH
      ? SHORT_TYPO_MIN_SIMILARITY
      : FUZZY_MATCH_MIN_SIMILARITY;
  return similarity >= minSimilarity ? similarity : 0;
};

// Map a qualifying typo similarity into the typo score band. All typo matches
// rank above subsequence-only matches and below direct contains matches.
const typoMatchScore = (similarity: number): number => {
  const span = 1 - SHORT_TYPO_MIN_SIMILARITY;
  const normalized = Math.min(
    1,
    Math.max(0, (similarity - SHORT_TYPO_MIN_SIMILARITY) / span)
  );
  return TYPO_MATCH_MIN_SCORE + normalized * (TYPO_MATCH_MAX_SCORE - TYPO_MATCH_MIN_SCORE);
};

// Relevance of a title against the raw query. Returns 0 for no match and 1.0
// for an exact match; the tiers in between separate prefix/word/contains
// matches (>= DIRECT_MATCH_SCORE) from typo and loose subsequence matches.
export const searchRelevanceScore = (query: string, title: string): number => {
  const q = normalizeSearchText(query);
  const t = normalizeSearchText(title);
  if (!t || !q) return 0;
  if (t === q) return 1.0;

  const qCompact = q.replace(/\s+/g, '');
  const tCompact = t.replace(/\s+/g, '');
  if (qCompact === tCompact) return 1.0;
  if (t.startsWith(q) || tCompact.startsWith(qCompact)) return 0.92;
  if (t.split(' ').some((word) => word.startsWith(q))) return 0.86;
  if (t.includes(q)) return 0.72;

  // Typo tolerance: Damerau-Levenshtein on compact strings/windows. Typo
  // matches always rank above loose subsequence matches.
  const typoSimilarity = typoTitleSimilarity(query, title);
  if (typoSimilarity > 0) {
    return typoMatchScore(typoSimilarity);
  }

  // Loose subsequence fallback (kept for partially-typed queries). Its band
  // stays below every typo match so it cannot outrank a real correction.
  let qi = 0;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) qi++;
  }
  const seqRatio = qi / q.length;
  if (seqRatio >= 0.8) {
    return 0.46 + (seqRatio - 0.8) * ((SUBSEQUENCE_MATCH_MAX_SCORE - 0.46) / 0.2);
  }
  return seqRatio >= 0.5 ? 0.4 + (seqRatio - 0.5) * 0.2 : 0;
};

// Short queries need a tight match; longer ones tolerate looser ones.
export const minimumRelevanceScore = (query: string): number => {
  const length = normalizeSearchText(query).length;
  return length <= 4 ? 0.86 : length <= 6 ? 0.6 : 0.5;
};

// Filter + rank candidate results (primary search, fallback queries and the
// cached pool) against the original query. Pure and synchronous.
export function filterRankSearchResults<T extends object>(
  results: T[] | undefined,
  query: string
): ScoredSearchResult<T>[] {
  const qLower = query.toLowerCase();
  // Only an explicit whole-word adult term lifts the metadata filter. A
  // substring check also matched innocent queries ("adulting", "unisex",
  // "adult swim") and silently switched filtering off for them.
  const allowAdult = /\b(adult|sex|erotic|xxx|porn|explicit|nude)\b/i.test(qLower);

  // Multi-search can return people/companies — only keep watchable titles so
  // links point at valid /details and /watch pages.
  const watchable = (results || []).filter((value) => {
    if (!value) return false;
    const item = value as unknown as SearchRecord;
    return (
      item.id != null &&
      !(item.media_type === 'movie' && blockedMovieIds.includes(String(item.id))) &&
      (item.media_type === 'movie' || item.media_type === 'tv')
    );
  });

  let items = (filterAdultContent(watchable, allowAdult) as T[]).map(
    (value): ScoredSearchResult<T> => {
      const item = value as unknown as SearchRecord;
      const title = String(item.title || item.name || '');
      return {
        ...value,
        __rel: searchRelevanceScore(qLower, title),
      };
    }
  );

  const isDirectMatch = (item: ScoredSearchResult<T>) =>
    item.__rel >= DIRECT_MATCH_SCORE;

  // No year cutoff: old titles the user asks for (e.g. Spider-Man (2002) for
  // "spiderman") must stay visible. Relevance handles the ordering instead.

  const wantsReality = /\breality\b/i.test(qLower);
  if (!wantsReality) {
    items = items.filter((value) => {
      // A title the user named directly is never hidden by a catalogue-quality
      // filter.
      if (isDirectMatch(value)) return true;
      const item = value as unknown as SearchRecord;
      const genreIds = Array.isArray(item.genre_ids) ? item.genre_ids : [];
      if (genreIds.includes(10764)) return false;
      const title = String(item.title || item.name || '').toLowerCase();
      if (title.includes('reality')) return false;
      return true;
    });
  }

  // Direct matches bypass the relevance threshold too, so naming a title is
  // always enough to see it even for a short query whose tighter threshold
  // would otherwise drop a "contains" match. Qualified typo matches also pass
  // for short queries (e.g. "dnue" -> "Dune") while loose subsequence matches
  // must still clear the normal threshold.
  const minScore = minimumRelevanceScore(query);
  items = items.filter((item) => {
    if (item.__rel >= minScore || isDirectMatch(item)) return true;
    const record = item as unknown as SearchRecord;
    const title = String(record.title || record.name || '');
    return typoTitleSimilarity(query, title) > 0;
  });
  items.sort((a, b) => {
    const aRecord = a as unknown as SearchRecord;
    const bRecord = b as unknown as SearchRecord;
    return (
      b.__rel - a.__rel ||
      (Number(bRecord.popularity) || 0) - (Number(aRecord.popularity) || 0)
    );
  });
  return items;
}

/** True when at least one result is a direct (non-typo) title match. */
export const hasStrongMatch = (ranked: Array<{ __rel?: number }>): boolean =>
  ranked.some((item) => (item.__rel ?? 0) >= DIRECT_MATCH_SCORE);

/**
 * Build up to MAX_FALLBACK_QUERIES alternative queries for a misspelling:
 * individual words, the query with one word removed, and shortened prefixes.
 * Queries shorter than 3 compact characters get no fallback.
 */
export const buildFallbackQueries = (query: string): string[] => {
  const normalized = normalizeSearchText(query);
  const compact = normalized.replace(/\s+/g, '');
  if (compact.length < MIN_FALLBACK_QUERY_LENGTH) return [];

  const words = normalized.split(' ').filter(Boolean);
  const candidates: string[] = [];
  const seen = new Set<string>([compact]);

  const add = (value: string) => {
    if (candidates.length >= MAX_FALLBACK_QUERIES) return;
    const next = normalizeSearchText(value);
    const nextCompact = next.replace(/\s+/g, '');
    if (nextCompact.length < MIN_FALLBACK_QUERY_LENGTH || seen.has(nextCompact)) return;
    seen.add(nextCompact);
    candidates.push(next);
  };

  if (words.length > 1) {
    // One word removed — drop stop words first so "the dark nigth" yields
    // "dark nigth" before less useful variants.
    const removalOrder = words
      .map((_, index) => index)
      .sort(
        (a, b) =>
          Number(SEARCH_STOP_WORDS.has(words[b])) -
          Number(SEARCH_STOP_WORDS.has(words[a]))
      );
    for (const index of removalOrder) {
      const remaining = words.filter((_, i) => i !== index).join(' ');
      add(remaining);
      if (candidates.length >= MAX_FALLBACK_QUERIES) break;
    }

    // Shortened prefix of the whole query (drops the tail of the typo).
    if (normalized.length > 4) {
      add(normalized.slice(0, Math.max(3, normalized.length - 2)).trim());
    }

    // Individual meaningful words, longest first.
    const meaningfulWords = words
      .filter((word) => !SEARCH_STOP_WORDS.has(word) && word.length >= 3)
      .sort((a, b) => b.length - a.length);
    for (const word of meaningfulWords) {
      add(word);
      if (candidates.length >= MAX_FALLBACK_QUERIES) break;
    }
  } else {
    // Single word: shortened prefixes (e.g. "intersteller" -> "interstell",
    // "interst").
    if (normalized.length >= 6) {
      add(normalized.slice(0, -2));
    }
    if (normalized.length >= 8) {
      add(normalized.slice(0, -4));
    }
  }

  return candidates.slice(0, MAX_FALLBACK_QUERIES);
};

const dedupeCandidates = <T extends object>(items: T[]): T[] => {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const item of items) {
    const record = item as unknown as SearchRecord;
    if (!record || record.id == null) continue;
    const key = `${record.media_type || 'unknown'}:${record.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
};

/**
 * "Showing results for X" correction. Returns the title of the best typo match
 * in the ranked results only when the query is not a direct match, and only
 * when spaces/punctuation alone do not already explain the difference (so
 * "spiderman" -> "Spider-Man" needs no correction label).
 */
export const findSearchCorrection = <T extends object>(
  query: string,
  ranked: Array<T & { __rel?: number }>
): string | null => {
  const qCompact = compactSearchText(query);
  if (qCompact.length < MIN_TYPO_QUERY_LENGTH) return null;

  // A direct title match means the query is not a typo.
  for (const top of ranked) {
    const topRecord = top as unknown as SearchRecord;
    const title = String(topRecord.title || topRecord.name || '').trim();
    if (!title) continue;
    const rel = top.__rel ?? searchRelevanceScore(query, title);
    if (rel >= DIRECT_MATCH_SCORE) return null;
  }

  const minSimilarity =
    Array.from(qCompact).length <= SHORT_TYPO_MAX_QUERY_LENGTH
      ? SHORT_TYPO_MIN_SIMILARITY
      : CORRECTION_MIN_SIMILARITY;

  let best: { title: string; similarity: number } | null = null;
  for (const item of ranked) {
    const record = item as unknown as SearchRecord;
    const title = String(record.title || record.name || '').trim();
    if (!title) continue;

    const tCompact = compactSearchText(title);
    if (!tCompact || qCompact === tCompact) continue;

    const similarity = typoTitleSimilarity(query, title);
    if (similarity < minSimilarity) continue;

    if (!best || similarity > best.similarity) {
      best = { title, similarity };
    }
  }

  return best?.title ?? null;
};

// Strips the internal relevance score before handing items to the UI.
export const stripInternalScores = <T extends object>(
  items: (T & { __rel?: number })[]
): T[] => items.map(({ __rel, ...rest }) => rest as T);

const fetchSearchResults = async (query: string): Promise<SearchRecord[]> => {
  try {
    const data = await searchContent(query);
    return Array.isArray(data?.results) ? (data.results as SearchRecord[]) : [];
  } catch {
    return [];
  }
};

/**
 * Shared search used by both the full search page and autocomplete.
 *
 * 1. Runs the raw query against TMDB multi-search.
 * 2. If there is no strong (direct) title match, fetches capped fallback
 *    queries plus the cached popular/top-rated pool.
 * 3. Filters and ranks all candidates against the original query with
 *    fuzzy matching, and reports any typo correction.
 */
export async function searchWithFallback<T extends object = SearchRecord>(
  query: string
): Promise<SearchWithFallbackResult<T>> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { results: [], correction: null, usedFallback: false };
  }

  const primaryCandidates = await fetchSearchResults(trimmed);
  const primaryRanked = filterRankSearchResults<T>(
    primaryCandidates as unknown as T[],
    trimmed
  );

  const compactLength = compactSearchText(trimmed).length;
  const fallbackQueries =
    hasStrongMatch(primaryRanked) || compactLength < MIN_FALLBACK_QUERY_LENGTH
      ? []
      : buildFallbackQueries(trimmed);

  if (hasStrongMatch(primaryRanked) || compactLength < MIN_FALLBACK_QUERY_LENGTH) {
    return {
      results: stripInternalScores(primaryRanked).slice(0, MAX_SEARCH_RESULTS),
      correction: null,
      usedFallback: false,
    };
  }

  const [fallbackResults, pool] = await Promise.all([
    Promise.all(fallbackQueries.map((fallbackQuery) => fetchSearchResults(fallbackQuery))),
    fetchSearchPool().catch((): SearchRecord[] => []),
  ]);

  const mergedCandidates = dedupeCandidates<SearchRecord>([
    ...primaryCandidates,
    ...fallbackResults.flat(),
    ...pool,
  ]);
  const ranked = filterRankSearchResults<SearchRecord>(mergedCandidates, trimmed);
  const finalRanked = ranked.length > 0 ? ranked : primaryRanked;

  return {
    results: stripInternalScores(finalRanked).slice(0, MAX_SEARCH_RESULTS) as unknown as T[],
    correction: findSearchCorrection(trimmed, finalRanked),
    usedFallback: fallbackQueries.length > 0 || pool.length > 0,
  };
}
