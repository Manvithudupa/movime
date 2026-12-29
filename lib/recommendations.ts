import {
  blockedMovieIds,
  fetchDiscoverSimilar,
  filterAdultContent,
  isAnimeContent,
} from './utils';

// Shared recommendations loading for the details and watch pages.
//
// Uses TMDB `recommendations` (requested via append_to_response in
// fetchContentDetails), removes the current title, blocked/adult/posterless
// entries, keeps anime recommendations anime, ranks by genre overlap and
// original language, and falls back to a discover query with the same genres
// and language when recommendations are empty.

export type RecommendationMediaType = 'movie' | 'tv';

export interface RecommendationCandidate {
  [key: string]: unknown;
  id?: number | string;
  title?: string;
  name?: string;
  media_type?: string;
  genres?: Array<{ id?: number; name?: string }> | Array<{ id: number; name?: string }>;
  genre_ids?: unknown[];
  original_language?: string;
  origin_country?: string[];
  keywords?: unknown;
  recommendations?: { results?: RecommendationCandidate[] };
  poster_path?: string | null;
  popularity?: number;
  vote_average?: number;
}

export interface RecommendationSeed {
  id: number | string;
  title?: string;
  name?: string;
  media_type?: string;
  genres?: Array<{ id: number; name?: string }>;
  genre_ids?: number[];
  original_language?: string;
  origin_country?: string[];
  keywords?: unknown;
  recommendations?: { results?: RecommendationCandidate[] };
}

export type RecommendationItem = RecommendationCandidate & {
  id: number | string;
  media_type: RecommendationMediaType;
};

const seedGenreIds = (seed: RecommendationSeed): number[] => {
  const ids = new Set<number>();
  if (Array.isArray(seed.genres)) {
    for (const genre of seed.genres) {
      if (genre && Number.isFinite(Number(genre.id))) ids.add(Number(genre.id));
    }
  }
  if (Array.isArray(seed.genre_ids)) {
    for (const id of seed.genre_ids) {
      if (Number.isFinite(Number(id))) ids.add(Number(id));
    }
  }
  return Array.from(ids);
};

const candidateGenreIds = (candidate: RecommendationCandidate): number[] => {
  const ids = new Set<number>();
  if (Array.isArray(candidate.genre_ids)) {
    for (const id of candidate.genre_ids) {
      if (Number.isFinite(Number(id))) ids.add(Number(id));
    }
  }
  if (Array.isArray(candidate.genres)) {
    for (const genre of candidate.genres) {
      if (genre && Number.isFinite(Number(genre.id))) ids.add(Number(genre.id));
    }
  }
  return Array.from(ids);
};

const seedIsAnime = (seed: RecommendationSeed): boolean =>
  isAnimeContent(seed as unknown as Record<string, unknown>) ||
  (Array.isArray(seed.origin_country) &&
    seed.origin_country.includes('JP') &&
    (seed.genres || []).some((genre) => genre?.id === 16 || /animation/i.test(genre?.name || '')));

const candidateIsAnime = (candidate: RecommendationCandidate): boolean =>
  isAnimeContent(candidate as unknown as Record<string, unknown>);

/** Rank recommendation candidates for a seed title. Pure and synchronous. */
export const rankRecommendations = (
  seed: RecommendationSeed,
  contentType: RecommendationMediaType,
  candidates: RecommendationCandidate[] | undefined
): RecommendationItem[] => {
  if (!seed || !Array.isArray(candidates)) return [];

  const seedGenres = new Set(seedGenreIds(seed));
  const seedLanguage = (seed.original_language || '').toLowerCase();
  const wantAnime = seedIsAnime(seed);
  const currentId = String(seed.id);
  const seedTitle = String(seed.title || seed.name || '').trim().toLowerCase();

  const scored: Array<{ item: RecommendationItem; score: number }> = [];
  const seen = new Set<string>();

  for (const raw of candidates) {
    if (!raw || raw.id == null) continue;

    const rawType = raw.media_type;
    const mediaType: RecommendationMediaType =
      rawType === 'movie' || rawType === 'tv' ? rawType : contentType;

    // Current title (match by id + type, or exact title/name as a safeguard).
    if (String(raw.id) === currentId && mediaType === contentType) continue;
    if (
      seedTitle &&
      String(raw.title || raw.name || '').trim().toLowerCase() === seedTitle
    ) {
      continue;
    }

    if (mediaType === 'movie' && blockedMovieIds.includes(String(raw.id))) continue;
    if (!raw.poster_path) continue;
    if (filterAdultContent([raw], false).length === 0) continue;
    if (wantAnime && !candidateIsAnime(raw)) continue;

    const key = `${mediaType}:${raw.id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const genres = candidateGenreIds(raw);
    const overlap = genres.filter((id) => seedGenres.has(id)).length;
    const sameLanguage =
      !!seedLanguage && String(raw.original_language || '').toLowerCase() === seedLanguage;

    const item: RecommendationItem = {
      ...raw,
      id: raw.id,
      media_type: mediaType,
    };
    scored.push({
      item,
      score: overlap * 10 + (sameLanguage ? 12 : 0),
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (Number(b.item.popularity) || 0) - (Number(a.item.popularity) || 0) ||
      (Number(b.item.vote_average) || 0) - (Number(a.item.vote_average) || 0)
  );

  return scored.map((entry) => entry.item);
};

/**
 * Load recommendations for a details payload. Uses the already-fetched
 * `recommendations.results`; if nothing useful remains, falls back to a
 * discover query with the same genres and original language.
 */
export const loadRecommendations = async (
  seed: RecommendationSeed | null | undefined,
  contentType: RecommendationMediaType
): Promise<RecommendationItem[]> => {
  if (!seed) return [];

  const fromRecommendations = rankRecommendations(
    seed,
    contentType,
    seed.recommendations?.results
  );
  if (fromRecommendations.length > 0) {
    return fromRecommendations;
  }

  const genreIds = seedGenreIds(seed);
  if (genreIds.length === 0) return [];

  const language = seed.original_language || undefined;
  const discover = await fetchDiscoverSimilar(contentType, genreIds, language);
  const discoverCandidates: RecommendationCandidate[] = Array.isArray(discover?.results)
    ? (discover.results as RecommendationCandidate[])
    : [];

  return rankRecommendations(seed, contentType, discoverCandidates);
};
