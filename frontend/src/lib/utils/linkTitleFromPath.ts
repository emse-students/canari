import { Log } from '$lib/utils/Log';

/** Words that name a kind of page, not the page: never a title, the previous segment is tried. */
const GENERIC_SEGMENTS = new Set(['index', 'view', 'page', 'home', 'default']);

/** A trailing extension that is the server's business, not part of the name. */
const PAGE_EXTENSION = /\.(?:html?|php\d?|aspx?|jsp|xhtml)$/i;

/** Long hex runs (hashes, uuids without dashes) and consonant-only runs are opaque ids. */
function looksOpaque(word: string): boolean {
  const compact = word.replace(/[-_\s]/g, '');
  if (compact.length >= 16 && /^[0-9a-f]+$/i.test(compact)) return true;
  // No vowel in a word of 5+ letters is a token ("xkcdqz"), not something to read aloud.
  return word.length >= 5 && /^[^aeiouyàâäéèêëîïôöùûüœ\d\s-]+$/i.test(word);
}

/** Decodes a segment, keeping the raw text when it is malformed. */
function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    Log.d('linkTitleFromPath: malformed percent-escape, keeping the raw segment');
    return segment;
  }
}

/**
 * A readable title for a link whose page gave none, read from the URL path alone (nothing is
 * fetched, so it is the same for every site and leaks nothing). Takes the LAST segment that is
 * not purely numeric, not a generic word (`index`, `view`, `page`, `home`, `default`) and not
 * an opaque id (16+ hex chars, or a vowel-less word of 5+ letters); drops a file extension,
 * turns `-`, `_` and `+` into spaces and capitalises the first letter. Returns null when no
 * segment qualifies, so the caller keeps its host-as-title fallback.
 *
 * @param pathname the URL pathname only - never a query string or fragment (may hold a credential).
 */
export function titleFromUrlPath(pathname: string): string | null {
  const segments = pathname.split('/').filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i--) {
    const decoded = safeDecode(segments[i]).replace(PAGE_EXTENSION, '');
    const words = decoded
      .replace(/[-_+]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!/\p{L}/u.test(words)) continue;
    if (GENERIC_SEGMENTS.has(words.toLowerCase())) continue;
    if (looksOpaque(words)) continue;
    return words.charAt(0).toLocaleUpperCase() + words.slice(1);
  }
  Log.d('linkTitleFromPath: no readable segment, falling back to the host');
  return null;
}
