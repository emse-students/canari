import { m } from '$lib/paraglide/messages';
import { resolveSeoForPath } from '$lib/seo/resolve';
import { SITE } from '$lib/seo/site';
import { routeLabelOrNull } from '$lib/utils/publicAppUrl';

/**
 * The glyph of a link card for a page with no picture of its own: the SECTION's icon, so a card for
 * the agenda and a card for the games no longer wear the same logo. A key, not a component, so this
 * module stays free of any UI import; `CanariLinkPreviewMedia` owns the key-to-glyph table.
 */
export type LinkIconKey =
  | 'house'
  | 'newspaper'
  | 'users'
  | 'message-circle'
  | 'mail'
  | 'bell'
  | 'calendar'
  | 'clipboard-list'
  | 'calendar-clock'
  | 'shopping-bag'
  | 'gamepad'
  | 'sparkles'
  | 'settings'
  | 'user'
  | 'shield'
  | 'search'
  | 'radio'
  | 'building'
  | 'file-text'
  | 'camera'
  | 'circle-help'
  | 'contact'
  | 'layout-dashboard'
  | 'log-in';

/**
 * The icon of each section, by path prefix: the first match wins, so a more specific prefix goes
 * before its parent. EVERY route of the app must reach one (`canariLinkRoutes.coverage.test.ts`
 * walks the route tree), which is what stops a new section from showing the generic logo.
 */
const SECTION_ICONS: ReadonlyArray<readonly [string, LinkIconKey]> = [
  ['/posts', 'newspaper'],
  ['/post', 'newspaper'],
  ['/communities', 'users'],
  ['/c', 'users'],
  ['/chat', 'message-circle'],
  ['/g', 'message-circle'],
  ['/mail', 'mail'],
  ['/notifications', 'bell'],
  ['/calendar', 'calendar'],
  ['/timetable', 'calendar-clock'],
  ['/events', 'calendar'],
  ['/forms', 'clipboard-list'],
  ['/f', 'clipboard-list'],
  ['/bookings', 'calendar-clock'],
  ['/shop', 'shopping-bag'],
  ['/account', 'shopping-bag'],
  ['/games', 'gamepad'],
  ['/canaquiz', 'sparkles'],
  ['/dev/canaquiz', 'sparkles'],
  ['/q', 'sparkles'],
  ['/settings', 'settings'],
  ['/profile', 'user'],
  ['/admin', 'shield'],
  ['/search', 'search'],
  ['/lives', 'radio'],
  ['/associations', 'building'],
  ['/lists', 'building'],
  ['/institutions', 'building'],
  ['/legal', 'file-text'],
  ['/documents', 'file-text'],
  ['/camera', 'camera'],
  ['/help', 'circle-help'],
  ['/directory', 'contact'],
  ['/dashboard', 'layout-dashboard'],
  ['/dev', 'layout-dashboard'],
  ['/ecosystem', 'layout-dashboard'],
  ['/login', 'log-in'],
  ['/auth', 'log-in'],
  ['/app-shell', 'house'],
];

/**
 * Pages whose card must look like nothing (the rule of `seo/resolve.ts` for the VSS tab: someone
 * else may be looking at the screen, and a link may sit in a chat they can read): the brand name
 * and no glyph. The reporting scheme and the bureau's reported live lines.
 */
const NEUTRAL_PREFIXES: readonly string[] = ['/vss', '/live-reports'];

/** True for a page that must not announce itself in a card. */
export function isNeutralRoute(pathname: string): boolean {
  return NEUTRAL_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

/** The section icon of a pathname, or null for a path no section owns (the root is the house). */
export function routeIconFor(pathname: string): LinkIconKey | null {
  if (isNeutralRoute(pathname)) return null;

  if (pathname === '/' || pathname === '') return 'house';
  for (const [prefix, icon] of SECTION_ICONS) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return icon;
  }
  return null;
}

/**
 * The pages the SEO titles leave to the site default because their tab is the section's: named for
 * the section instead, by path prefix (a game's id never becomes a name). The shell is the app
 * booting on whatever address was asked for, so it is the home.
 */
const SECTION_NAMES: ReadonlyArray<readonly [string, () => string]> = [
  ['/canaquiz', () => m.canaquiz_title()],
  ['/app-shell', () => m.link_label_home()],
];

/**
 * The name a card shows for a page, or null when the app names no such page.
 *
 * Two owners, in this order: the short label table of `publicAppUrl` (the owner's wording of
 * 2026-12-13: "Agenda", "Boutique"...), then the page titles the tab already shows
 * (`resolveSeoForPath`, which `seoTitles.test.ts` keeps complete for every static route, settings
 * and profile sections included). A title equal to the site default is the SEO table saying "I do
 * not know this page", not a name.
 */
export function routeNameFor(pathname: string): string | null {
  if (isNeutralRoute(pathname)) return SITE.name;
  const label = routeLabelOrNull(pathname);
  if (label) return label;
  const title = resolveSeoForPath(pathname).title;
  if (title && title !== SITE.defaultTitle) return title;
  for (const [prefix, name] of SECTION_NAMES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return name();
  }
  return null;
}
