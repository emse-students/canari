/**
 * WHICH DECORATED BACKDROP A PAGE WEARS, AND WHETHER ITS SURFACES LET IT SHOW THROUGH.
 *
 * One layer, absolutely positioned to fill the shell, sits behind the whole app (`SectionBackdrop.svelte`); this module only answers
 * from the pathname, so the layout holds no route table of its own. ONE table (`BACKDROP_ROUTES`) says, per route prefix, the TINT
 * (a section, or `neutral` for a page with no parent section) and whether the page is READ (its cards, panels and bars turn slightly
 * translucent) or WORKED ON (opaque). `PLAIN_PREFIXES` lists what stays bare. Owner decisions of 2026-12-18 and 2026-12-19
 * (`docs/wiki/decisions/2026-12-19/backdrops-on-every-page.md`): every signed-in page has a backdrop, in the tint of the section it
 * belongs to; surfaces are translucent where one reads and opaque where one fills in or administers (and on Discussions,
 * Communities and Mail, two big panels edge to edge where translucency shows nothing and costs frames on a long thread).
 */
/** The tints, in the order the tokens of `app.css` list them: nine sections and the one neutral tint of the parentless pages. */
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
  'neutral',
] as const;

export type BackdropSection = (typeof BACKDROP_SECTIONS)[number];

/** What a page wears: a tint, and whether its surfaces are translucent over it. */
export interface BackdropPage {
  section: BackdropSection;
  /** A page one READS (translucent surfaces), not one that is filled in or administered (opaque). */
  reading: boolean;
}

/**
 * The route prefix of each tint and its default surfaces. A prefix matches itself and everything under `/prefix/`.
 * The tint is the page's parent section: an event is the Agenda's, a live and a post are the Feed's, an association is
 * Communities'; a page with no parent (notifications, profile, search, the directory, admin...) is `neutral`.
 */
const BACKDROP_ROUTES: readonly (readonly [
  prefix: string,
  section: BackdropSection,
  reading: boolean,
])[] = [
  ['/posts', 'feed', true],
  ['/post', 'feed', true],
  ['/lives', 'feed', true],
  ['/live-reports', 'feed', false],
  ['/calendar', 'agenda', true],
  ['/events', 'agenda', true],
  ['/timetable', 'agenda', true],
  ['/chat', 'chat', false],
  ['/g', 'chat', false],
  ['/communities', 'communities', false],
  ['/c', 'communities', false],
  ['/associations', 'communities', true],
  ['/institutions', 'communities', true],
  ['/mail', 'mail', false],
  ['/games', 'games', true],
  ['/canaquiz', 'quiz', true],
  ['/settings', 'settings', true],
  ['/shop', 'shop', true],
  ['/account', 'shop', true],
  ['/notifications', 'neutral', true],
  ['/dashboard', 'neutral', true],
  // One's OWN profile editors (`/profile/me/<section>`: bio, birthday, associations) fill fields in; another member's profile and
  // the own profile page itself are read. Must stay before `/profile`.
  ['/profile/me', 'neutral', false],
  ['/profile', 'neutral', true],
  ['/search', 'neutral', true],
  ['/help', 'neutral', true],
  ['/directory', 'neutral', true],
  ['/documents', 'neutral', true],
  ['/lists', 'neutral', true],
  ['/forms', 'neutral', false],
  ['/bookings', 'neutral', false],
  ['/admin', 'neutral', false],
];

/**
 * The pages that stay bare: sign-in, legal, the camera, the public guest pages (a form, the CanaQuiz phone page), the VSS reporting
 * space (sober by principle), the SSR shell, the dev previews, and `/` (a redirect). Listed, not implied, so a new route is a
 * decision: `backdropSection.test.ts` fails on a route directory in neither list.
 */
export const PLAIN_PREFIXES: readonly string[] = [
  '/login',
  '/auth',
  '/legal',
  '/camera',
  '/f',
  '/q',
  '/vss',
  '/dev',
  // A transit page: it hands the person to a sibling site and leaves (the notification tap route).
  '/ecosystem',
  '/app-shell',
  '/robots.txt',
  '/sitemap.xml',
  '/.well-known',
];

/**
 * A path segment that marks a page one FILLS IN or administers (create, edit, launch, manage, the calendar's export options, an
 * association's roster with its permission toggles): opaque even under a prefix whose pages are read. One rule for every prefix, so
 * no page carries its own exception.
 *
 * ASSUMPTION: a dynamic segment (an id, a slug) is a UUID, a number or a slug, never a bare `new`, `edit`... A slug that was exactly
 * one of these words would make its page opaque, which FAILS SAFE (an opaque card is always legible); `backdropSection.test.ts`
 * pins both halves.
 */
const WORK_SEGMENTS: ReadonlySet<string> = new Set([
  'new',
  'edit',
  'create',
  'launch',
  'manage',
  'export',
  'members',
]);

function underPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** The backdrop a pathname wears, or null for a page with none (login, legal, camera, a guest page...). */
export function backdropOf(pathname: string): BackdropPage | null {
  for (const [prefix, section, reading] of BACKDROP_ROUTES) {
    if (!underPrefix(pathname, prefix)) continue;
    const working = pathname.split('/').some((segment) => WORK_SEGMENTS.has(segment));
    return { section, reading: reading && !working };
  }
  // Pure and evaluated on every navigation: it logs nothing, the layout logs the TRANSITION (`+layout.svelte`).
  return null;
}

/** Whether a page's cards, panels and bars are translucent over its backdrop. */
export function hasReadingSurfaces(page: BackdropPage | null): boolean {
  return page?.reading ?? false;
}
