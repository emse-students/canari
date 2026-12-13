import { Log } from '$lib/utils/Log';

/** The longest shortened address kept in the DOM; the visible end fades via `.text-fade`. */
export const LINK_DISPLAY_MAX_CHARS = 80;

/**
 * The address a link is DISPLAYED as: no scheme, no `www.`, host + path + query (never the hash),
 * the trailing slash dropped. Owner decision 2026-12-13: a link shows where it goes, because hiding
 * the destination behind a word is what phishing relies on (docs/principes.md principle 1).
 *
 * The host is the one `URL` parsed, so an internationalised name stays in its punycode (`xn--`)
 * form and is NEVER decoded to Unicode: a lookalike of another domain then reads as the
 * unrelated ASCII string it really is. A userinfo part (`good.example@evil.example`) is not shown,
 * so the host displayed is always the one the request goes to. An unparsable input is returned
 * trimmed and unchanged, so nothing is ever hidden.
 */
export function shortUrlForDisplay(href: string): string {
  const raw = href.trim();
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return raw;
    const host = u.hostname.replace(/^www\./, '');
    const port = u.port ? `:${u.port}` : '';
    const path = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '');
    const out = `${host}${port}${path}${u.search}`;
    return out.length > LINK_DISPLAY_MAX_CHARS ? out.slice(0, LINK_DISPLAY_MAX_CHARS) : out;
  } catch (err) {
    Log.d('LINK_DISPLAY', `not a parsable URL, shown as typed: ${String(err)}`);
    return raw;
  }
}
