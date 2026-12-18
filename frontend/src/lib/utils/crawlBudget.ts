/**
 * The host in front of Canari blocks an address that asks for many DIFFERENT non-static GET
 * addresses in a short time (the host's crawl protection). This is the counting rule the opening
 * tests assert against: a GET counts by its LAST PATH SEGMENT unless the path looks static (an image
 * or script extension) or sits under `/api/users`.
 */

/** What the host treats as static, so never counted. */
const STATIC_EXTENSION = /\.(?:avif|webp|png|jpe?g|gif|svg|ico|css|js|mjs|woff2?|ttf|map)$/i;

/**
 * The most distinct non-static last segments a DATA opening may cost (a sweep, a batch of reads). The
 * host blocks at about 100 per source address in a short time and people share one address, so an
 * opening spends a tenth of it.
 */
export const OPENING_CEILING = 10;

/**
 * The most distinct images ONE SCREEN of tiles may cost: a screen plus the 400 px read ahead holds
 * about 15 rows of 80 px, and a 30 ceiling lets three people open the same screen behind one address
 * (90, under the 100) - the measured case was 103 in one second from a single page.
 */
export const SCREEN_OF_IMAGES_CEILING = 30;

/** The distinct last path segments of the non-static GETs among `requests` (`"GET <url>"`-free: pass url + method). */
export function distinctDynamicSegments(
  requests: Array<{ method?: string; url: string }>
): string[] {
  const seen = new Set<string>();
  for (const { method = 'GET', url } of requests) {
    if (method.toUpperCase() !== 'GET') continue;
    const path = new URL(url, 'https://canari.invalid').pathname;
    if (path.startsWith('/api/users')) continue;
    if (STATIC_EXTENSION.test(path)) continue;
    seen.add(path.split('/').filter(Boolean).pop() ?? '');
  }
  return [...seen];
}
