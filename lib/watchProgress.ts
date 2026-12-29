import type { ContinueWatchingItem } from './store';

// Pure helpers for resolving TV season/episode targets and saved progress.
// TMDB seasons/episodes are used directly; old AniList-renumbered values that
// do not exist in TMDB are treated as invalid and skipped safely.

export interface SeasonLike {
  season_number: number;
  episode_count?: number;
}

export interface EpisodeLike {
  episode_number: number;
}

export type ProgressLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * Progress may only be loaded/saved after auth has finished loading and the
 * saved entry for this exact title loaded successfully. A failed load is not
 * the same as "no saved progress", so it must block saves entirely.
 */
export const canPersistProgress = ({
  authLoading,
  progressLoadStatus,
}: {
  authLoading: boolean;
  progressLoadStatus: ProgressLoadStatus;
}): boolean => {
  if (authLoading) return false;
  return progressLoadStatus === 'ready';
};

export const getRealSeasons = <T extends SeasonLike>(
  seasons: T[] | null | undefined
): T[] =>
  (Array.isArray(seasons) ? seasons : [])
    .filter(
      (season) =>
        season &&
        Number.isInteger(Number(season.season_number)) &&
        Number(season.season_number) > 0
    )
    .sort((a, b) => Number(a.season_number) - Number(b.season_number));

/** Latest continue-watching entry for a movie/show (there is one per title). */
export const findSavedEntry = (
  entries: ContinueWatchingItem[] | null | undefined,
  contentId: number | string | null | undefined,
  contentType: string | null | undefined
): ContinueWatchingItem | null => {
  if (!Array.isArray(entries) || contentId == null || !contentType) return null;

  const matches = entries.filter(
    (entry) =>
      entry &&
      String(entry.content_id) === String(contentId) &&
      entry.content_type === contentType
  );
  if (matches.length === 0) return null;

  return [...matches].sort(
    (a, b) =>
      new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
  )[0];
};

/** Saved entry only when it refers to the exact movie/episode being saved. */
export const findSavedProgressForTarget = (
  entries: ContinueWatchingItem[] | null | undefined,
  contentId: number | string | null | undefined,
  contentType: string | null | undefined,
  seasonNumber?: number | null,
  episodeNumber?: number | null
): ContinueWatchingItem | null => {
  const entry = findSavedEntry(entries, contentId, contentType);
  if (!entry) return null;
  if (contentType !== 'tv') return entry;

  return entry.season_number === seasonNumber &&
    entry.episode_number === episodeNumber
    ? entry
    : null;
};

/**
 * Pick the season to open:
 * 1. a season explicitly requested in the URL (if it exists in TMDB),
 * 2. the saved continue-watching season (if still valid),
 * 3. the first real TMDB season (specials/season 0 excluded).
 */
export const resolveTargetSeason = (
  seasons: SeasonLike[] | null | undefined,
  seasonFromQuery: number | undefined,
  savedEntry: ContinueWatchingItem | null
): number => {
  const realSeasons = getRealSeasons(seasons);
  const requested = Number(seasonFromQuery);
  if (
    Number.isInteger(requested) &&
    realSeasons.some((season) => Number(season.season_number) === requested)
  ) {
    return requested;
  }

  const savedSeason = Number(savedEntry?.season_number);
  if (
    savedEntry &&
    Number.isInteger(savedSeason) &&
    savedSeason > 0 &&
    realSeasons.some((season) => Number(season.season_number) === savedSeason)
  ) {
    return savedSeason;
  }

  return realSeasons.length > 0 ? Number(realSeasons[0].season_number) : 1;
};

/**
 * Pick the episode to open within a season:
 * 1. an explicitly requested URL episode valid for the requested season,
 * 2. the saved episode for this season (if still valid — resumes shows
 *    opened without URL params),
 * 3. the first episode of the season.
 */
export const resolveTargetEpisode = ({
  episodes,
  selectedSeason,
  seasonFromQuery,
  episodeFromQuery,
  savedEntry,
}: {
  episodes: EpisodeLike[] | null | undefined;
  selectedSeason: number;
  seasonFromQuery?: number;
  episodeFromQuery?: number;
  savedEntry: ContinueWatchingItem | null;
}): number => {
  const validEpisodes = (Array.isArray(episodes) ? episodes : [])
    .map((episode) => Number(episode?.episode_number))
    .filter((num) => Number.isInteger(num) && num > 0)
    .sort((a, b) => a - b);

  if (validEpisodes.length === 0) return 1;
  const firstEpisode = validEpisodes[0];

  const requestedEpisode = Number(episodeFromQuery);
  const querySeasonMatches =
    seasonFromQuery === undefined || Number(seasonFromQuery) === selectedSeason;
  if (
    Number.isInteger(requestedEpisode) &&
    requestedEpisode > 0 &&
    querySeasonMatches &&
    validEpisodes.includes(requestedEpisode)
  ) {
    return requestedEpisode;
  }

  const savedSeason = Number(savedEntry?.season_number);
  const savedEpisode = Number(savedEntry?.episode_number);
  if (
    savedEntry &&
    savedSeason === selectedSeason &&
    Number.isInteger(savedEpisode) &&
    savedEpisode > 0 &&
    validEpisodes.includes(savedEpisode)
  ) {
    return savedEpisode;
  }

  return firstEpisode;
};

export interface NextEpisodeTarget {
  seasonNumber: number;
  episodeNumber: number;
}

/**
 * Target for the manual "Next episode" button: the next episode in the
 * current season, or episode 1 of the next real season after the last episode.
 * Returns null when there is no next episode (or the season is not loaded).
 */
export const getNextEpisodeTarget = ({
  seasons,
  episodes,
  selectedSeason,
  selectedEpisode,
}: {
  seasons: SeasonLike[] | null | undefined;
  episodes: EpisodeLike[] | null | undefined;
  selectedSeason: number;
  selectedEpisode: number;
}): NextEpisodeTarget | null => {
  const validEpisodes = (Array.isArray(episodes) ? episodes : [])
    .map((episode) => Number(episode?.episode_number))
    .filter((num) => Number.isInteger(num) && num > 0)
    .sort((a, b) => a - b);
  if (validEpisodes.length === 0) return null;

  const currentIndex = validEpisodes.indexOf(selectedEpisode);
  if (currentIndex < 0) return null;
  if (currentIndex < validEpisodes.length - 1) {
    return { seasonNumber: selectedSeason, episodeNumber: validEpisodes[currentIndex + 1] };
  }

  const nextSeason = getRealSeasons(seasons).find(
    (season) => Number(season.season_number) > selectedSeason
  );
  if (!nextSeason) return null;

  return { seasonNumber: Number(nextSeason.season_number), episodeNumber: 1 };
};
