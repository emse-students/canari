import { m } from '$lib/paraglide/messages';

/**
 * The canonical public web origin - the one name Canari is advertised under.
 *
 * It moved from `canari-emse.fr` to `canari.emse.fr` on 2026-09-25. The old name keeps ANSWERING
 * indefinitely, because apps already installed on a phone call it for `/api/`, `/ws` and `/media/`
 * and cannot be told otherwise - but it is no longer canonical, and no browser is meant to stay on
 * it: the user decided every web visitor is redirected off it
 * (docs/wiki/infrastructure/estate-migration.md#a-browser-cannot-follow-a-redirect-and-keep-its-state---and-the-user-took-that-cost-knowingly-2026-09-25).
 * So this is what share links, canonical tags and previews must carry.
 */
export const DEFAULT_PUBLIC_APP_ORIGIN = 'https://canari.emse.fr';

/** The name that is served for compatibility only, and is never canonical. */
export const LEGACY_PUBLIC_APP_ORIGIN = 'https://canari-emse.fr';

/**
 * Hostnames treated as in-app navigation targets (not external browser).
 *
 * `canari.emse.fr` is claimed ADDITIVELY here (phase 2 of the estate migration,
 * see docs/wiki/infrastructure/estate-migration.md#7-phase-2---the-names): both hosts stay claimed
 * for several releases, `canari-emse.fr` keeps answering indefinitely, and no date is set for
 * removing it here.
 */
export const PUBLIC_APP_HOSTS = ['canari-emse.fr', 'www.canari-emse.fr', 'canari.emse.fr'] as const;

/**
 * SPA route prefixes eligible for the rich in-app link label (chat cards) and for
 * mobile deep-link association. Navigation is NOT gated on this list - see
 * {@link NON_SPA_PATH_RE}. Keep in sync with the mobile universal-link paths.
 */
export const IN_APP_ROUTE_RE =
  /^\/(posts|forms|associations|profile|chat|shop|calendar|bookings|lives|communities|notifications|dashboard|admin|events|account|dev|c|g)(\/|$)/;

/**
 * Path prefixes on the Canari host served by the backend, not the SvelteKit SPA.
 * Links here must hard-navigate / open externally, never client-side routing.
 */
export const NON_SPA_PATH_RE = /^\/(api|internal|\.well-known)(\/|$)/;

/** True when the WebView origin must not be used for outbound share links. */
function isNonPublicWebViewOrigin(origin: string): boolean {
  return /tauri\.localhost/i.test(origin);
}

/**
 * Canonical HTTPS origin for links shared outside the app (clipboard, payment returns, etc.).
 * Never returns `tauri.localhost` on mobile/desktop Tauri builds.
 */
export function publicAppOrigin(): string {
  const fromEnv = (import.meta.env.VITE_FRONTEND_URL as string | undefined)?.trim();
  if (fromEnv) return canonicalPublicAppOrigin();

  if (typeof window !== 'undefined') {
    const origin = window.location.origin.replace(/\/$/, '');
    if (!isNonPublicWebViewOrigin(origin) && origin !== LEGACY_PUBLIC_APP_ORIGIN) return origin;
  }

  return DEFAULT_PUBLIC_APP_ORIGIN;
}

/**
 * The canonical origin a BUILD advertises, with no runtime to ask: the baked `VITE_FRONTEND_URL`,
 * or the canonical name when nothing usable was baked. The one rule behind share links
 * ({@link publicAppOrigin}) and canonical tags, sitemaps and previews (`siteOrigin` in
 * `$lib/seo/site`), so the two can never disagree.
 *
 * A build that baked the legacy apex still hands out the canonical name: these links are for OTHER
 * people, and sending them to a host every browser is redirected off adds a hop for no reason.
 * Every other baked value (dev's own origin, a preview) is left alone.
 *
 * THE PRODUCTION NAMES STAY IN THIS MODULE. Every consumer calls a function of it rather than
 * reading the two constants, so a packaged bundle carries them in this module's chunk alone - which
 * is what lets the test rig refuse a production origin anywhere else in a dev or local build.
 */
export function canonicalPublicAppOrigin(): string {
  const baked = (import.meta.env.VITE_FRONTEND_URL as string | undefined)
    ?.trim()
    .replace(/\/$/, '');
  if (baked && baked !== LEGACY_PUBLIC_APP_ORIGIN) return baked;
  return DEFAULT_PUBLIC_APP_ORIGIN;
}

/** Builds an absolute public URL for a SPA path (e.g. `/posts/abc`). */
export function publicAppUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${publicAppOrigin()}${normalized}`;
}

/**
 * True when `hostname` is a name the Canari WEB APP is served under: the public hosts, plus the
 * origin this build advertises ({@link publicAppOrigin}), which is how `dev.canari-emse.fr` stays
 * the app inside the dev estate without being the app in production.
 *
 * It is an EXACT match and never a suffix test: `archives.canari-emse.fr` (an Omeka archive),
 * `cercle.canari-emse.fr` and every other sibling subdomain are separate sites, and a wildcard
 * here rewrote their links to the current origin (a broken `canari.emse.fr/s/...` page).
 */
function isAppHostname(hostname: string): boolean {
  if ((PUBLIC_APP_HOSTS as readonly string[]).includes(hostname)) return true;
  try {
    return new URL(publicAppOrigin()).hostname === hostname;
  } catch {
    return false;
  }
}

/** True when `url` points at the public Canari web app (not API-only hosts or sibling sites). */
export function isPublicAppUrl(url: string, base?: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const resolvedBase =
      base ??
      (typeof window !== 'undefined' ? window.location.href : `${DEFAULT_PUBLIC_APP_ORIGIN}/`);
    const u = new URL(trimmed, resolvedBase);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return isAppHostname(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Normalizes a pathname (legacy `/post/{id}` -> `/posts/{id}`) and returns the in-app path
 * with query/hash. Every Canari path resolves in-app except backend endpoints
 * (see {@link NON_SPA_PATH_RE}), so a Canari link never spawns a duplicate tab/window
 * (which would open a second WebSocket session).
 */
export function normalizeInAppPathname(pathname: string, search = '', hash = ''): string | null {
  let path = pathname || '/';
  const legacyPost = path.match(/^\/post\/([^/]+)\/?$/);
  if (legacyPost) path = `/posts/${legacyPost[1]}`;

  if (NON_SPA_PATH_RE.test(path)) return null;
  return `${path}${search}${hash}`;
}

/**
 * Maps a public Canari URL to an in-app SvelteKit path, or null if unsupported.
 * Accepts legacy `/post/{id}` (singular) and redirects to `/posts/{id}`.
 */
export function inAppPathFromPublicUrl(url: string): string | null {
  try {
    const u = new URL(url.trim());
    if (!isPublicAppUrl(u.href)) return null;
    return normalizeInAppPathname(u.pathname, u.search, u.hash);
  } catch {
    return null;
  }
}

/**
 * Maps an href (absolute public URL or same-origin relative path) to an in-app route, or null.
 */
export function inAppPathFromHref(href: string, base?: string): string | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    try {
      const resolvedBase =
        base ??
        (typeof window !== 'undefined' ? window.location.href : `${DEFAULT_PUBLIC_APP_ORIGIN}/`);
      const u = new URL(trimmed, resolvedBase);
      return normalizeInAppPathname(u.pathname, u.search, u.hash);
    } catch {
      return null;
    }
  }

  return inAppPathFromPublicUrl(trimmed);
}

/** True when `href` should stay inside the SPA (not open externally). */
export function isInAppHref(href: string, base?: string): boolean {
  return inAppPathFromHref(href, base) !== null;
}

/**
 * The ONE route-label table: the first path prefix that matches names the page a card shows as its
 * title (owner decision 2026-12-13). A route not listed falls to the generic "Lien" label.
 */
const ROUTE_LABELS: ReadonlyArray<readonly [string, () => string]> = [
  ['/chat', () => m.link_label_chat()],
  ['/communities', () => m.link_label_community()],
  ['/c/join', () => m.link_label_community_invite()],
  ['/g/join', () => m.link_label_group_invite()],
  ['/notifications', () => m.link_label_notifications()],
  ['/calendar', () => m.link_label_calendar()],
  ['/shop', () => m.link_label_shop()],
  ['/posts', () => m.link_label_post()],
  ['/forms', () => m.link_label_form()],
  ['/f', () => m.link_label_form()],
  ['/associations', () => m.link_label_association()],
  ['/lists', () => m.link_label_association()],
  ['/profile', () => m.link_label_profile()],
  ['/bookings', () => m.link_label_bookings()],
  ['/lives', () => m.link_label_lives()],
  ['/events', () => m.link_label_events()],
  ['/dashboard', () => m.link_label_dashboard()],
  ['/account', () => m.link_label_account()],
  ['/admin', () => m.link_label_admin()],
];

/**
 * Short localized label naming WHAT an in-app Canari link points at. Returns null for
 * external URLs.
 *
 * It names the destination only - never the app - because every surface that shows it
 * already says Canari next to it (the preview card's badge, {@link AppLink}'s chip). A
 * label carrying the brand as well printed the word twice in the same card.
 */
export function publicAppLinkLabel(href: string, base?: string): string | null {
  const path = inAppPathFromHref(href, base);
  if (!path) return null;

  const pathname = path.split(/[?#]/)[0] || '/';
  return routeLabelOrNull(pathname) ?? m.link_label_generic();
}

/**
 * The label {@link ROUTE_LABELS} gives a pathname, or null when no entry names it - the question
 * "does this table know the page" that {@link publicAppLinkLabel} answers with the generic word.
 * The link card asks it so that a page this table does not name can be named by the page titles
 * (`canariLinkRoutes.ts`) before it falls to "Lien".
 */
export function routeLabelOrNull(pathname: string): string | null {
  if (pathname === '/') return m.link_label_home();
  for (const [prefix, label] of ROUTE_LABELS) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return label();
  }
  return null;
}
