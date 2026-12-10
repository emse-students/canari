/** The search page's route. */
export const SEARCH_PATH = '/search';

/**
 * The search page address for a link that still names the OLD place of the search, or null when the
 * address is a plain feed. The old places were the feed itself: `/posts?q=words` (the site's declared
 * `SearchAction`, indexed by search engines) and `/posts?search=1` (the header's magnifier of
 * 1.9.0-1.9.1). Kept so those links go on landing on a search; the words travel as `?q=`.
 */
export function searchPagePath(url: URL): string | null {
  const words = url.searchParams.get('q')?.trim() ?? '';
  const asked = url.searchParams.get('search') === '1';
  if (!words && !asked) return null;
  return words ? `${SEARCH_PATH}?q=${encodeURIComponent(words)}` : SEARCH_PATH;
}
