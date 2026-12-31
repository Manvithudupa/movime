// Verified working embed providers (re-audited December 30-31, 2026).
//
// Only sources that loaded a playable movie (TMDB 550) and TV episode
// (TMDB 1399 S1E1) inside a cross-origin iframe are kept.
//
// Removed in the December 30, 2026 audit:
// - MappleTV: showed a Cloudflare block page instead of a player.
// - VidZee: player stayed at 0:00 and never loaded a stream.
// - FilmU: redirected to Vidly, which showed a Cloudflare block page.
// - VidNest: failed at the old host, then verified again at vidnest.org and
//   was re-added on December 31, 2026.
// Added December 30, 2026: VidRock, VidFast, Vidly, and Cinezo.
// Added December 31, 2026: Vidy, VidCine, ZoryvaX, Viduki, Vidora, CineSRC,
// VidNest (vidnest.org), and frameXTV. VidFast.in, VidFast.xyz, and VidRock.to
// were added as verified mirrors of providers already in this list.
// Rejected in the December 31 audit: Vidarium, StreamFlix, and Velarium
// (Cloudflare Turnstile), Stellar (requires a referrer), and dead sites.
//
// Earlier audit (November 14, 2026): removed VidSrcRIP/SBS/ME/NL/PM/SU (dead
// or rotated domains; vidsrc.su has no TV servers), VidEasy (shut down),
// CineSrc (stuck loading; verified again at cinesrc.st on December 31, 2026),
// P-Stream (CSP frame-ancestors 'self'), and Spenflix (its new host serves a
// bot challenge instead of a player). VidFast was removed then but works again
// at vidfast.vc. VidSpark was removed in December 2026 because its domain
// (vidspark.to) no longer resolves.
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
    {
        id: 'vidy',
        name: 'Vidy',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 31, 2026: movie and TV both load inside an iframe
            movie: 'https://www.vidy.st/movie/{id}',
            tv: 'https://www.vidy.st/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'vidcine',
        name: 'VidCine',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 31, 2026: movie and TV both play inside an iframe
            movie: 'https://player.vidcine.net/embed/movie/{id}',
            tv: 'https://player.vidcine.net/embed/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'zoryvax',
        name: 'ZoryvaX',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 31, 2026: movie and TV both play inside an iframe
            movie: 'https://zoryva.me/embed/movie/{id}',
            tv: 'https://zoryva.me/embed/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'viduki',
        name: 'Viduki',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 31, 2026: movie and TV both play inside an iframe
            movie: 'https://www.viduki.net/1/movie/{id}',
            tv: 'https://www.viduki.net/1/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'vidora',
        name: 'Vidora',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 31, 2026: movie and TV both load inside an iframe
            movie: 'https://vidora.ac/movie/{id}',
            tv: 'https://vidora.ac/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'cinesrc',
        name: 'CineSRC',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 31, 2026: movie and TV both play inside an iframe
            // (TV episodes use the ?s=&e= query form, not path segments)
            movie: 'https://cinesrc.st/embed/movie/{id}',
            tv: 'https://cinesrc.st/embed/tv/{id}?s={season}&e={episode}'
        }
    },
    {
        id: 'vidnest',
        name: 'VidNest',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 31, 2026 at its new host: movie and TV both play
            movie: 'https://vidnest.org/movie/{id}',
            tv: 'https://vidnest.org/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'framextv',
        name: 'frameXTV',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 31, 2026: movie and TV both play inside an iframe
            // (may take 20-30s to start on a cold load)
            movie: 'https://framextv.app/embed/{id}?autoplay=1',
            tv: 'https://framextv.app/embed/{id}/{season}/{episode}?autoplay=1'
        }
    },
    {
        id: 'vidfastin',
        name: 'VidFast.in',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 31, 2026: mirror that redirects to vidfast.vc
            movie: 'https://vidfast.in/movie/{id}',
            tv: 'https://vidfast.in/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'vidfastxyz',
        name: 'VidFast.xyz',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 31, 2026: mirror that redirects to vidfast.vc
            movie: 'https://vidfast.xyz/movie/{id}',
            tv: 'https://vidfast.xyz/tv/{id}/{season}/{episode}'
        }
    },
    {
        id: 'vidrockto',
        name: 'VidRock.to',
        isFrench: false,
        playerType: 'embed',
        urls: {
            // verified Dec 31, 2026: mirror of VidRock (uses the /embed/ path)
            movie: 'https://vidrock.to/embed/movie/{id}',
            tv: 'https://vidrock.to/embed/tv/{id}/{season}/{episode}'
        }
    },

    // ── Removed in earlier audits ─────────────────────────────────────────
    // VidSrc family, VidEasy, P-Stream, Spenflix, MappleTV, VidZee, and
    // FilmU — see the header comment for why each was dropped. VidNest and
    // CineSrc returned at new hosts and were verified again on Dec 31, 2026.
];
