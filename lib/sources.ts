// Verified working embed providers (re-audited December 30, 2026).
//
// Only sources that loaded a playable movie (TMDB 550) and TV episode
// (TMDB 1399 S1E1) inside a cross-origin iframe are kept.
//
// Removed in the December 30, 2026 audit:
// - VidNest: redirected to a new domain and failed to render a player.
// - MappleTV: showed a Cloudflare block page instead of the player.
// - VidZee: player stayed at 0:00 and never loaded a stream.
// - FilmU: redirected to Vidly, which showed a Cloudflare block page.
// Added in the same audit: VidRock, VidFast, Vidly, and Cinezo.
//
// Earlier audit (November 14, 2026): removed VidSrcRIP/SBS/ME/NL/PM/SU (dead
// or rotated domains; vidsrc.su has no TV servers), VidEasy (shut down),
// CineSrc (stuck loading), P-Stream (CSP frame-ancestors 'self'), and
// Spenflix (its new host serves a bot challenge instead of a player). VidFast
// was removed then but works again at vidfast.vc. VidSpark was removed in
// December 2026 because its domain (vidspark.to) no longer resolves.
//
// Earlier removals (Aug 2026): MoviesAPI, GoDrive, EmbedSU, Hexa, VidSrcXyz,
// VidSrcVIP, VidSrcCC, SmashyStream, AutoEmbed, Vidify, Flicky, Vidora,
// StreamFlix, VidJoy, Frembed, SuperEmbed, and MultiEmbed.
//
// Embeds are intentionally NOT sandboxed: these providers refuse to play in a
// sandboxed iframe. Manual source switching is provided in the watch UI.
export const availableSources = [
    // ── Embed providers ───────────────────────────────────────────────────
    {
        id: 'CinemaOS',
        name: 'CinemaOS',
        isFrench: false,
        urls: {
            // .in is the live host (cinemaos.tech is DNS-blocked in some
            // regions). Its own play buttons link to these /watch routes;
            // /player is the legacy embed path.
            movie: 'https://cinemaos.in/watch/movie/{id}',
            tv: 'https://cinemaos.in/watch/tv/{id}?season={season}&episode={episode}'
        }
    },
    {
        id: 'vidrock',
        name: 'VidRock',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 30, 2026: movie and TV both play inside an iframe
            movie: 'https://vidrock.net/movie/{id}',
            tv: 'https://vidrock.net/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'vidfast',
        name: 'VidFast',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 30, 2026: movie and TV both load and play in an iframe
            movie: 'https://vidfast.vc/movie/{id}',
            tv: 'https://vidfast.vc/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'vidlink',
        name: 'VidLink',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified live Aug 2026 (renders a real <video> player)
            movie: 'https://vidlink.pro/movie/{id}',
            tv: 'https://vidlink.pro/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'vidly',
        name: 'Vidly',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 30, 2026: player works inside an iframe (it blocks
            // direct top-level opening with an "embed only" notice)
            movie: 'https://vidly.pro/movie/{id}',
            tv: 'https://vidly.pro/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'cinezo',
        name: 'Cinezo',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 30, 2026: movie and TV both play inside an iframe
            movie: 'https://player.cinezo.live/embed/movie/{id}',
            tv: 'https://player.cinezo.live/embed/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'vidrift',
        name: 'VidRift',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Nov 2026: both modes play; movie needs autoplay
            movie: 'https://embed.vidrift.net/embed/movie/{id}?autoplay=1',
            tv: 'https://embed.vidrift.net/embed/tv/{id}/{season}/{episode}?autoplay=1'
        }
    },

    // ── Removed in earlier audits ─────────────────────────────────────────
    // VidSrc family, VidEasy, CineSrc, P-Stream, Spenflix, VidNest, MappleTV,
    // VidZee, and FilmU — see the header comment for why each was dropped.
];
