import { parseSettingsSection, settingsSectionLabel } from '$lib/settings/settingsSections';
import {
  PROFILE_SELF_SEGMENT,
  parseProfileSection,
  profileSectionLabel,
} from '$lib/profile/profileSections';
import { m } from '$lib/paraglide/messages';
import { wordingFor } from '$lib/associations/kindWording';
import { PUBLIC_SECTIONS } from '$lib/associations/publicSections';
import { ECOSYSTEM_SITES } from '$lib/navigation/ecosystemSites';
import { APP_PLACES } from '$lib/navigation/places';
import { SITE } from '$lib/seo/site';
import type { SeoMeta } from '$lib/seo/types';

/** `/associations/<slug>/edit[/<section>]` - the edit pages shared by associations, lists and institutions. */
export const ASSOCIATION_EDIT_PATH = /^\/associations\/([^/]+)\/edit(?:\/[^/]+)?$/;

/** `/associations/<slug>/<section>` - a section of the public page, built from the section keys. */
export const ASSOCIATION_SECTION_PATH = new RegExp(
  `^/associations/([^/]+)/(?:${PUBLIC_SECTIONS.join('|')})$`
);

/**
 * Every page this app does not offer to a search engine, by path prefix.
 *
 * ONE LIST, and `routes/robots.txt/+server.ts` writes its `Disallow:` lines from it. There were
 * two, and they disagreed: robots said `/profile/` and `/admin/` with a trailing slash, which
 * leaves `/profile` and `/admin` themselves crawlable, while this one said `/profile` and `/admin`
 * and left `/app-shell` out. Neither list had heard of `/directory`, `/events`, `/lists`,
 * `/settings` or `/documents` - and `/directory` is the student directory.
 *
 * A path belongs here when a crawler has nothing to gain from it, which on a SPA is every page
 * whose content arrives only after a session does. What IS offered is the sitemap
 * (`PUBLIC_SITEMAP_ENTRIES`), and nothing may be in both.
 */
export const PRIVATE_PREFIXES = [
  '/account',
  '/admin',
  // The shell nginx serves when the SSR container is unreachable: the app booting on whatever URL
  // was asked for, so it has no content and no canonical URL of its own.
  '/app-shell',
  '/auth',
  // Reservations: a member's own bookings, and spaces reached by a link that is not a search result.
  '/bookings',
  // The CanaReels camera: a device, not a page.
  '/camera',
  '/canaquiz',
  '/chat',
  '/communities',
  '/dashboard',
  '/dev',
  // The tap route of a sibling site: a transit page, no content of its own.
  '/ecosystem',
  // Help written for members of an association (a new Lydia cashier): not a search result.
  '/help',
  '/directory',
  '/documents',
  '/events',
  '/games',
  '/institutions',
  '/lists',
  '/login',
  // The bureau's queue of reported live chat lines.
  '/live-reports',
  // The school mailbox (D10): a signed-in reader's own mail.
  '/mail',
  '/notifications',
  '/profile',
  // The search page: its words come from the reader, never from a crawler.
  '/search',
  '/settings',
  // The reporting scheme: reached by whoever is looking for it inside Canari, not from a search.
  '/vss',
  // Invite links carry a one-time token and now unfurl with the real community or group name.
  // Previewing for whoever holds the link is the point; being listed in a search index is not.
  '/c/join',
  '/g/join',
] as const;

/**
 * The three pages written FOR a search result, and the only ones whose description is read by
 * anybody. The title is the same message the page renders as its heading: it was a second literal
 * here until 2026-09-14, and the two had already drifted - this file said "Conditions générales
 * d'utilisation" while the page said "Conditions Générales d'Utilisation", so the tab and the
 * `og:title` of one document disagreed on the casing of its own name.
 *
 * Lazy because a Paraglide message must be called at render time, never at module init - the same
 * reason `AppPlace.label` is a function.
 */
const LEGAL_SEO: Record<string, () => SeoMeta> = {
  '/legal/cgu': () => ({
    title: m.legal_cgu_title(),
    description: m.seo_legal_cgu_description(),
    path: '/legal/cgu',
  }),
  '/legal/privacy': () => ({
    title: m.legal_privacy_title(),
    description: m.seo_legal_privacy_description(),
    path: '/legal/privacy',
  }),
  '/legal/child-safety': () => ({
    title: m.legal_child_safety_title(),
    description: m.seo_legal_child_safety_description(),
    path: '/legal/child-safety',
  }),
  '/legal/ce-que-voit-le-serveur': () => ({
    title: m.legal_server_sees_title(),
    description: m.seo_legal_server_sees_description(),
    path: '/legal/ce-que-voit-le-serveur',
  }),
  '/legal/miconnect': () => ({
    title: m.legal_miconnect_title(),
    description: m.seo_legal_miconnect_description(),
    path: '/legal/miconnect',
  }),
};

/**
 * A page of the admin console is named for its section, prefixed so a tab can tell it from the
 * public page of the same name - `/admin/associations` and `/associations` both read "Associations"
 * otherwise.
 */
function adminTitle(section: string): string {
  return m.seo_admin_page_title({ page: section });
}

/**
 * THE NAME OF EVERY PAGE THE APP NAV DOES NOT ALREADY NAME, AND THE ONLY PLACE ANY OF THEM IS NAMED.
 *
 * `placeSeo` below covers the eight places in the sidebar, and the branches in `resolveSeoForPath`
 * cover the public pages. EVERYTHING ELSE FELL THROUGH TO `SITE.defaultTitle`: measured on dev
 * 2026-09-14, twenty of the forty static routes opened a tab reading "Canari - Mines Saint-Étienne",
 * including all thirteen admin pages, `/settings`, `/profile` and `/events`.
 *
 * Ten pages had worked around it with a `<svelte:head><title>` of their own, which is the second
 * half of the same defect: that title wins over the one `SeoHead` renders, but `og:title` and
 * `twitter:title` keep the layout's - so the document's name and its preview's name were two
 * different strings. Those ten no longer write one, `seoTitles.test.ts` fails if an eleventh
 * appears, and this table is the single owner.
 *
 * Every value is a reference to the message the page already displays, so a page's name exists
 * exactly once across the whole app. Lazy for the reason `LEGAL_SEO` is.
 */
const PAGE_TITLES: Record<string, () => string> = {
  '/help/lydia-pro': () => m.help_lydia_pro_title(),
  '/account/purchases': () => m.purchases_heading(),
  '/live-reports': () => m.bureau_live_reports_title(),
  '/admin': () => m.admin_title(),
  '/admin/agenda': () => adminTitle(m.admin_pending_agenda_label()),
  '/admin/association-requests': () => adminTitle(m.admin_assoc_requests_label()),
  '/associations/request': () => m.assoc_request_heading(),
  '/admin/app-logs': () => adminTitle(m.admin_app_logs_label()),
  '/admin/carte': () => adminTitle(m.carte_card_label()),
  '/admin/cercle': () => adminTitle(m.admin_cercle_label()),
  '/admin/read-access': () => adminTitle(m.readaccess_nav_label()),
  '/admin/legacy-cotisations': () => adminTitle(m.admin_legacy_title()),
  '/admin/moderation': () => adminTitle(m.moderation_title()),
  '/admin/profile-corrections': () => adminTitle(m.profile_corrections_nav_label()),
  '/admin/alumni-duplicates': () => adminTitle(m.alumni_duplicates_nav_label()),
  '/admin/platform': () => adminTitle(m.admin_platform_label()),
  '/admin/spaces': () => adminTitle(m.admin_spaces_title()),
  '/admin/status': () => adminTitle(m.admin_status_title()),
  '/admin/storage': () => adminTitle(m.admin_storage_label()),
  '/admin/usage': () => adminTitle(m.admin_usage_label()),
  '/admin/database': () => adminTitle(m.admin_database_label()),
  '/admin/people': () => adminTitle(m.admin_card_users_label()),
  '/admin/users': () => adminTitle(m.admin_card_users_label()),
  '/associations/new': () => m.assoc_new_heading(),
  '/auth/callback': () => m.seo_auth_callback_title(),
  '/camera': () => m.reels_camera_title(),
  '/canaquiz': () => m.canaquiz_title(),
  '/canaquiz/character': () => m.canaquiz_char_title(),
  '/canaquiz/new': () => m.canaquiz_editor_new_title(),
  '/canaquiz/play': () => m.canaquiz_game_play_title(),
  '/login': () => m.seo_login_title(),
  '/directory': () => m.directory_heading(),
  // The dev-only preview of the mail screens (a 404 in every build).
  '/dev/mail-preview': () => m.mail_title(),
  // The dev-only preview of the CanaQuiz game screens (a 404 in every build).
  '/dev/canaquiz': () => m.canaquiz_title(),
  '/documents': () => m.reviewer_docs_title(),
  '/events': () => m.events_heading(),
  '/forms/cancel': () => m.form_cancel_title(),
  '/forms/create': () => m.form_create_heading(),
  '/forms/success': () => m.form_success_title(),
  '/games': () => m.games_page_title(),
  '/games/play': () => m.minesweeper_title(),
  '/games/tutorial': () => m.minesweeper_tutorial_title(),
  '/institutions': () => m.inst_heading(),
  '/institutions/new': () => m.inst_new_create_btn(),
  '/lists': () => m.list_heading(),
  '/lists/new': () => m.list_new_create_btn(),
  '/profile': () => m.seo_profile_title(),
  // The short link a CanaQuiz QR code carries: the join screen.
  '/q': () => m.canaquiz_game_play_title(),
  '/search': () => m.search_label(),
  '/settings': () => m.settings_page_title(),
  '/settings/chiffrement': () => m.settings_encryption_guide_label(),
  '/settings/principes': () => m.settings_principles_label(),
};

function normalizePath(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  return pathname.endsWith('/') && pathname.length > 1 ? pathname.slice(0, -1) : pathname;
}

function isPrivatePath(pathname: string): boolean {
  const path = normalizePath(pathname);
  return PRIVATE_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

function placeSeo(pathname: string): SeoMeta | null {
  const path = normalizePath(pathname);
  const place = APP_PLACES.find((p) => path === p.href || path.startsWith(`${p.href}/`));
  if (!place) return null;
  return {
    title: place.label(),
    description: `${place.description()} - ${SITE.name}, ${SITE.tagline}.`,
    path: place.href,
  };
}

/**
 * The SEO of a page that belongs to the APP rather than to the public site.
 *
 * `noindex` unconditionally, and that is finer-grained than `PRIVATE_PREFIXES` on purpose: robots
 * can only speak in prefixes, so `/forms/success` - the page one sees after paying - sits under a
 * crawlable one and is still nobody's search result.
 *
 * `SITE.defaultDescription` and NOT a sentence per page: a description is read by a crawler and an
 * unfurler, both of which are told `noindex` here, so a bespoke one would be twenty sentences
 * nobody reads. The title is different - a person reads that one, in their own tab.
 */
function appPageSeo(path: string, title: string): SeoMeta {
  return { title, description: SITE.defaultDescription, path, noindex: true };
}

/**
 * Default SEO for a pathname when the page does not supply `data.seo`.
 */
export function resolveSeoForPath(pathname: string): SeoMeta {
  const path = normalizePath(pathname);

  const legal = LEGAL_SEO[path];
  if (legal) {
    return { ...legal(), noindex: false };
  }

  if (path.startsWith('/c/join/')) {
    return appPageSeo(path, m.community_join_page_title());
  }

  if (path.startsWith('/g/join/')) {
    return appPageSeo(path, m.group_join_page_title());
  }

  // The tap route of a sibling site: named for the site it opens when the registry knows it.
  if (path.startsWith('/ecosystem/')) {
    const site = ECOSYSTEM_SITES.find((s) => path === `/ecosystem/${s.id}`);
    return appPageSeo(path, site ? site.label() : m.ecosystem_tap_page_title());
  }

  // One game's replay: a page of its own, named for what it is, never for the score id it carries.
  if (path.startsWith('/games/replay/')) {
    return appPageSeo(path, m.minesweeper_replay_open());
  }

  // A player's minesweeper profile: named for what it is, never for the user id it carries.
  if (path.startsWith('/games/player/')) {
    return appPageSeo(path, m.minesweeper_player_title());
  }

  // One game's rhythm profile (a global admin's page): named for what it is, never for the score id it carries.
  if (path.startsWith('/games/profile/')) {
    return appPageSeo(path, m.minesweeper_profile_open());
  }

  // One quiz's editor: named for what it is, never for the quiz id it carries.
  if (/^\/canaquiz\/[^/]+\/edit$/.test(path)) {
    return appPageSeo(path, m.canaquiz_editor_edit_title());
  }

  // One lesson of the tutorial: named for the tutorial, never for the lesson id it carries.
  if (path.startsWith('/games/tutorial/')) {
    return appPageSeo(path, m.minesweeper_tutorial_title());
  }

  // A settings section is a page of its own, named for what it holds.
  const settingsSection = path.startsWith('/settings/')
    ? parseSettingsSection(path.slice('/settings/'.length))
    : null;
  if (settingsSection) {
    return appPageSeo(path, settingsSectionLabel(settingsSection));
  }

  // A profile section (`/profile/me/<section>`) is a page of its own, named for what it holds.
  const profilePrefix = `/profile/${PROFILE_SELF_SEGMENT}/`;
  const profileSection = path.startsWith(profilePrefix)
    ? parseProfileSection(path.slice(profilePrefix.length))
    : null;
  if (profileSection) {
    return appPageSeo(path, profileSectionLabel(profileSection));
  }

  // One person's full publication list (`/profile/<id>/posts`): named for what it holds, never for
  // the id it carries, and never indexed (an app page).
  if (/^\/profile\/[^/]+\/posts$/.test(path)) {
    return appPageSeo(path, m.profile_posts_heading());
  }

  // The tab says nothing of what the page is for: somebody else may be looking at the screen.
  if (path === '/vss' || path.startsWith('/vss/')) {
    return appPageSeo(path, SITE.name);
  }

  const pageTitle = PAGE_TITLES[path];
  if (pageTitle) {
    return appPageSeo(path, pageTitle());
  }

  if (path === '/associations' || path.startsWith('/associations/')) {
    // `/associations/new` never reaches here: `PAGE_TITLES` above is consulted first and owns it.
    // It used to be excluded by a `!== 'new'` on this line, which was a second statement that the
    // creation page is not a slug.
    // The edit page is an app page, and its KIND-specific name (association, list, institution) is
    // data the path does not carry: the page hands it over (`pageTitle`) and the server resolves
    // it (`associationEditSeo`), both from `wordingFor(...).editTitle()`. The association wording
    // is only the answer for a path nobody has resolved yet.
    if (ASSOCIATION_EDIT_PATH.test(path)) {
      return appPageSeo(path, wordingFor('association').editTitle());
    }
    // A SECTION of the public page (`/associations/<slug>/calendar`) is the same entity seen from
    // inside, never a second indexable page: the hub is the one page the sitemap offers, and a
    // section is `noindex` on the server answer too, so a crawler that finds one by a link does not
    // list it beside its hub.
    // THE SLUG IS NEVER A TITLE: it is an identifier, and this baseline is what the tab shows until
    // the page hands its real name over (`pageTitle`) or the server enriches it. The path carries no
    // kind either (association, list and institution share `/associations/<slug>`), so the baseline
    // is the neutral word, and the real name replaces it.
    const sectionMatch = path.match(ASSOCIATION_SECTION_PATH);
    if (sectionMatch) {
      return appPageSeo(path, m.seo_association_title());
    }
    if (/^\/associations\/[^/]+$/.test(path)) {
      return {
        title: m.seo_association_title(),
        description: m.seo_association_description(),
        path,
      };
    }
    return {
      title: m.assoc_list_heading(),
      description: m.seo_associations_description(),
      path: '/associations',
    };
  }

  if (path.startsWith('/posts/')) {
    return {
      title: m.seo_post_title(),
      description: m.seo_post_description(),
      path,
      ogType: 'article',
    };
  }

  // A public form's guest link unfurls like the form, and stays out of the index as an invite link
  // does: previewing for whoever holds the link is the point, being searchable is not.
  if (path.startsWith('/f/')) {
    return {
      title: m.seo_form_title(),
      description: m.seo_form_guest_description(),
      path,
      noindex: true,
    };
  }

  if (path.startsWith('/forms/')) {
    return {
      title: m.seo_form_title(),
      description: m.seo_form_description(),
      path,
    };
  }

  const fromPlace = placeSeo(path);
  if (fromPlace) {
    return { ...fromPlace, noindex: isPrivatePath(path) };
  }

  if (path === '/') {
    return {
      title: SITE.defaultTitle,
      description: SITE.defaultDescription,
      path: '/posts',
    };
  }

  return {
    title: SITE.defaultTitle,
    description: SITE.defaultDescription,
    path,
    noindex: isPrivatePath(path),
  };
}

/** Merges route-level SEO over pathname defaults. */
export function mergeSeo(base: SeoMeta, override?: Partial<SeoMeta> | null): SeoMeta {
  if (!override) return base;
  return {
    ...base,
    ...override,
    title: override.title?.trim() || base.title,
    description: override.description?.trim() || base.description,
  };
}

/**
 * What `formatDocumentTitle` appends. Exported so a caller fitting a title into a length budget
 * (`og:title`, `<title>`) can subtract it rather than restate it.
 */
export const DOCUMENT_TITLE_SUFFIX = ` - ${SITE.name}`;

/** Ensures titles end with the site name when appropriate. */
export function formatDocumentTitle(title: string): string {
  const t = title.trim();
  if (!t) return SITE.name;
  if (t.toLowerCase().includes(SITE.name.toLowerCase())) return t;
  return `${t}${DOCUMENT_TITLE_SUFFIX}`;
}
