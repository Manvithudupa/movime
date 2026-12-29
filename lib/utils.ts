import { availableSources } from './sources';

// Debug logging is noisy and costs a little time in the browser. Route it
// through one switch that stays quiet in production builds, while
// console.warn/error remain for real problems.
const debugLog = (...args: unknown[]) => {
  if (process.env.NODE_ENV !== 'production') console.log(...args);
};

// TMDB API configuration.
// SECURITY: all TMDB requests go through the server-side proxy at /api/tmdb
// so the API key never ships in the client bundle. The proxy injects the key
// server-side (TMDB_API_KEY, falling back to NEXT_PUBLIC_TMDB_API_KEY) and
// caches responses for 10 minutes.
const TMDB_PROXY_BASE = '/api/tmdb';
export const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w500';

const API_CACHE_TTL_MS = 10 * 60 * 1000;        // 10 min default
// v3: content details now request `recommendations` (not `similar`), search
// results include typo-fallback candidates, and failed responses are never
// cached. Bumping the key discards older persisted payloads.
const API_CACHE_STORAGE_KEY = 'movime_api_cache_v3';
// localStorage is only ~5MB and shared with every other persisted key, so the
// cache is capped and pruned. Without a bound the quota is eventually hit,
// setItem starts throwing (swallowed below) and the cache silently stops
// persisting — every request re-hits the network on each page load.
const API_CACHE_MAX_ENTRIES = 60;
const apiMemoryCache = new Map<string, { expiresAt: number; value: any }>();

// In-flight request deduplication: prevents duplicate requests for the same key
const inflightRequests = new Map<string, Promise<any>>();

let storageCleanupDone = false;
function cleanupOldCacheFormat() {
  if (typeof window === 'undefined' || storageCleanupDone) return;
  storageCleanupDone = true;
  try {
    // Iterate backwards: removeItem shifts every later index down, so a
    // forward loop would skip an entry every time it deletes one. Drop any
    // previous cache version (v1, v2, ...) but keep the current one.
    const currentPrefix = `${API_CACHE_STORAGE_KEY}:`;
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const key = window.localStorage.key(i);
      if (
        key &&
        key.startsWith('movime_api_cache_') &&
        !key.startsWith(currentPrefix)
      ) {
        window.localStorage.removeItem(key);
      }
    }
  } catch {}
}

/**
 * Keeps the persisted cache within `API_CACHE_MAX_ENTRIES`. Once the cap is
 * reached the soonest-to-expire entries are dropped — those were written
 * longest ago (and expired ones share an `expiresAt` of 0), so they are the
 * least useful. Cheap when nothing needs pruning: only the key count is read.
 */
function pruneApiCache() {
  if (typeof window === 'undefined') return;
  try {
    const prefix = `${API_CACHE_STORAGE_KEY}:`;
    const cacheKeys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(prefix)) cacheKeys.push(key);
    }

    if (cacheKeys.length < API_CACHE_MAX_ENTRIES) return;

    const entries = cacheKeys
      .map((key) => {
        try {
          const parsed = JSON.parse(window.localStorage.getItem(key) || '');
          const expiresAt = typeof parsed?.expiresAt === 'number' ? parsed.expiresAt : 0;
          return { key, expiresAt };
        } catch {
          return { key, expiresAt: 0 };
        }
      })
      .sort((a, b) => a.expiresAt - b.expiresAt);

    // Drop one more than the overflow so the next write has room.
    const excess = entries.length - API_CACHE_MAX_ENTRIES + 1;
    for (let i = 0; i < excess; i++) {
      window.localStorage.removeItem(entries[i].key);
    }
  } catch {}
}

const serializeCacheKey = (parts: unknown[]) =>
  parts.map(part => (typeof part === 'string' ? part : JSON.stringify(part))).join('::');

const getCachedApiValue = <T>(key: string): T | undefined => {
  const memoryEntry = apiMemoryCache.get(key);
  if (memoryEntry && memoryEntry.expiresAt > Date.now()) {
    return memoryEntry.value as T;
  }

  if (memoryEntry) {
    apiMemoryCache.delete(key);
  }

  if (typeof window === 'undefined') {
    return undefined;
  }

  try {
    const storedValue = window.localStorage.getItem(`${API_CACHE_STORAGE_KEY}:${key}`);
    if (!storedValue) {
      return undefined;
    }

    const parsed = JSON.parse(storedValue) as { expiresAt: number; value: T };
    if (!parsed || parsed.expiresAt <= Date.now()) {
      window.localStorage.removeItem(`${API_CACHE_STORAGE_KEY}:${key}`);
      return undefined;
    }

    apiMemoryCache.set(key, { expiresAt: parsed.expiresAt, value: parsed.value });
    return parsed.value as T;
  } catch {
    return undefined;
  }
};

const setCachedApiValue = (key: string, value: unknown, ttlMs = API_CACHE_TTL_MS) => {
  const expiresAt = Date.now() + ttlMs;
  apiMemoryCache.set(key, { expiresAt, value });

  if (typeof window !== 'undefined') {
    try {
      cleanupOldCacheFormat();
      pruneApiCache();
      window.localStorage.setItem(
        `${API_CACHE_STORAGE_KEY}:${key}`,
        JSON.stringify({ expiresAt, value })
      );
    } catch {
      // Ignore storage quota or browser issues.
    }
  }
};

/**
 * Whether a resolved response is worth persisting.
 *
 * Every fetcher below swallows its own errors and returns an empty payload
 * ({ results: [] }, { genres: [] }, { episodes: [] } or null). Those are
 * indistinguishable from a real "no results" — but caching them pinned a
 * momentary network failure for the entire TTL, so a section stayed blank for
 * minutes after the connection recovered. Empty payloads are therefore never
 * persisted; they are simply re-fetched next time.
 *
 * TMDB error payloads ({ status_code, status_message } / { success: false })
 * are also rejected so an error body can never be pinned in the cache.
 */
const isCacheableApiValue = (value: unknown): boolean => {
  if (value == null) return false;
  if (typeof value !== 'object') return true;

  const record = value as Record<string, unknown>;
  if (record.success === false || record.error) return false;
  if (typeof record.status_code === 'number' && typeof record.status_message === 'string') {
    return false;
  }
  for (const listKey of ['results', 'genres', 'episodes', 'characters']) {
    const list = record[listKey];
    if (Array.isArray(list) && list.length === 0) return false;
  }
  return true;
};

/**
 * Cached API request with:
 * - In-memory cache (fastest)
 * - localStorage persistence (survives page refreshes)
 * - Request deduplication (prevents duplicate in-flight requests)
 * - Configurable TTL
 */
const cachedApiRequest = async <T>(key: string, request: () => Promise<T>, ttlMs = API_CACHE_TTL_MS): Promise<T> => {
  cleanupOldCacheFormat();

  // 1. Check cache
  const cachedValue = getCachedApiValue<T>(key);
  if (cachedValue !== undefined) {
    return cachedValue;
  }

  // 2. Deduplicate in-flight requests
  if (inflightRequests.has(key)) {
    return inflightRequests.get(key) as Promise<T>;
  }

  // 3. Fetch with dedup tracking
  const promise = request().then(data => {
    if (isCacheableApiValue(data)) {
      setCachedApiValue(key, data, ttlMs);
    }
    inflightRequests.delete(key);
    return data;
  }).catch(err => {
    inflightRequests.delete(key);
    throw err;
  });

  inflightRequests.set(key, promise);
  return promise;
};

/**
 * Fetch a TMDB proxy path and return parsed JSON, or null on any failure.
 *
 * Checks response.ok and TMDB's error body so a 502/404/429 response is never
 * handed back as data (and therefore never cached by cachedApiRequest).
 */
const fetchTmdbJson = async (path: string): Promise<any | null> => {
  try {
    const response = await fetch(`${TMDB_PROXY_BASE}/${path}`);
    if (!response.ok) {
      debugLog(`[TMDB] Request failed (${response.status}): ${path}`);
      return null;
    }
    const data = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return null;
    }
    if (
      data.success === false ||
      data.error ||
      (typeof data.status_code === 'number' && typeof data.status_message === 'string')
    ) {
      debugLog(`[TMDB] Error payload for ${path}`);
      return null;
    }
    return data;
  } catch (error) {
    console.error('TMDB request failed:', error);
    return null;
  }
};

// AniList API configuration (character picker uses the server route; anime
// seasons/episodes come straight from TMDB so no AniList mapping is needed).

/**
 * Whether a title looks like anime. Used for recommendations (anime should
 * recommend anime) and compatible with both list items (genre_ids) and full
 * details payloads (genres + keywords + origin_country).
 */
export const isAnimeContent = (item: Record<string, unknown> | null | undefined): boolean => {
  if (!item) return false;

  const genres: Array<Record<string, unknown>> = Array.isArray(item.genres)
    ? (item.genres as Array<Record<string, unknown>>)
    : [];
  const keywordMeta = item.keywords as { results?: unknown; keywords?: unknown } | undefined;
  const keywordSource = keywordMeta?.results ?? keywordMeta?.keywords;
  const keywords: unknown[] = Array.isArray(keywordSource) ? keywordSource : [];
  const originCountry: string[] = Array.isArray(item.origin_country)
    ? (item.origin_country as string[])
    : [];

  const hasAnimeGenre =
    genres.some(
      (genre) =>
        genre?.id === 16 ||
        (typeof genre?.name === 'string' && genre.name.toLowerCase().includes('animation'))
    ) ||
    (Array.isArray(item.genre_ids) && (item.genre_ids as unknown[]).includes(16));

  const hasAnimeKeyword = keywords.some((keyword) => {
    let name = '';
    if (typeof keyword === 'string') {
      name = keyword;
    } else if (keyword && typeof keyword === 'object') {
      const keywordName = (keyword as Record<string, unknown>).name;
      if (typeof keywordName === 'string') name = keywordName;
    }
    name = name.toLowerCase();
    return name.includes('anime') || name.includes('manga');
  });

  const isJapanese = originCountry.includes('JP') || item.original_language === 'ja';

  return hasAnimeGenre && (hasAnimeKeyword || isJapanese);
};

export const fetchMovies = async (page = 1) => {
  const cacheKey = serializeCacheKey(['fetchMovies', page]);

  return cachedApiRequest(cacheKey, async () => {
    const data = await fetchTmdbJson(`trending/movie/day?page=${page}&language=en-US`);
    return data && Array.isArray(data.results) ? data : { results: [] };
  });
};

export const fetchTVShows = async (page = 1) => {
  const cacheKey = serializeCacheKey(['fetchTVShows', page]);

  return cachedApiRequest(cacheKey, async () => {
    const data = await fetchTmdbJson(`tv/popular?page=${page}&language=en-US`);
    return data && Array.isArray(data.results) ? data : { results: [] };
  });
};

export const fetchHollywoodMovies = async (page = 1) => {
  const cacheKey = serializeCacheKey(['fetchHollywoodMovies', page]);

  return cachedApiRequest(cacheKey, async () => {
    const data = await fetchTmdbJson(
      `discover/movie?page=${page}&language=en-US&region=US&sort_by=popularity.desc&with_original_language=en`
    );
    return data && Array.isArray(data.results) ? data : { results: [] };
  });
};

export const fetchBollywoodMovies = async (page = 1) => {
  const cacheKey = serializeCacheKey(['fetchBollywoodMovies', page]);

  return cachedApiRequest(cacheKey, async () => {
    const data = await fetchTmdbJson(
      `discover/movie?page=${page}&language=hi-IN&region=IN&sort_by=popularity.desc&with_original_language=hi`
    );
    return data && Array.isArray(data.results) ? data : { results: [] };
  });
};

export const fetchAnimeContent = async (page = 1) => {
  const cacheKey = serializeCacheKey(['fetchAnimeContent', page]);

  return cachedApiRequest(cacheKey, async () => {
    const data = await fetchTmdbJson(
      `discover/tv?page=${page}&language=en-US&with_genres=16&with_origin_country=JP&sort_by=popularity.desc`
    );
    return data && Array.isArray(data.results) ? data : { results: [] };
  });
};

export const fetchByGenre = async (type: 'movie' | 'tv', genreId: number | string, page = 1) => {
  const cacheKey = serializeCacheKey(['fetchByGenre', type, genreId, page]);

  return cachedApiRequest(cacheKey, async () => {
    const data = await fetchTmdbJson(
      `discover/${type}?page=${page}&language=en-US&with_genres=${genreId}&sort_by=popularity.desc`
    );
    return data && Array.isArray(data.results) ? data : { results: [] };
  });
};

/**
 * Fallback discover query used when a title has no TMDB recommendations.
 * Uses the same genres and original language as the seed title so results stay
 * related (for anime, the Animation genre + Japanese language keep it anime).
 */
export const fetchDiscoverSimilar = async (
  type: 'movie' | 'tv',
  genreIds: number[],
  originalLanguage?: string | null
) => {
  const cleanGenres = (genreIds || [])
    .filter((id) => Number.isInteger(id) && id > 0)
    .slice(0, 4);
  if (cleanGenres.length === 0) {
    return { results: [] as Array<Record<string, unknown>> };
  }

  const language = originalLanguage && /^[a-z]{2}$/i.test(originalLanguage)
    ? originalLanguage.toLowerCase()
    : '';
  const cacheKey = serializeCacheKey([
    'fetchDiscoverSimilar',
    type,
    cleanGenres.join(','),
    language,
  ]);

  return cachedApiRequest(cacheKey, async () => {
    const params = new URLSearchParams({
      page: '1',
      language: 'en-US',
      sort_by: 'popularity.desc',
      with_genres: cleanGenres.join(','),
    });
    if (language) params.set('with_original_language', language);
    const data = await fetchTmdbJson(`discover/${type}?${params.toString()}`);
    return data && Array.isArray(data.results) ? data : { results: [] };
  });
};

export const searchContent = async (query: string, type = 'multi') => {
  const cacheKey = serializeCacheKey(['searchContent', 'v2', query, type]);

  return cachedApiRequest(cacheKey, async () => {
    const data = await fetchTmdbJson(
      `search/${type}?query=${encodeURIComponent(query)}&language=en-US`
    );
    return data && Array.isArray(data.results) ? data : { results: [] };
  }, 2 * 60 * 1000);
};

// Cached pool of popular and top-rated movies, TV shows and anime used as
// candidates for typo correction. Each source is cached separately, so a
// failed endpoint is not cached and can recover on the next search.
const SEARCH_POOL_TTL_MS = 6 * 60 * 60 * 1000;

type SearchPoolItem = Record<string, unknown> & { media_type: 'movie' | 'tv' };

export const fetchSearchPool = async (): Promise<SearchPoolItem[]> => {
  const sources: Array<{ path: string; mediaType: 'movie' | 'tv' }> = [
    { path: 'movie/popular?page=1&language=en-US', mediaType: 'movie' },
    { path: 'movie/top_rated?page=1&language=en-US', mediaType: 'movie' },
    { path: 'tv/popular?page=1&language=en-US', mediaType: 'tv' },
    { path: 'tv/top_rated?page=1&language=en-US', mediaType: 'tv' },
    {
      path: 'discover/tv?page=1&language=en-US&with_genres=16&with_origin_country=JP&sort_by=popularity.desc',
      mediaType: 'tv',
    },
    {
      path: 'discover/tv?page=1&language=en-US&with_genres=16&with_origin_country=JP&sort_by=vote_average.desc&vote_count.gte=200',
      mediaType: 'tv',
    },
  ];

  const responses = await Promise.all(
    sources.map((source) =>
      cachedApiRequest(
        serializeCacheKey(['searchPoolSource', 'v1', source.mediaType, source.path]),
        async () => {
          const data = await fetchTmdbJson(source.path);
          return data && Array.isArray(data.results) ? data : { results: [] };
        },
        SEARCH_POOL_TTL_MS
      )
    )
  );

  const seen = new Set<string>();
  const results: SearchPoolItem[] = [];
  responses.forEach((data, index) => {
    const mediaType = sources[index].mediaType;
    for (const item of (data?.results || []) as Array<Record<string, unknown>>) {
      if (!item || item.id == null) continue;
      const key = `${mediaType}:${String(item.id)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({ ...item, media_type: mediaType });
    }
  });

  return results;
};

export const fetchNetflixContent = async (page = 1) => {
  const cacheKey = serializeCacheKey(['fetchNetflixContent', page]);

  return cachedApiRequest(cacheKey, async () => {
    const [moviesData, tvData] = await Promise.all([
      fetchTmdbJson(
        `discover/movie?page=${page}&language=en-US&with_watch_providers=8&watch_region=US&sort_by=popularity.desc`
      ),
      fetchTmdbJson(
        `discover/tv?page=${page}&language=en-US&with_watch_providers=8&watch_region=US&sort_by=popularity.desc`
      ),
    ]);

    type NetflixItem = Record<string, unknown> & { media_type: 'movie' | 'tv' };
    const movies: NetflixItem[] = ((moviesData?.results || []) as Array<Record<string, unknown>>).map((item) => ({
      ...item,
      media_type: 'movie' as const,
    }));
    const shows: NetflixItem[] = ((tvData?.results || []) as Array<Record<string, unknown>>).map((item) => ({
      ...item,
      media_type: 'tv' as const,
    }));

    // Interleave movies and TV so neither type is cut off by the 20-item cap.
    const combinedResults: NetflixItem[] = [];
    const longest = Math.max(movies.length, shows.length);
    for (let i = 0; i < longest; i++) {
      if (movies[i]) combinedResults.push(movies[i]);
      if (shows[i]) combinedResults.push(shows[i]);
    }

    if (combinedResults.length === 0) {
      debugLog('No Netflix watch provider results, trying fallback...');
      const fallbackData = await fetchTmdbJson(
        `discover/movie?page=${page}&language=en-US&sort_by=popularity.desc&with_companies=2452`
      );
      const fallbackResults: NetflixItem[] = ((fallbackData?.results || []) as Array<Record<string, unknown>>).map((item) => ({
        ...item,
        media_type: 'movie' as const,
      }));
      return { results: fallbackResults.slice(0, 20) };
    }

    return { results: combinedResults.slice(0, 20) };
  });
};

export const fetchAmazonPrimeContent = async (page = 1) => {
  const cacheKey = serializeCacheKey(['fetchAmazonPrimeContent', page]);

  return cachedApiRequest(cacheKey, async () => {
    const primary = await fetchTmdbJson(
      `discover/movie?page=${page}&language=en-US&with_watch_providers=119&watch_region=US&sort_by=popularity.desc`
    );
    let results: any[] = Array.isArray(primary?.results) ? primary.results : [];

    if (results.length === 0) {
      debugLog('Amazon Prime watch provider failed, trying fallback');
      const studios = await fetchTmdbJson(
        `discover/movie?page=${page}&language=en-US&sort_by=popularity.desc&with_companies=1024`
      );
      results = Array.isArray(studios?.results) ? studios.results : [];
    }

    if (results.length === 0) {
      const genreFallback = await fetchTmdbJson(
        `discover/movie?page=${page}&language=en-US&sort_by=popularity.desc&with_genres=28,18&vote_average.gte=7.0`
      );
      results = Array.isArray(genreFallback?.results)
        ? genreFallback.results.slice(0, 10)
        : [];
    }

    return { results: results.slice(0, 20) };
  });
};

export const fetchContentDetails = async (id: string, type: 'movie' | 'tv') => {
  // v2 key: uses TMDB `recommendations` instead of `similar`.
  const cacheKey = serializeCacheKey(['fetchContentDetails', 'v2', id, type]);

  return cachedApiRequest(cacheKey, async () => {
    const extra = type === 'movie' ? 'release_dates' : 'content_ratings';
    const data = await fetchTmdbJson(
      `${type}/${id}?append_to_response=images,videos,credits,recommendations,keywords,${extra}&language=en-US&include_image_language=en,null`
    );
    // fetchTmdbJson returns null on any non-OK/error response, so callers
    // render their "Content Not Found" state and null is never cached.
    return data;
  });
};

export const fetchVideos = async (id: string, type: 'movie' | 'tv') => {
  const cacheKey = serializeCacheKey(['fetchVideos', id, type]);

  return cachedApiRequest(cacheKey, async () => {
    const data = await fetchTmdbJson(`${type}/${id}/videos?language=en-US`);
    return data && Array.isArray(data.results) ? data : { results: [] };
  });
};

export const fetchGenres = async (type: 'movie' | 'tv') => {
  const cacheKey = serializeCacheKey(['fetchGenres', type]);

  return cachedApiRequest(cacheKey, async () => {
    const data = await fetchTmdbJson(`genre/${type}/list?language=en-US`);
    return data && Array.isArray(data.genres) ? data : { genres: [] };
  });
};

export const fetchSeasonDetails = async (id: string, seasonNumber: number) => {
  const cacheKey = serializeCacheKey(['fetchSeasonDetails', 'v2', id, seasonNumber]);

  return cachedApiRequest(cacheKey, async () => {
    if (seasonNumber === 0) return null;

    // Use TMDB's real seasons and episodes directly. Embed providers take the
    // same TMDB season/episode numbers, so no AniList renumbering is applied.
    const data = await fetchTmdbJson(`tv/${id}/season/${seasonNumber}?language=en-US`);
    return data && Array.isArray(data.episodes) ? data : { episodes: [] };
  });
};

// Utility functions
export const formatRuntime = (minutes: number) => {
  if (!minutes || Number.isNaN(minutes) || minutes <= 0) return '';
  // Round the total first so fractional runtimes can't overflow into "0h 60m".
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  return `${hours}h ${mins}m`;
};

export const getVideoUrl = (sourceId: string, contentId: string, type: 'movie' | 'tv', season?: number, episode?: number, quality?: string) => {
  const source = availableSources.find((s: any) => s.id === sourceId);

  if (!source) return '';

  let url = source.urls[type];
  if (!url) return '';

  // SECURITY: the id/season/episode values come from the URL query string, so
  // percent-encode them before substituting into the embed URL. Otherwise a
  // crafted link like /watch?id=123%26server=evil injects extra parameters
  // into the third-party provider's URL.
  url = url.replace('{id}', encodeURIComponent(contentId));

  if (type === 'tv') {
    const seasonValue = typeof season === 'number' && !Number.isNaN(season) ? season.toString() : '1';
    const episodeValue = typeof episode === 'number' && !Number.isNaN(episode) ? episode.toString() : '1';
    url = url.replace('{season}', encodeURIComponent(seasonValue));
    url = url.replace('{episode}', encodeURIComponent(episodeValue));
  }

  // Quality hint from the user's Settings. Only appended to embed URLs that
  // already carry a query string — those providers demonstrably tolerate extra
  // params — while bare-path embeds are left untouched so the setting can never
  // produce a broken embed URL. If a URL ever contains a fragment, the quality
  // param is inserted before it so it stays in the query string.
  if (quality && quality !== 'auto' && url.includes('?')) {
    const qualityParam = `quality=${encodeURIComponent(quality)}`;
    const hashIndex = url.indexOf('#');
    if (hashIndex >= 0) {
      const beforeHash = url.slice(0, hashIndex);
      const separator = beforeHash.endsWith('?') || beforeHash.endsWith('&') ? '' : '&';
      url = `${beforeHash}${separator}${qualityParam}${url.slice(hashIndex)}`;
    } else {
      const separator = url.endsWith('?') || url.endsWith('&') ? '' : '&';
      url = `${url}${separator}${qualityParam}`;
    }
  }

  return url;
};

// Local storage helpers
// Overload: when a non-null default is provided, the return type excludes null
export function getLocalStorage<T>(key: string, defaultValue: T): T;
// Overload: when no default or null default is provided, return type includes null
export function getLocalStorage<T = any>(key: string, defaultValue?: T | null): T | null;
export function getLocalStorage<T = any>(key: string, defaultValue: T | null = null): T | null {
  if (typeof window === 'undefined') return defaultValue;

  try {
    const item = window.localStorage.getItem(key);
    return item ? JSON.parse(item) : defaultValue;
  } catch {
    return defaultValue;
  }
};

export const setLocalStorage = (key: string, value: unknown): void => {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.error('Error setting localStorage:', error);
  }
};

// Guest watchlist stored in localStorage. Always returns an array, even when
// the stored JSON was corrupted or replaced by a non-array value.
export const getLocalWatchLater = (): Array<Record<string, unknown>> => {
  const saved = getLocalStorage<unknown>('watchLater', []);
  return Array.isArray(saved) ? (saved as Array<Record<string, unknown>>) : [];
};

// Blocked movie IDs
export const blockedMovieIds = [
  "106862", "15774", "570341", "160242", "363343", "464515", "272668",
  "216969", "307609", "33081", "132744", "160243", "8079", "170991",
  "566319", "520517", "441906", "872906", "598859", "421097", "14134",
  "15419", "107800", "160255", "277432", "15772", "503577", "376371",
  "304246", "413543", "45002", "801526", "370665", "205022", "21210",
  "138934", "114436", "581361", "102353", "16345", "96112", "4252",
  "4435", "205077", "304157", "474084", "14478", "421701", "960876"
];

// TMDB reuses numeric ids across media types, so the movie block list must
// never hide a TV show that happens to share the same id.
export const isBlockedMovieId = (
  id: number | string | null | undefined,
  contentType?: string | null
): boolean => {
  if (id == null || contentType === 'tv') return false;
  return blockedMovieIds.includes(String(id));
};

// Adult filter
//
// Keywords are split by how trustworthy they are as an adult signal. Words
// like "desire", "intimate" or "passion" routinely appear in the synopses of
// mainstream titles — "Murder in Mahim" is "...secrets of desire, greed and
// despair" — so scanning overviews for them hid legitimate shows. Only the
// explicit terms are matched against synopses; the ambiguous ones count just
// when they appear in the title itself.
const explicitAdultKeywords = [
  'xxx', 'porn', 'pornographic', 'erotic', 'erotica', 'nude', 'naked',
  'hentai', 'fetish', 'kinky', 'brothel', 'prostitute', 'call girl',
  'gigolo', 'swinger', 'stripper'
];

const suggestiveAdultKeywords = [
  'explicit', 'adult', 'sex', 'sexual', 'sexuality', 'sensual', 'sensuous',
  'seductive', 'sultry', 'steamy', 'provocative', 'intimate', 'desire',
  'passion', 'lust', 'arousal', 'temptation', 'escort'
];

// Word-boundary matchers, built once. A plain substring check wrongly flagged
// legitimate titles that merely CONTAIN a keyword — "Sex Education", "Essex
// Boys", "Sussex", "Middlesex" or "Adulthood" were all hidden from browsing.
// Boundaries keep the real matches ("Sex Tape") while dropping those.
const toWholeWordPatterns = (keywords: string[]): RegExp[] =>
  keywords.map(
    (keyword) => new RegExp(`\\b${keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
  );

const explicitAdultPatterns = toWholeWordPatterns(explicitAdultKeywords);
const suggestiveAdultPatterns = toWholeWordPatterns(suggestiveAdultKeywords);

const matchesAny = (patterns: RegExp[], text: string): boolean =>
  patterns.some((pattern) => pattern.test(text));

const isAdultContent = (item: Record<string, any>): boolean => {
  if (!item) return false;

  const title = item.title || item.name || '';
  const overview = item.overview || '';

  // Explicit terms count anywhere; ambiguous ones only in the title.
  const hasAdultKeywords =
    matchesAny(explicitAdultPatterns, title) ||
    matchesAny(explicitAdultPatterns, overview) ||
    matchesAny(suggestiveAdultPatterns, title);

  // TMDB's own explicit flag is authoritative.
  return hasAdultKeywords || item.adult === true;
};

export const filterAdultContent = <T extends Record<string, any>>(items: T[], allowAdultContent: boolean = false): T[] => {
  if (allowAdultContent) return items;
  return items.filter(item => !isAdultContent(item));
};
