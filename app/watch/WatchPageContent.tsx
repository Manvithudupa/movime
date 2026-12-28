'use client';

import React, { useState, useEffect, Suspense, useRef, useCallback, useMemo } from 'react';
import { toast } from 'sonner';
import { useSearchParams, useRouter } from 'next/navigation';
import { getViewPath } from '@/lib/routes';
import Image from '@/components/ProxyImage';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { 
  fetchContentDetails, 
  fetchSeasonDetails, 
  getVideoUrl,
  TMDB_IMAGE_BASE_URL
} from '@/lib/utils';
import { loadRecommendations } from '@/lib/recommendations';
import { canPersistProgress, findSavedProgressForTarget, resolveTargetEpisode, resolveTargetSeason, type ProgressLoadStatus } from '@/lib/watchProgress';
import { fetchSettings } from '@/lib/settings';
import { availableSources } from '@/lib/sources';
import type { Movie, TVShow, Season } from '@/lib/types';
import Navbar from '@/components/Navbar';
import ShareButton from '@/components/ShareButton';
import { useAuth } from '@/components/AuthProvider';
import { useWatchlistStore, useContinueWatchingStore, type ContinueWatchingItem } from '@/lib/store';
import Footer from '@/components/Footer';
import { SkeletonWatch } from '@/components/SkeletonWatch';
import { SkeletonPageLayout } from '@/components/SkeletonPageLayout';

// Embeds are intentionally NOT sandboxed: these providers refuse to play in a
// sandboxed iframe. Broken embeds cannot be detected reliably across origins,
// so source switching is manual via the Sources controls.

// Minimal shape of the Screen Wake Lock API, which isn't part of the DOM lib.
type WakeLockSentinelLike = {
  release: () => Promise<void>;
  released: boolean;
};
type WakeLockNavigator = Navigator & {
  wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
};

function WatchPageContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { isSignedIn, isLoading: authLoading, user } = useAuth();
  const [content, setContent] = useState<Movie | TVShow | null>(null);
  const [loading, setLoading] = useState(true);
  const [currentSource, setCurrentSource] = useState(availableSources[0]);
  const [autoPlay, setAutoPlay] = useState(true);
  const [defaultQuality, setDefaultQuality] = useState('auto');

  // Apply the user's Settings once mounted — server copy (synced across
  // devices) when signed in, else localStorage. Reading localStorage during the
  // useState initializer would mismatch the server render (SSR has no
  // localStorage) and trigger a React hydration error.
  useEffect(() => {
    let cancelled = false;
    fetchSettings(!!isSignedIn).then((settings) => {
      if (cancelled) return;
      const match = availableSources.find((s) => s.id === settings.preferredSource);
      if (match) setCurrentSource(match);
      setAutoPlay(settings.autoPlay);
      setDefaultQuality(settings.defaultQuality);
    });
    return () => { cancelled = true; };
  }, [isSignedIn]);

  // Keep the device screen awake while watching. Without this, the OS sleep
  // timer (e.g. "10 minutes" in display settings) turns the screen off during
  // playback, because cross-origin iframe activity doesn't count as user
  // interaction. The Screen Wake Lock API is best-effort: it needs a secure
  // context and may be unsupported or denied, and the browser auto-releases
  // the lock whenever the tab is hidden — so re-acquire it on return.
  useEffect(() => {
    if (loading || !content) return;
    const wakeLock = typeof navigator === 'undefined'
      ? undefined
      : (navigator as WakeLockNavigator).wakeLock;
    if (!wakeLock) return;

    let sentinel: WakeLockSentinelLike | null = null;
    let disposed = false;

    const request = async () => {
      if (disposed) return;
      try {
        sentinel = await wakeLock.request('screen');
      } catch {
        // Unsupported, insecure context, or permission denied — playback still works.
      }
    };

    const handleVisibility = () => {
      // Browsers release the lock on hide; grab it again when we come back.
      if (document.visibilityState === 'visible') request();
    };

    request();
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      sentinel?.release().catch(() => {});
      sentinel = null;
    };
  }, [loading, content]);

  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [selectedEpisode, setSelectedEpisode] = useState<number>(1);
  const [seasonData, setSeasonData] = useState<Season | null>(null);
  const [tvInitialized, setTvInitialized] = useState(false);
  const [seasonReady, setSeasonReady] = useState(false);
  const [resolvedSeasonNumber, setResolvedSeasonNumber] = useState<number | null>(null);
  const [showSearch] = useState(false);
  const watchLaterCount = useWatchlistStore((s) => s.count);
  const fetchWatchlist = useWatchlistStore((s) => s.fetch);
  const upsertContinueWatching = useContinueWatchingStore((s) => s.upsert);
  const fetchSavedEntry = useContinueWatchingStore((s) => s.fetchSavedEntry);
  const [savedProgress, setSavedProgress] = useState<{
    key: string | null;
    status: ProgressLoadStatus;
    entry: ContinueWatchingItem | null;
  }>({ key: null, status: 'idle', entry: null });
  const [recommendations, setRecommendations] = useState<any[]>([]);
  const [iframeKey, setIframeKey] = useState(0);
  const contentId = searchParams.get('id');
  const contentType = searchParams.get('type') as 'movie' | 'tv';
  const seasonParamStr = searchParams.get('season');
  const episodeParamStr = searchParams.get('episode');
  const seasonFromQuery = seasonParamStr ? parseInt(seasonParamStr, 10) : undefined;
  const episodeFromQuery = episodeParamStr ? parseInt(episodeParamStr, 10) : undefined;
  const authUserId = user?.id ?? null;
  const authIdentity = authUserId ?? 'guest';
  const validContentType = contentType === 'movie' || contentType === 'tv';
  // Progress state belongs to one auth identity + one title, so a load result
  // for a previous user or title can never be used as current progress.
  const progressKey = contentId && validContentType
    ? `${authIdentity}:${contentId}:${contentType}`
    : null;
  const savedProgressMatchesKey = progressKey !== null && savedProgress.key === progressKey;
  const savedLoadStatus: ProgressLoadStatus =
    authLoading || !progressKey
      ? 'loading'
      : savedProgressMatchesKey
        ? savedProgress.status
        : 'loading';
  const savedEntryForTitle =
    savedLoadStatus === 'ready' && savedProgressMatchesKey ? savedProgress.entry : null;
  const savedLoadSettled = savedLoadStatus === 'ready' || savedLoadStatus === 'error';
  const initialSeasonQueryRef = useRef<number | undefined>(seasonFromQuery);
  const initialEpisodeQueryRef = useRef<number | undefined>(episodeFromQuery);
  const applyUrlParamsRef = useRef(true);
  const tvInitKeyRef = useRef<string | null>(null);
  const seasonRequestIdRef = useRef(0);
  const contentRequestIdRef = useRef(0);

  useEffect(() => {
    if (contentId && contentType) loadContent();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentId, contentType]);

  // Shared recommendations helper: TMDB recommendations with a discover
  // fallback when empty; cards link with their own media_type.
  useEffect(() => {
    if (!content || !contentType) {
      setRecommendations([]);
      return;
    }
    let cancelled = false;
    loadRecommendations(content as any, contentType)
      .then((recs) => {
        if (!cancelled) setRecommendations(recs.slice(0, 12));
      })
      .catch(() => {
        if (!cancelled) setRecommendations([]);
      });
    return () => { cancelled = true; };
  }, [content, contentType]);

  // Wait for auth before loading any account-scoped data. AuthProvider starts
  // with isLoading=true, so reading guest state before it resolves would mix
  // guest progress with the signed-in account's progress.
  useEffect(() => {
    if (authLoading) return;
    fetchWatchlist(!!isSignedIn);
  }, [authLoading, isSignedIn, authUserId, fetchWatchlist]);

  // Load the saved entry for the exact title being watched. The recent-list
  // fetch is capped at 20 rows, so older titles are not in it; saving 0 after
  // opening them used to wipe their progress. A failed load stays an error and
  // blocks saving instead of looking like "no saved progress".
  useEffect(() => {
    if (authLoading || !progressKey || !contentId || !validContentType) return;
    const numericContentId = Number(contentId);
    if (!Number.isSafeInteger(numericContentId) || numericContentId <= 0) return;

    let cancelled = false;
    const requestKey = progressKey;
    setSavedProgress({ key: requestKey, status: 'loading', entry: null });
    fetchSavedEntry(!!isSignedIn, numericContentId, contentType).then((result) => {
      if (cancelled) return;
      setSavedProgress({
        key: requestKey,
        status: result.status,
        entry: result.status === 'ready' ? result.entry : null,
      });
    });
    return () => { cancelled = true; };
  }, [authLoading, isSignedIn, authUserId, progressKey, contentId, contentType, validContentType, fetchSavedEntry]);

  // Reset TV resolution whenever the auth identity or title changes so the new
  // saved entry is resolved from scratch.
  useEffect(() => {
    tvInitKeyRef.current = null;
    setTvInitialized(false);
    setSeasonReady(false);
    setResolvedSeasonNumber(null);
    setSeasonData(null);
  }, [progressKey]);

  // Resolve the opening season for TV only after auth finished and the exact
  // saved entry has loaded (or failed), so a show opened without URL params
  // resumes the saved season instead of starting at S1. Old invalid renumbered
  // seasons fall back safely.
  useEffect(() => {
    if (authLoading || !content || contentType !== 'tv' || !contentId) return;
    if (!savedLoadSettled) return;
    const key = progressKey ?? `${contentId}:${contentType}`;
    if (tvInitKeyRef.current === key) return;
    tvInitKeyRef.current = key;
    const targetSeason = resolveTargetSeason(
      (content as any).seasons || [],
      applyUrlParamsRef.current ? initialSeasonQueryRef.current : undefined,
      savedEntryForTitle
    );
    setSelectedSeason(targetSeason);
    setTvInitialized(true);
  }, [authLoading, content, contentId, contentType, savedLoadSettled, savedEntryForTitle, progressKey]);

  // Fetch TMDB's real episodes for the selected season and resolve the target
  // episode (URL param > saved episode > first episode). SaveProgress waits
  // for this resolution before saving TV progress.
  useEffect(() => {
    if (!content || contentType !== 'tv' || !contentId || !tvInitialized) return;
    let cancelled = false;
    const requestId = ++seasonRequestIdRef.current;
    setSeasonData(null);
    setSeasonReady(false);
    setResolvedSeasonNumber(null);
    (async () => {
      try {
        const data = await fetchSeasonDetails(contentId, selectedSeason);
        if (cancelled || seasonRequestIdRef.current !== requestId) return;
        setSeasonData(data);
        const targetEpisode = resolveTargetEpisode({
          episodes: data?.episodes || [],
          selectedSeason,
          seasonFromQuery: applyUrlParamsRef.current ? initialSeasonQueryRef.current : undefined,
          episodeFromQuery: applyUrlParamsRef.current ? initialEpisodeQueryRef.current : undefined,
          savedEntry: savedEntryForTitle,
        });
        setSelectedEpisode(targetEpisode);
        setResolvedSeasonNumber(selectedSeason);
        setSeasonReady(true);
        applyUrlParamsRef.current = false;
      } catch (err) {
        if (!cancelled) console.error(err);
      }
    })();
    return () => { cancelled = true; };
  }, [content, contentId, contentType, selectedSeason, tvInitialized, savedEntryForTitle]);

  // Keep the URL's season/episode params in sync with the player state. Wait
  // for the season's episodes so only a validated episode is written.
  useEffect(() => {
    if (!content || !contentId || contentType !== 'tv') return;
    if (!seasonReady || resolvedSeasonNumber !== selectedSeason) return;
    const params = new URLSearchParams(searchParams.toString());
    if (
      params.get('season') === String(selectedSeason) &&
      params.get('episode') === String(selectedEpisode)
    ) {
      return;
    }
    params.set('season', String(selectedSeason));
    params.set('episode', String(selectedEpisode));
    router.replace(`/watch?${params.toString()}`, { scroll: false });
  }, [content, contentId, contentType, seasonReady, resolvedSeasonNumber, selectedSeason, selectedEpisode, searchParams, router]);

  const loadContent = async () => {
    if (!contentId || !contentType) return;
    const requestId = ++contentRequestIdRef.current;
    initialSeasonQueryRef.current = seasonFromQuery;
    initialEpisodeQueryRef.current = episodeFromQuery;
    applyUrlParamsRef.current = true;
    tvInitKeyRef.current = null;
    setTvInitialized(false);
    setSeasonReady(false);
    setResolvedSeasonNumber(null);
    setSeasonData(null);
    setSelectedSeason(1);
    setSelectedEpisode(1);
    setRecommendations([]);
    setContent(null);
    setLoading(true);
    try {
      const data = await fetchContentDetails(contentId, contentType);
      if (contentRequestIdRef.current !== requestId) return;
      setContent(data);
    } catch (err) {
      if (contentRequestIdRef.current === requestId) console.error(err);
    } finally {
      if (contentRequestIdRef.current === requestId) setLoading(false);
    }
  };

  const tvTargetReady = contentType === 'tv'
    ? tvInitialized && seasonReady && resolvedSeasonNumber === selectedSeason
    : true;

  const getCurrentVideoUrl = () => {
    if (!content || !currentSource) return '';
    if (contentType === 'tv' && !tvTargetReady) return '';
    return getVideoUrl(
      currentSource.id,
      contentId!,
      contentType,
      contentType === 'tv' ? selectedSeason : undefined,
      contentType === 'tv' ? selectedEpisode : undefined,
      defaultQuality
    );
  };

  // Called when the current movie/episode crosses the completion threshold.
  // With the autoPlay setting enabled, TV shows advance to the next episode
  // (or the next season when the current one ends).
  const handleEpisodeCompleted = useCallback(() => {
    if (!autoPlay || contentType !== 'tv') return;

    const episodes = seasonData?.episodes || [];
    const sorted = [...episodes].sort((a, b) => a.episode_number - b.episode_number);
    const currentIndex = sorted.findIndex((e: any) => e.episode_number === selectedEpisode);
    const nextEpisode = currentIndex >= 0 ? sorted[currentIndex + 1] : undefined;

    if (nextEpisode) {
      toast(`Auto-playing next episode: ${nextEpisode.name || `Episode ${nextEpisode.episode_number}`}`, {
        duration: 3000,
      });
      setSelectedEpisode(nextEpisode.episode_number);
      return;
    }

    // Last episode of the season — jump to the first available later season.
    const seasons = (content as any)?.seasons?.filter((s: any) => s.season_number > 0) || [];
    const nextSeason = seasons
      .filter((s: any) => s.season_number > selectedSeason)
      .sort((a: any, b: any) => a.season_number - b.season_number)[0];

    if (nextSeason) {
      toast(`Auto-playing Season ${nextSeason.season_number}`, { duration: 3000 });
      setSelectedSeason(nextSeason.season_number);
      setSelectedEpisode(1);
    }
  }, [autoPlay, contentType, seasonData, selectedEpisode, selectedSeason, content]);

  const savedProgressEntry = findSavedProgressForTarget(
    savedEntryForTitle ? [savedEntryForTitle] : [],
    contentId,
    contentType,
    contentType === 'tv' ? selectedSeason : undefined,
    contentType === 'tv' ? selectedEpisode : undefined
  );

  if (loading) {
    return (
      <SkeletonPageLayout
        currentView="watch"
        showSearch={showSearch}
        watchLaterCount={watchLaterCount}
        onViewChange={(view) => router.push(getViewPath(view))}
      >
        <SkeletonWatch isTV={contentType === 'tv'} />
      </SkeletonPageLayout>
    );
  }

  if (!content) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-white mb-4">Content Not Found</h1>
          <Link href="/" className="text-white hover:text-gray-300">Return to Home</Link>
        </div>
      </div>
    );
  }

  const contentTitle = contentType === 'movie' ? (content as Movie).title : (content as TVShow).name;
  const releaseYear = (() => {
    try {
      const d = contentType === 'movie' ? (content as Movie).release_date : (content as TVShow).first_air_date;
      return d ? new Date(d).getFullYear() : '';
    } catch (e) {
      console.error('Failed to parse release date:', e);
      return '';
    }
  })();

  return (
    <motion.div 
      className="min-h-screen bg-black text-white"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.4 }}
    >
      <Navbar
        currentView="watch"
        showSearch={showSearch}
        watchLaterCount={watchLaterCount}
        onViewChange={(view) => router.push(getViewPath(view))}
      />

      {/* Top bar */}
      <div className="pt-16 bg-black">
        <div className="max-w-screen-2xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex items-center gap-3">
          <Link
            href={`/details?id=${contentId}&type=${contentType}`}
            className="flex items-center gap-1.5 text-gray-400 hover:text-white transition-colors text-sm group"
          >
            <svg className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
            <span>Details</span>
          </Link>
          <span className="text-gray-600">/</span>
          <span className="text-white font-medium text-sm line-clamp-1">{contentTitle}</span>
          {contentType === 'tv' && (
            <span className="text-gray-400 text-sm shrink-0">
              S{selectedSeason} · E{selectedEpisode}
            </span>
          )}
          <div className="ml-auto flex items-center">
            <ShareButton
              title={`${contentTitle} - Movime`}
              text={`Check out ${contentTitle} on Movime`}
            />
          </div>
        </div>
      </div>

      {/* Player area */}
      <div className="bg-black w-full">
        <div className="max-w-screen-2xl mx-auto">
          {/* Compact manual source switcher above the player on mobile/tablet */}
          <div className="xl:hidden px-4 sm:px-6 py-3 border-b border-white/10">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-white">Source: {currentSource.name}</span>
              <span className="text-[10px] text-gray-500 uppercase tracking-wider">Manual switch</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {availableSources.map((source) => (
                <button
                  key={source.id}
                  type="button"
                  onClick={() => { setCurrentSource(source); setIframeKey((value) => value + 1); }}
                  aria-pressed={currentSource.id === source.id}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all duration-200 ${
                    currentSource.id === source.id
                      ? 'border-white bg-white/20 text-white'
                      : 'border-white/10 bg-white/5 text-gray-400 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {source.name}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-gray-500 mt-2">Select another source if playback doesn&apos;t start.</p>
          </div>
          <div className="flex flex-col xl:flex-row gap-0">
            {/* Player */}
            <div className="flex-1 min-w-0">
              <div className="aspect-video w-full bg-black">
              {getCurrentVideoUrl() ? (
                <iframe
                  key={iframeKey}
                  src={getCurrentVideoUrl()}
                  className="w-full h-full"
                  allowFullScreen
                  // SECURITY: never leak the full watch URL (or anything else)
                  // to third-party embed providers via the Referer header.
                  allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; web-share"
                  referrerPolicy="no-referrer"
                  loading="lazy"
                  title="Player"
                  style={{ border: 'none', background: '#000' }}
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-gray-400">Loading video…</div>
              )}
               </div>
            </div>

            {/* Sources sidebar */}
            <div className="w-full xl:w-80 shrink-0 bg-black border-t xl:border-t-0 xl:border-l border-white/10">
              <div className="p-4 border-b border-white/10">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-sm font-semibold text-white flex items-center gap-2">
                    <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12h14M12 5l7 7-7 7" />
                    </svg>
                    Sources
                  </span>
                  <span className="text-[10px] text-gray-500 uppercase tracking-wider">Manual switch</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {availableSources.map((source) => (
                    <button
                      key={source.id}
                      type="button"
                      onClick={() => { setCurrentSource(source); setIframeKey((value) => value + 1); }}
                      aria-pressed={currentSource.id === source.id}
                      className={`relative px-3 py-1.5 rounded-lg text-xs font-medium border transition-all duration-200 ${
                        currentSource.id === source.id
                          ? 'border-white bg-white/20 text-white'
                          : 'border-white/10 bg-white/5 text-gray-400 hover:bg-white/10 hover:text-white'
                      }`}
                      title={source.playerType === 'native' ? 'Native player - no ads' : 'Third-party embed - ads may appear'}
                    >
                      <span>{source.name}</span>
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-gray-500 mt-3 leading-relaxed">
                  Select another source if this one doesn&apos;t load or has low quality. Automatic switching is not available.
                </p>

                {/* Ad-blocker tip */}
                <div className="mt-4 p-3 bg-blue-500/10 border border-blue-500/20 rounded-lg">
                  <div className="flex items-start gap-2">
                    <svg className="w-4 h-4 text-blue-400 mt-0.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m0 4h.01M20.5 12a8.5 8.5 0 11-17 0 8.5 8.5 0 0117 0zm-8.5-6h.01M12 9v4" />
                    </svg>
                    <p className="text-[11px] text-blue-300/80 leading-relaxed">
                      These sources use third-party embeds which may show ads. For the best experience, 
                      install <strong>uBlock Origin</strong> (free ad blocker) in your browser.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Content below player */}
      <div className="max-w-screen-2xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        {/* Info row */}
        <div className="flex flex-col sm:flex-row gap-8">
          {/* Poster */}
          {/* Save progress on first load, on a timer while watching, and when episode changes */}
      <SaveProgress 
        contentId={contentId!}
        contentType={contentType}
        content={content}
        contentTitle={contentTitle}
        seasonData={seasonData}
        selectedSeason={selectedSeason}
        selectedEpisode={selectedEpisode}
        isSignedIn={isSignedIn}
        upsertContinueWatching={upsertContinueWatching}
        onEpisodeCompleted={handleEpisodeCompleted}
        authLoading={authLoading}
        progressLoadStatus={savedLoadStatus}
        targetReady={tvTargetReady}
        savedEntry={savedProgressEntry}
      />

      {content.poster_path && (
            <div className="flex-shrink-0 w-32 sm:w-36 mx-auto sm:mx-0">
              <div className="relative aspect-[2/3] rounded-lg overflow-hidden">
                <Image
                  src={`${TMDB_IMAGE_BASE_URL}${content.poster_path}`}
                  alt={contentTitle}
                  fill
                  className="object-cover"
                  sizes="144px"
                />
              </div>
            </div>
          )}

          {/* Info */}
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold mb-2">{contentTitle}</h1>
            <div className="flex flex-wrap items-center gap-3 text-sm text-gray-400 mb-4">
              {releaseYear && <span>{releaseYear}</span>}
              {content.vote_average > 0 && <span>★ {content.vote_average.toFixed(1)}</span>}
              {'number_of_seasons' in content && content.number_of_seasons && (
                <span>{content.number_of_seasons} Season{content.number_of_seasons > 1 ? 's' : ''}</span>
              )}
            </div>
            <p className="text-gray-300 text-sm leading-relaxed line-clamp-4">{content.overview}</p>
            {/* Genre tags */}
            {content.genres && content.genres.length > 0 && (
              <div className="flex flex-wrap gap-2 mt-4">
                {content.genres.map((genre: any) => (
                  <span key={genre.id} className="px-3 py-1 bg-white/5 border border-white/10 rounded-full text-xs text-gray-300">
                    {genre.name}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Episode Selector for TV */}
        {contentType === 'tv' && (
          <div>
            {/* Season tabs are kept outside the episodes block so users can always
                switch seasons, even when the currently selected season has no episodes. */}
            {(() => {
              const availableSeasons = (content as any).seasons?.filter((s: any) => s.season_number > 0) || [];
              const seasonCount = availableSeasons.length || 1;
              if (seasonCount <= 1) return null;
              return (
                <div className="flex flex-wrap gap-2 mb-4">
                  {/* Map over the real seasons so non-contiguous season numbers
                      (e.g. 1 and 3 without a 2) still select correctly. */}
                  {availableSeasons.map((s: any) => (
                    <button
                      key={s.season_number}
                      onClick={() => setSelectedSeason(s.season_number)}
                      className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                        selectedSeason === s.season_number
                          ? 'bg-white text-black'
                          : 'bg-white/10 text-gray-300 hover:bg-white/20'
                      }`}
                    >
                      S{s.season_number}
                    </button>
                  ))}
                </div>
              );
            })()}

            {seasonData?.episodes && seasonData.episodes.length > 0 && (
              <>
                <h2 className="text-lg font-semibold mb-3">Episodes - Season {selectedSeason}</h2>
            <div className="episodes-slider group relative">
              <div className="overflow-x-auto scrollbar-hide">
                <div className="flex gap-4 pb-4" style={{ width: 'max-content' }}>
                  {seasonData.episodes.map((ep: any) => {
                    const isActive = selectedEpisode === ep.episode_number;
                    return (
                      <div
                        key={ep.episode_number}
                        onClick={() => setSelectedEpisode(ep.episode_number)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedEpisode(ep.episode_number);
                          }
                        }}
                        className={`group/card flex-shrink-0 w-56 sm:w-64 rounded-xl overflow-hidden text-left cursor-pointer border transition-all duration-300 focus-visible:outline-none focus-visible:border-white focus-visible:ring-2 focus-visible:ring-white/40 ${
                          isActive
                            ? 'border-white bg-white/10'
                            : 'border-white/10 bg-white/[0.03] hover:border-white/30 hover:bg-white/[0.06]'
                        }`}
                      >
                        <div className="relative aspect-video bg-black">
                          {ep.still_path ? (
                            <Image
                              src={`${TMDB_IMAGE_BASE_URL}${ep.still_path}`}
                              alt={ep.name || `Episode ${ep.episode_number}`}
                              fill
                              className="object-cover group-hover/card:scale-105 transition-transform duration-300"
                              sizes="256px"
                            />
                          ) : (
                            <div className="flex items-center justify-center h-full text-gray-500">
                              <svg className="w-8 sm:w-10 h-8 sm:h-10" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
                              </svg>
                            </div>
                          )}

                          {isActive && (
                            <div className="absolute top-2 left-2 z-10 bg-white text-black text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wide">
                              Now Playing
                            </div>
                          )}
                          <div className="absolute top-2 right-2 bg-black/80 backdrop-blur-sm rounded-lg px-2 py-1 text-xs font-semibold">
                            E{ep.episode_number}
                          </div>

                          <div className="absolute inset-0 bg-black/50 opacity-0 group-hover/card:opacity-100 transition-opacity duration-300 flex items-center justify-center">
                            <div className="bg-white rounded-full p-2.5 transform scale-75 group-hover/card:scale-100 transition-transform duration-300">
                              <svg className="w-6 h-6 text-black ml-0.5" fill="currentColor" viewBox="0 0 20 20">
                                <path d="M8 5v10l7-5z" />
                              </svg>
                            </div>
                          </div>
                        </div>

                        <div className="p-3">
                          <h3 className="font-semibold text-sm line-clamp-1">
                            {ep.name || `Episode ${ep.episode_number}`}
                          </h3>
                          <div className="flex items-center gap-2 text-xs text-gray-400 mt-1">
                            {ep.air_date && (
                              <span>{new Date(ep.air_date).getFullYear()}</span>
                            )}
                            {ep.runtime && (
                              <span>{ep.runtime} min</span>
                            )}
                            {ep.vote_average > 0 && (
                              <span>★ {ep.vote_average.toFixed(1)}</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="absolute top-1/2 -left-4 transform -translate-y-1/2 scroll-button">
                <button
                  onClick={(e) => {
                    e.preventDefault();
                    const container = e.currentTarget.parentElement?.parentElement?.querySelector('.overflow-x-auto');
                    container?.scrollBy({ left: -400, behavior: 'smooth' });
                  }}
                  aria-label="Previous episodes"
                  className="bg-black/80 hover:bg-black text-white rounded-full p-3 shadow-xl backdrop-blur-sm border border-white/20 hover:scale-110 transition-all duration-200"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                  </svg>
                </button>
              </div>

              <div className="absolute top-1/2 -right-4 transform -translate-y-1/2 scroll-button">
                <button
                  onClick={(e) => {
                    e.preventDefault();
                    const container = e.currentTarget.parentElement?.parentElement?.querySelector('.overflow-x-auto');
                    container?.scrollBy({ left: 400, behavior: 'smooth' });
                  }}
                  aria-label="Next episodes"
                  className="bg-black/80 hover:bg-black text-white rounded-full p-3 shadow-xl backdrop-blur-sm border border-white/20 hover:scale-110 transition-all duration-200"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                  </svg>
                </button>
              </div>
            </div>
              </>
            )}
          </div>
        )}

        {/* Recommendations */}
        {recommendations.length > 0 && (
          <div>
            <h2 className="text-lg font-semibold mb-4">You Might Also Like</h2>
            <div className="flex overflow-x-auto scrollbar-hide gap-4 pb-4">
              {recommendations.slice(0, 10).map((rec: any) => {
                const recTitle = rec.title || rec.name || '';
                const recPoster = rec.poster_path;
                const recType = rec.media_type === 'movie' || rec.media_type === 'tv' ? rec.media_type : contentType;
                return (
                  <Link
                    key={`${recType}-${rec.id}`}
                    href={`/details?id=${rec.id}&type=${recType}`}
                    className="group flex-shrink-0 w-36"
                  >
                    <div className="relative aspect-[2/3] rounded-lg overflow-hidden bg-black">
                      {recPoster ? (
                        <Image
                          src={`${TMDB_IMAGE_BASE_URL}${recPoster}`}
                          alt={recTitle}
                          fill
                          className="object-cover group-hover:scale-105 transition-transform duration-300"
                          sizes="144px"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-gray-600 text-xs">No Image</div>
                      )}
                    </div>
                    <p className="text-xs text-gray-400 mt-1 line-clamp-2 group-hover:text-white transition-colors">{recTitle}</p>
                  </Link>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <Footer />
    </motion.div>
  );
}

// Component to save watch progress for the continue watching feature.
//
// Playback happens inside a cross-origin iframe, so the actual video position
// can't be read directly. Instead we track how long the user actively keeps the
// watch page open (tab visible AND focused) and compare that against the
// content's runtime (from TMDB) to derive a progress percentage.
//
// IMPORTANT: saved progress for the exact movie/episode is loaded BEFORE the
// first save. Opening a page never lowers progress or clears is_completed, and
// saves wait until auth is ready, the exact saved entry loaded successfully,
// and TV season/episode resolution finished.
function SaveProgress({
  contentId,
  contentType,
  content,
  contentTitle,
  seasonData,
  selectedSeason,
  selectedEpisode,
  isSignedIn,
  upsertContinueWatching,
  onEpisodeCompleted,
  authLoading,
  progressLoadStatus,
  targetReady,
  savedEntry,
}: {
  contentId: string;
  contentType: 'movie' | 'tv';
  content: Record<string, any>;
  contentTitle: string;
  seasonData: Season | null;
  selectedSeason: number;
  selectedEpisode: number;
  isSignedIn: boolean;
  upsertContinueWatching: (item: Record<string, any>, isSignedIn: boolean) => Promise<void>;
  onEpisodeCompleted: () => void;
  authLoading: boolean;
  progressLoadStatus: ProgressLoadStatus;
  targetReady: boolean;
  savedEntry: ContinueWatchingItem | null;
}) {
  const progressReady = canPersistProgress({ authLoading, progressLoadStatus });
  // Fallback runtimes when TMDB doesn't provide one (minutes).
  const DEFAULT_MOVIE_MINUTES = 120;
  const DEFAULT_EPISODE_MINUTES = 45;
  // Watching 90% of the runtime counts as "completed" (credits roll etc).
  const COMPLETION_THRESHOLD = 0.9;
  const SAVE_INTERVAL_MS = 15 * 1000;

  const watchedSecondsRef = useRef(0);
  const lastTickRef = useRef(Date.now());
  const completedRef = useRef(false);
  const initializedRef = useRef(false);
  // Identifies the movie/episode the accumulated watch time belongs to, so a
  // save can never write the previous episode's watch time onto a new one.
  const targetKeyRef = useRef('');
  const savedEntryRef = useRef(savedEntry);
  savedEntryRef.current = savedEntry;

  const targetKey = `${contentType}:${contentId}:${
    contentType === 'tv' ? selectedSeason : ''
  }:${contentType === 'tv' ? selectedEpisode : ''}`;

  // Runtime (seconds) of the current movie/episode, derived from TMDB data with
  // a sensible fallback so the progress bar is always meaningful.
  const durationSeconds = useMemo(() => {
    if (!content) return 0;
    let minutes = 0;
    if (contentType === 'tv') {
      const episode = seasonData?.episodes?.find((e: any) => e.episode_number === selectedEpisode);
      minutes = episode?.runtime || (content as any).episode_run_time?.[0] || DEFAULT_EPISODE_MINUTES;
    } else {
      minutes = (content as any).runtime || DEFAULT_MOVIE_MINUTES;
    }
    return Math.max(minutes, 1) * 60;
  }, [content, contentType, seasonData, selectedEpisode]);

  // Latest props, read through a ref so the interval/cleanup closures stay
  // stable while still seeing fresh values without restarting timers.
  const latest = useRef({
    contentId, contentType, content, contentTitle, seasonData,
    selectedSeason, selectedEpisode, isSignedIn, upsertContinueWatching,
    onEpisodeCompleted, progressReady, targetReady, durationSeconds,
  });
  latest.current = {
    contentId, contentType, content, contentTitle, seasonData,
    selectedSeason, selectedEpisode, isSignedIn, upsertContinueWatching,
    onEpisodeCompleted, progressReady, targetReady, durationSeconds,
  };

  const saveProgress = useCallback((allowAdvance = true) => {
    const {
      contentId: cId, contentType: cType, content: c, contentTitle: cTitle, seasonData: sData,
      selectedSeason: sSeason, selectedEpisode: sEpisode, isSignedIn: signedIn,
      upsertContinueWatching: upsert, onEpisodeCompleted: onCompleted,
      progressReady: isProgressReady, targetReady: isReady, durationSeconds: duration,
    } = latest.current;

    if (!cId || !c) return;
    // Never save until auth finished, the exact saved entry loaded, TV target
    // resolved, and target init finished. A failed saved-entry load is not
    // "no progress" — it blocks saving entirely.
    if (!isProgressReady || !isReady || !initializedRef.current) return;
    if (String(c.id) !== String(cId)) return;
    if (targetKeyRef.current !== targetKey) return;

    // Use accumulated seconds directly (without clamping down to duration) so
    // an existing saved progress can never be lowered by opening the page.
    const elapsed = Math.max(0, Math.floor(watchedSecondsRef.current));
    const percentage = duration > 0
      ? Math.min(Math.round((elapsed / duration) * 100), 100)
      : 0;
    const completed = completedRef.current || elapsed >= duration * COMPLETION_THRESHOLD;

    if (completed && !completedRef.current) {
      completedRef.current = true;
      if (allowAdvance) onCompleted();
    }

    const episode = cType === 'tv'
      ? sData?.episodes?.find((e: any) => e.episode_number === sEpisode)
      : undefined;

    upsert({
      content_id: parseInt(cId, 10),
      content_type: cType,
      title: cTitle,
      poster_path: c.poster_path || null,
      backdrop_path: c.backdrop_path || null,
      season_number: cType === 'tv' ? sSeason : null,
      episode_number: cType === 'tv' ? sEpisode : null,
      episode_title: cType === 'tv' ? (episode?.name || null) : null,
      progress_seconds: elapsed,
      duration_seconds: duration,
      progress_percentage: completed ? 100 : percentage,
      is_completed: completed,
    }, signedIn);
  }, []);

  // Reset tracking when the target movie/episode changes. The next effect
  // loads saved progress (if any) before marking the target initialized.
  useEffect(() => {
    initializedRef.current = false;
    completedRef.current = false;
    watchedSecondsRef.current = 0;
    lastTickRef.current = Date.now();
    targetKeyRef.current = targetKey;
  }, [targetKey]);

  // Load the saved entry for this exact movie/episode first, then allow saves.
  // No save runs here for an existing entry, so merely opening the page never
  // modifies saved progress or clears is_completed. Wait for auth to finish
  // and for the exact saved-entry load to succeed before initializing at all.
  useEffect(() => {
    if (!progressReady) {
      initializedRef.current = false;
      return;
    }
    if (!targetReady) return;
    if (targetKeyRef.current !== targetKey) {
      targetKeyRef.current = targetKey;
      watchedSecondsRef.current = 0;
      completedRef.current = false;
    }

    const saved = savedEntryRef.current;
    watchedSecondsRef.current = saved ? Math.max(0, Number(saved.progress_seconds) || 0) : 0;
    completedRef.current = Boolean(saved?.is_completed);
    lastTickRef.current = Date.now();
    initializedRef.current = true;

    if (saved) return;

    // Brand-new target: create the Continue Watching entry after initialization.
    const initialSave = setTimeout(() => saveProgress(), 0);
    return () => clearTimeout(initialSave);
  }, [progressReady, targetReady, targetKey, saveProgress]);

  // Interval tick: accumulate active watch time and persist progress, plus a
  // final save when the tab is hidden and when the page unmounts.
  useEffect(() => {
    const tick = () => {
      const now = Date.now();
      // Only count time while initialized, ready, visible and focused.
      if (initializedRef.current && latest.current.targetReady && latest.current.progressReady) {
        if (document.visibilityState === 'visible' && document.hasFocus()) {
          watchedSecondsRef.current += (now - lastTickRef.current) / 1000;
        }
      }
      lastTickRef.current = now;
      saveProgress();
    };

    const interval = setInterval(tick, SAVE_INTERVAL_MS);

    const handleVisibility = () => {
      const now = Date.now();
      if (document.visibilityState === 'hidden') {
        if (initializedRef.current && latest.current.targetReady && latest.current.progressReady) {
          watchedSecondsRef.current += (now - lastTickRef.current) / 1000;
        }
        lastTickRef.current = now;
        saveProgress();
      } else {
        lastTickRef.current = now;
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
      // Final save so progress up to navigation is persisted (no auto-advance
      // while the page is tearing down). Never saves before initialization.
      const now = Date.now();
      if (
        document.visibilityState === 'visible' &&
        initializedRef.current &&
        latest.current.targetReady &&
        latest.current.progressReady
      ) {
        watchedSecondsRef.current += (now - lastTickRef.current) / 1000;
      }
      saveProgress(false);
    };
  }, [saveProgress]);

  return null;
}

export default function WatchPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-black" />}>
      <WatchPageContent />
    </Suspense>
  );
}
