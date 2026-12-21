import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { activeOriginUrl } from '$lib/utils/originChoice';

/**
 * Resolves a service's base URL for the runtime that is actually running.
 *
 * A real browser tab always shares its origin with the nginx that fronts it, whichever public
 * hostname served the page - `canari.emse.fr` and `canari-emse.fr` both proxy `/api/`, `/ws` and
 * `/media/` to the same backend, so the page's own origin is ALWAYS the right answer there and an
 * env-baked absolute URL is only ever correct for ONE of the two. `window.location.origin` is
 * therefore checked FIRST for a non-Tauri browser, ahead of the env var, not merely as its fallback.
 *
 * Tauri is the one runtime where that origin is useless - `tauri://localhost` / `http://tauri.
 * localhost` never reaches the proxy - so it is the one case that still needs the env var.
 *
 * In Tauri the baked origin is the PRIMARY of an ordered pair; while the app is on the fallback
 * (`originChoice.ts`) the same path on the fallback is returned. The choice is read per call.
 *
 * Exported for its own test: Vite inlines `import.meta.env.VITE_*` at transform time, so no test
 * can make the callers below see a different baked value per case.
 */
export function resolveServiceUrl(
  envValue: string | undefined,
  devFallback: string,
  tauri: boolean = isTauriRuntime()
): string {
  if (typeof window !== 'undefined' && !tauri) return window.location.origin;
  const url = envValue?.trim();
  if (url) return activeOriginUrl(url.replace(/\/$/, '')).replace(/\/$/, '');
  return typeof window !== 'undefined' ? window.location.origin : devFallback;
}

/**
 * Returns the base URL for the core service (auth, users, payments).
 * Same-origin in any real browser; falls back to `VITE_CORE_URL` only in Tauri/mobile.
 */
export function coreUrl(): string {
  return resolveServiceUrl((import.meta as any).env?.VITE_CORE_URL, 'http://localhost:3012');
}

/**
 * Returns the base URL for the social service (posts, channels, associations).
 * Same-origin in any real browser; falls back to `VITE_SOCIAL_URL` only in Tauri/mobile.
 */
export function socialUrl(): string {
  return resolveServiceUrl((import.meta as any).env?.VITE_SOCIAL_URL, '');
}

/**
 * Returns the base URL for the chat-gateway (WebSocket, presence, admin routes).
 * Same-origin in any real browser; must be an absolute `VITE_GATEWAY_URL` in Tauri/mobile where
 * `window.location.origin` is `tauri://localhost` and does not reach the nginx proxy.
 */
export function gatewayUrl(): string {
  return resolveServiceUrl((import.meta as any).env?.VITE_GATEWAY_URL, 'http://localhost:3000');
}

/**
 * Returns the base URL for the chat-delivery service (MLS HTTP API, push, history).
 * Same-origin in any real browser; must be an absolute `VITE_DELIVERY_URL` in Tauri/mobile - see
 * {@link gatewayUrl}.
 */
export function deliveryUrl(): string {
  return resolveServiceUrl((import.meta as any).env?.VITE_DELIVERY_URL, 'http://localhost:3010');
}

/**
 * Returns the base URL for the media service (uploads, `/api/media/…`).
 * Same-origin in any real browser; must be an absolute `VITE_MEDIA_URL` in Tauri/mobile.
 */
export function mediaUrl(): string {
  return resolveServiceUrl((import.meta as any).env?.VITE_MEDIA_URL, 'http://localhost:3011');
}

/**
 * The absolute URL of a PUBLIC media object by id (`/api/media/public/<id>`), for an `<img src>`.
 *
 * THE ONE BUILDER. A relative `/api/media/public/<id>` resolves against the page origin, which in
 * the native apps is `tauri://localhost` and reaches no API: the image is a broken icon. It goes
 * through `mediaUrl()` like every other media path (same-origin on the web, `VITE_MEDIA_URL` native).
 */
export function publicMediaSrc(mediaId: string): string {
  return `${mediaUrl()}${withTrueImageName(`/api/media/public/${encodeURIComponent(mediaId)}`)}`;
}

/** A bare public-image path: `/api/media/public/<id>`, optionally with its `?v=` buster. Never a live path. */
const BARE_PUBLIC_IMAGE = /^(\/api\/media\/public\/)([A-Za-z0-9-]{1,64})(\?[^#]*)?$/;

/**
 * The TRUE NAME of a public image's address: `/api/media/public/<id>` becomes `/api/media/public/<id>.webp`
 * (query kept), because every public image is a static file and the host in front of Canari counts an
 * address with no image extension as a distinct DYNAMIC one - a page of 100 logos looked like a crawl.
 *
 * `.webp` is what every upload is stored as (`upload/public` re-encodes). An older image that kept
 * its own format is answered by media-service with a redirect to its true name, so the suffix is
 * never served as a lie. The bare address keeps working, so a stored value is NEVER rewritten: the
 * name is derived here, where the address is emitted. A path that is not a bare public-image path
 * (a live segment, an API route, an absolute URL) is returned untouched - an extension is for real
 * images only.
 */
export function withTrueImageName(path: string): string {
  const m = BARE_PUBLIC_IMAGE.exec(path);
  return m ? `${m[1]}${m[2]}.webp${m[3] ?? ''}` : path;
}

/** The five services whose origins the Tauri fetch routing treats as first-party. */
export type ApiServiceName = 'core' | 'social' | 'gateway' | 'delivery' | 'media';

/** What `apiServiceOrigins` reads, each part injectable because Vite freezes the real ones. */
export interface ApiServiceSources {
  /** Whether the Tauri runtime is the one asking; defaults to the real check. */
  tauri?: boolean;
  /** The baked `VITE_*_URL` per service; a key left out reads the real `import.meta.env`. */
  baked?: Partial<Record<ApiServiceName, string | undefined>>;
}

/**
 * The distinct origins of Canari's five services, as `fetch` sees them - what the Tauri fetch
 * routing calls first-party (`shouldUseNativeFetch`). Read per call, never cached: the base URLs
 * come from `VITE_*` values and `window.location`.
 *
 * @param sources Test seam: the runtime check and the baked values (see {@link ApiServiceSources}),
 *                since `import.meta.env.VITE_*` is inlined at transform time and cannot be varied.
 */
export function apiServiceOrigins(sources: ApiServiceSources = {}): string[] {
  const env = (import.meta as any).env ?? {};
  const tauri = sources.tauri ?? isTauriRuntime();
  const baked = (name: ApiServiceName, key: string): string | undefined =>
    sources.baked && name in sources.baked ? sources.baked[name] : env[key];
  const bases = [
    resolveServiceUrl(baked('core', 'VITE_CORE_URL'), 'http://localhost:3012', tauri),
    resolveServiceUrl(baked('social', 'VITE_SOCIAL_URL'), '', tauri),
    resolveServiceUrl(baked('gateway', 'VITE_GATEWAY_URL'), 'http://localhost:3000', tauri),
    resolveServiceUrl(baked('delivery', 'VITE_DELIVERY_URL'), 'http://localhost:3010', tauri),
    resolveServiceUrl(baked('media', 'VITE_MEDIA_URL'), 'http://localhost:3011', tauri),
  ];
  const origins = new Set<string>();
  for (const base of bases) {
    try {
      origins.add(new URL(base).origin);
    } catch {
      // An empty or relative base (`socialUrl()` has an empty dev fallback) names no origin.
    }
  }
  return [...origins];
}

/**
 * Makes an app-relative API path fetchable from the runtime that is actually running.
 *
 * On the web the app and the API share an origin, so `/api/...` resolves by itself and nothing here
 * changes. In a Tauri build the page is served from `tauri://localhost` (iOS) or
 * `http://tauri.localhost` (Android) and that same path resolves against the SHELL, not the proxy -
 * the request leaves for an origin that serves no API and the image simply never arrives. Nothing
 * throws, nothing is logged, and a component with an error fallback shows the fallback forever,
 * which is exactly how this went unnoticed on the poster editor.
 *
 * Anything already carrying a scheme is returned untouched: an absolute URL, and equally a `data:`
 * or `blob:` URL, is already the answer.
 */
export function apiAssetUrl(pathOrUrl: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(pathOrUrl)) return pathOrUrl;
  if (!pathOrUrl.startsWith('/')) return pathOrUrl;
  return `${coreUrl()}${withTrueImageName(pathOrUrl)}`;
}
