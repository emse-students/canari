/** The longest path+query kept in the DOM; the visible end of it fades via `.text-fade`. */
export const LINK_DISPLAY_MAX_CHARS = 80;

/** A link's displayed address in two parts: the HOST is never clipped, only the rest is bounded. */
export interface ShortUrl {
  /** The host (and non-default port) the request goes to. Empty for a non-http(s) or unparsable href. */
  host: string;
  /** Path + query (never the hash), bounded to {@link LINK_DISPLAY_MAX_CHARS}; for an unparsable href, the trimmed text. */
  rest: string;
}

function bound(text: string): string {
  return text.length > LINK_DISPLAY_MAX_CHARS ? text.slice(0, LINK_DISPLAY_MAX_CHARS) : text;
}

/**
 * Splits a link into the address it is DISPLAYED as: no scheme, no `www.`, host + non-default port,
 * then path + query (never the hash, no trailing slash). Owner decision 2026-12-13: a link shows
 * where it goes, because hiding the destination is what phishing relies on (principle 1).
 *
 * THE HOST IS NEVER CLIPPED: the end of a host is its registrable domain, so a fade on it would
 * show `accounts.google.com.sign-in...` for a link that goes to `evil.example`. Only {@link ShortUrl.rest}
 * is bounded. The host is the one `URL` parsed, so an internationalised name stays in its punycode
 * (`xn--`) form and is never decoded, and a userinfo part is never shown. A non-http(s) or unparsable
 * input (a relative path, `mailto:`, `javascript:`) is returned trimmed and bounded, so nothing is hidden.
 * The parse failure is an expected case (in-app paths), so it is not logged.
 */
export function splitShortUrl(href: string): ShortUrl {
  const raw = href.trim();
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { host: '', rest: bound(raw) };
    const host = `${u.hostname.replace(/^www\./, '')}${u.port ? `:${u.port}` : ''}`;
    const path = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '');
    return { host, rest: bound(`${path}${u.search}`) };
  } catch {
    return { host: '', rest: bound(raw) };
  }
}

/** The displayed address as one string (host + rest); see {@link splitShortUrl}. */
export function shortUrlForDisplay(href: string): string {
  const { host, rest } = splitShortUrl(href);
  return `${host}${rest}`;
}
