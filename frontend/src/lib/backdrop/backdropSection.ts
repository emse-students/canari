/**
 * WHICH DECORATED BACKDROP A PAGE WEARS, AND WHETHER ITS SURFACES LET IT SHOW THROUGH.
 *
 * One fixed layer sits behind the whole app (`SectionBackdrop.svelte`); this module only answers two
 * questions from the pathname, so the layout holds no route table of its own:
 *
 * - `backdropSectionOf`: which of the nine sections the page belongs to, or null (no backdrop).
 * - `hasReadingSurfaces`: whether that section is a READING page, whose cards, panels and bars turn
 *   slightly translucent. Discussions, Communities and Mail are two big panels edge to edge, where a
 *   translucent surface shows almost nothing and costs frames on a long thread: they stay opaque
 *   (owner, 2026-12-18, `docs/wiki/decisions/owner-decisions-of-2026-12-18-section-backdrops.md`).
 */
import { Log } from '$lib/utils/Log';

/** The nine sections, in the order the tint tokens of `app.css` list them. */
export const BACKDROP_SECTIONS = [
  'feed',
  'agenda',
  'chat',
  'communities',
  'mail',
  'games',
  'quiz',
  'settings',
  'shop',
] as const;

export type BackdropSection = (typeof BACKDROP_SECTIONS)[number];

/** The route prefix of each section. A prefix matches itself and everything under `/prefix/`. */
const SECTION_PREFIXES: readonly (readonly [string, BackdropSection])[] = [
  ['/posts', 'feed'],
  ['/calendar', 'agenda'],
  ['/chat', 'chat'],
  ['/communities', 'communities'],
  ['/mail', 'mail'],
  ['/games', 'games'],
  ['/canaquiz', 'quiz'],
  ['/settings', 'settings'],
  ['/shop', 'shop'],
];

/** The sections whose surfaces are translucent over the backdrop. */
export const READING_SECTIONS: ReadonlySet<BackdropSection> = new Set<BackdropSection>([
  'feed',
  'agenda',
  'games',
  'quiz',
  'settings',
  'shop',
]);

/** The section a pathname belongs to, or null for a page with no backdrop (login, legal, camera...). */
export function backdropSectionOf(pathname: string): BackdropSection | null {
  for (const [prefix, section] of SECTION_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return section;
  }
  Log.d('BACKDROP', `no backdrop for ${pathname}`);
  return null;
}

/** Whether a section's cards, panels and bars are translucent over its backdrop. */
export function hasReadingSurfaces(section: BackdropSection | null): boolean {
  return section !== null && READING_SECTIONS.has(section);
}
