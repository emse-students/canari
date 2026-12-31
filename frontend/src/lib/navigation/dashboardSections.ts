/**
 * THE MENU (route `/dashboard`, named "Tableau de bord" until the owner's 2026-12-09 rename): THE APP'S
 * ONE HUB, ITS GROUPS, ITS ENTRIES AND WHO SEES EACH.
 *
 * On a phone it is the last tab and the ONLY way to Associations, Boutique, Formulaires,
 * Reservations and Administration; on a desktop it is the rail's last place and the way to the same
 * Boutique, Formulaires and Reservations (`desktopNav: false` in `places.ts`): it is the app's
 * menu. Since 2026-12-09 the campus and service entries are a GRID of icon tiles (`layout: 'grid'`),
 * Facebook-Menu style; Notifications is not among them, it is the bell. It was a launcher of tiles, buttons calling `goto` and a theme toggle; it is now one
 * `SectionHub` per group, rows as real links, the same shape on a phone and on a desktop
 * (docs/wiki/frontend/section-navigation.md, UI-1 of the 2026-10-16 UI redesign audit).
 *
 * ONE table, read by the page and by its test, so a row and the rule that shows it are one
 * decision. This table only LINKS: who may OPEN a page is each page's own guard, unchanged here.
 * The directory is a row for EVERY signed-in reader since 2026-11-13 (owner): it was linked to staff
 * only, though the server always answered any signed-in member (D18, no border between spaces).
 *
 * Every fact below is already held when the page renders or arrives from a probe the page made
 * before this hub existed - no row costs a request of its own.
 */
import type { Component } from 'svelte';
import {
  BookUser,
  Building2,
  CalendarClock,
  PartyPopper,
  CalendarRange,
  Download,
  ClipboardList,
  FolderOpen,
  Flag,
  Gamepad2,
  Landmark,
  LogOut,
  Settings,
  Shield,
  ShieldCheck,
  ShoppingBag,
  Trophy,
  UserRound,
  Users,
} from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { MenuOrg } from './menuFacts.svelte';
import { groupAssociationsForSelect } from '$lib/associations/selectGroups';
import { editSectionHref } from '$lib/associations/editSections';
import type { AdminScopeLabels } from '$lib/admin/access';
import type { HubRow } from '$lib/components/navigation/breadcrumb';

/**
 * The groups, top to bottom. Identity, the two tile groups and Compte read nothing a probe returns and draw on
 * the first frame - Compte above all: SIGN-OUT IS ALWAYS REACHABLE, whatever a probe does, even one
 * that never answers. The probed groups (managed associations, administration, the reviewer's
 * documents) sit between Explorer and Compte and draw once every probe has SETTLED - answered,
 * failed or given up - all at once, never a row at a time, and with no space reserved for them, so
 * their arrival can only push Compte DOWN (a reserved row collapsing for a member pulled sign-out up
 * under a finger aimed at settings).
 */
export type DashboardGroupKey =
  | 'identity'
  | 'campus'
  | 'services'
  | 'managed'
  | 'managedLists'
  | 'managedInstitutions'
  | 'admin'
  | 'review'
  | 'account';

/** The managed groups, one per kind: each under its own heading, never mixed. */
type ManagedKey = 'managed' | 'managedLists' | 'managedInstitutions';

const MANAGED_KEYS: readonly DashboardGroupKey[] = [
  'managed',
  'managedLists',
  'managedInstitutions',
];

/** The groups drawn before the probes settle: they read nothing a probe returns. */
const SETTLED_FREE: readonly DashboardGroupKey[] = ['identity', 'campus', 'services', 'account'];

/** What the dashboard knows about its reader. */
export interface DashboardFacts {
  /** The signed-in reader, for the identity row; `null` draws it without an avatar. */
  userId: string | null;
  /** The saved display name, or `null` before one is known. */
  displayName: string | null;
  /** `ensureMayOpenAdmin()`: the same predicate the `/admin` layout admits on. */
  mayOpenAdmin: boolean;
  /**
   * The items waiting in the queues this reader can act on (`adminQueueCounts.total`, the server's
   * counts) - the Administration row's badge. Never fetched for the dashboard.
   */
  adminPending: number;
  /**
   * The reported live chat lines still visible in the lives of the associations this reader
   * speaks for (`/api/moderation/reports/bureau-live-chat`, the server's gate): the entry to the
   * bureau screen shows only while this is above 0, so a reader with nothing waiting sees nothing.
   */
  bureauLiveChatPending: number;
  /** What the console is called for this reader (`adminScopeLabels`). */
  adminScope: AdminScopeLabels;
  /** `getReviewerAccess()`: may read every association's public documents. */
  isReviewer: boolean;
  /** The reader's memberships (`ensureMyAssociations`), `[]` until they arrive. */
  memberships: readonly MenuOrg[];
  /**
   * `isCanaquizAvailable()`: the server's CanaQuiz switch is on for this estate (a 404 means off, so
   * production shows nothing). `false` until the probe answers, and when it fails.
   */
  canaquizAvailable: boolean;
  /** The person switched their personal timetable on (`timetableTabVisible()`): the Calendrier row. */
  timetableEnabled?: boolean;
  /**
   * This account serves at least one reporting scheme as a referent (`listMySchemes()` is not empty,
   * a scheme whose root has not opened it yet included). `false` until the probe answers, and when it
   * fails: a failure hides the row, never shows a wrong one.
   */
  referentSeat?: boolean;
  /** Every probe above has answered (or failed, logged); until then only the free groups draw. */
  probesSettled: boolean;
  /**
   * `menuFacts`: the memberships, the CanaQuiz switch and the referent seat are known (kept from the
   * last session or answered), so the rows they decide are drawn on the first frame without waiting
   * for the other probes.
   */
  menuFactsKnown?: boolean;
  /**
   * The web app offers the desktop client here (`readDesktopInstallerOffer()` is not null: flag on,
   * wide browser on a computer). The row leads to the Settings block that holds the download and the
   * Windows warning, so the reader sees the warning BEFORE the download.
   */
  desktopAppOffer?: boolean;
  /** A sign-out is in flight; the sign-out row is disabled meanwhile. */
  signingOut?: boolean;
}

/** The page's handlers for the action rows; a table cannot hold a closure over page state. */
export interface DashboardActions {
  signOut: () => void;
}

export interface DashboardEntry {
  key: string;
  group: Exclude<DashboardGroupKey, ManagedKey>;
  /** A route, or `signOut` for the one row that is an action rather than a place. */
  target: string | { action: keyof DashboardActions };
  label: (f: DashboardFacts) => string;
  summary?: (f: DashboardFacts) => string;
  icon: Component<{ size?: number }>;
  tone?: HubRow['tone'];
  /** Who sees the row; absent means every signed-in reader. */
  may?: (f: DashboardFacts) => boolean;
}

/** Every static row, in the order its group lists it. */
export const ENTRIES: readonly DashboardEntry[] = [
  {
    key: 'profile',
    group: 'identity',
    target: '/profile',
    label: (f) => f.displayName || m.profile_default_name(),
    summary: () => m.dashboard_identity_summary(),
    icon: UserRound,
  },
  {
    key: 'calendar',
    group: 'campus',
    target: '/calendar',
    label: () => m.nav_calendar_label(),
    summary: () => m.nav_calendar_desc(),
    icon: PartyPopper,
  },
  {
    // The person's own timetable from their ICS links (owner, 2026-12-18): drawn only once the
    // person switched it on in Settings, like the Mail tab. Apart from the associations' Agenda.
    key: 'timetable',
    group: 'campus',
    target: '/timetable',
    label: () => m.nav_timetable_label(),
    summary: () => m.nav_timetable_desc(),
    icon: CalendarRange,
    may: (f) => f.timetableEnabled === true,
  },
  {
    key: 'associations',
    group: 'campus',
    target: '/associations',
    label: () => m.assoc_list_heading(),
    summary: () => m.assoc_list_subtitle(),
    icon: Users,
  },
  {
    key: 'lists',
    group: 'campus',
    target: '/lists',
    label: () => m.list_heading(),
    summary: () => m.list_subtitle(),
    icon: Building2,
  },
  {
    key: 'institutions',
    group: 'campus',
    target: '/institutions',
    label: () => m.inst_heading(),
    summary: () => m.inst_subtitle(),
    icon: Landmark,
  },
  {
    key: 'directory',
    group: 'campus',
    target: '/directory',
    label: () => m.directory_heading(),
    summary: () => m.directory_subtitle(),
    icon: BookUser,
  },
  {
    key: 'shop',
    group: 'services',
    target: '/shop',
    label: () => m.nav_shop_label(),
    summary: () => m.nav_shop_desc(),
    icon: ShoppingBag,
  },
  {
    key: 'forms',
    group: 'services',
    target: '/forms',
    label: () => m.nav_forms_label(),
    summary: () => m.nav_forms_desc(),
    icon: ClipboardList,
  },
  {
    // D37: the phone reaches Reservations from here, no bottom tab displaced.
    key: 'bookings',
    group: 'services',
    target: '/bookings',
    label: () => m.nav_bookings_label(),
    summary: () => m.nav_bookings_desc(),
    icon: CalendarClock,
  },
  {
    // Open to every account (owner, 2026-11-10): the Minesweeper and its rankings.
    key: 'games',
    group: 'services',
    target: '/games',
    label: () => m.nav_games_label(),
    summary: () => m.nav_games_desc(),
    icon: Gamepad2,
  },
  {
    // Games and live tools live in Services, beside the Minesweeper. Hidden unless the deploy
    // switch is on (the entry waits for the probes, so it arrives with the other probed rows).
    key: 'canaquiz',
    group: 'services',
    target: '/canaquiz',
    label: () => m.nav_canaquiz_label(),
    summary: () => m.nav_canaquiz_desc(),
    icon: Trophy,
    may: (f) => (f.probesSettled || f.menuFactsKnown === true) && f.canaquizAvailable,
  },
  {
    // The referents' space (VSS): the only in-app door to it besides the activity push link. Drawn
    // for an account holding a referent seat; on the web too, where the space itself says it opens
    // on a phone, so a referent is told why instead of finding no door.
    key: 'referents',
    group: 'services',
    target: '/vss/referents',
    label: () => m.vss_ref_title(),
    icon: ShieldCheck,
    may: (f) => (f.probesSettled || f.menuFactsKnown === true) && f.referentSeat === true,
  },
  {
    key: 'admin',
    group: 'admin',
    target: '/admin',
    label: (f) => f.adminScope.title(),
    summary: (f) => f.adminScope.description(),
    icon: Shield,
    may: (f) => f.mayOpenAdmin,
  },
  {
    key: 'bureauLiveReports',
    group: 'admin',
    target: '/live-reports',
    label: () => m.bureau_live_reports_dashboard_label(),
    summary: () => m.bureau_live_reports_dashboard_summary(),
    icon: Flag,
    may: (f) => f.bureauLiveChatPending > 0,
  },
  {
    key: 'settings',
    group: 'account',
    target: '/settings',
    label: () => m.settings_page_title(),
    summary: () => m.settings_page_subtitle(),
    icon: Settings,
  },
  {
    // The discreet line (owner, 2026-12-30): web, wide screen, flag-gated. Leads to the settings block.
    key: 'desktopApp',
    group: 'account',
    target: '/settings/about',
    label: () => m.dashboard_desktop_app_label(),
    summary: () => m.dashboard_desktop_app_summary(),
    icon: Download,
    may: (f) => f.desktopAppOffer === true,
  },
  {
    // Not in Compte: it hangs on a probe, and arriving there it would push sign-out down.
    key: 'documents',
    group: 'review',
    target: '/documents',
    label: () => m.reviewer_docs_title(),
    summary: () => m.reviewer_docs_subtitle(),
    icon: FolderOpen,
    may: (f) => f.isReviewer,
  },
  // The rarest, most destructive gesture: last, ordinary size, the danger tone the settings hub
  // gives "Delete my account" - no longer the largest target on the screen.
  {
    key: 'sign-out',
    group: 'account',
    target: { action: 'signOut' },
    label: () => m.dashboard_signout_label(),
    icon: LogOut,
    tone: 'danger',
  },
];

/**
 * The top-level sections the Menu's own rows lead to (`/calendar`, `/associations`, `/vss`...),
 * derived from {@link ENTRIES} so the Android Back rule (`menuBack.ts`) can never disagree with the
 * table about what "reached from the Menu" means. The managed organisations' rows live under
 * `/associations` and `/lists`, both already here.
 */
export const MENU_SECTIONS: ReadonlySet<string> = new Set(
  ENTRIES.flatMap((e) => (typeof e.target === 'string' ? [e.target.split('/')[1] ?? ''] : []))
);

/** One managed organisation as a row: its logo when it has one, its kind's glyph otherwise. */
function managedRow(a: MenuOrg): HubRow {
  return {
    key: `managed-${a.id}`,
    href: editSectionHref(a.slug, null, a.type === 'list' ? '/lists' : '/associations'),
    label: a.name,
    summary: a.role || undefined,
    icon: a.type === 'list' ? Building2 : a.type === 'institution' ? Landmark : Users,
    logo: { id: a.id, name: a.name, logoUrl: a.logoUrl },
  };
}

/**
 * The organisations of ONE kind the reader MANAGES (a live membership holding at least one right:
 * `isAdmin`, which `/api/associations/me/list` sets from the bitmask - the same test the
 * association page applies to its own "Manage" link). THE KIND IS `groupAssociationsForSelect`'s,
 * the ONE classifier every picker uses; it also leaves archived rows out. Each kind is its OWN
 * group under its own heading: "Mes associations" holds associations only (user, 2026-10-18). A
 * list's management area lives under `/lists`.
 */
function managedRows(memberships: readonly MenuOrg[], key: ManagedKey): HubRow[] {
  const { assos, lists, institutions } = groupAssociationsForSelect(
    memberships.filter((a) => a.isAdmin)
  );
  const kind = key === 'managed' ? assos : key === 'managedLists' ? lists : institutions;
  return kind.map(managedRow);
}

/** The heading of each group; the identity row stands alone, under no heading. */
function groupLabel(key: DashboardGroupKey, f: DashboardFacts): string {
  switch (key) {
    case 'identity':
      return m.dashboard_profile_label();
    case 'campus':
      return m.dashboard_campus_heading();
    case 'services':
      return m.dashboard_services_heading();
    case 'managed':
      return m.dashboard_managed_heading();
    case 'managedLists':
      return m.dashboard_managed_lists_heading();
    case 'managedInstitutions':
      return m.dashboard_managed_institutions_heading();
    case 'admin':
      return f.adminScope.title();
    case 'review':
      return m.reviewer_docs_title();
    case 'account':
      return m.dashboard_account_heading();
  }
}

const GROUP_ORDER: readonly DashboardGroupKey[] = [
  'identity',
  'campus',
  'services',
  'managed',
  'managedLists',
  'managedInstitutions',
  'admin',
  'review',
  'account',
];

/** Groups drawn as a grid of icon tiles (the rest are lists of rows). */
const GRID_GROUPS: readonly DashboardGroupKey[] = ['campus', 'services'];

/**
 * Groups drawn with no visible heading: the identity row stands alone, and the admin and review
 * groups' one row already says what the heading would, so a heading would repeat it. The label
 * still names the list for assistive technology.
 */
const HEADINGLESS: readonly DashboardGroupKey[] = ['identity', 'admin', 'review'];

/** One group as the page draws it. */
export interface DashboardGroup {
  key: DashboardGroupKey;
  label: string;
  heading: boolean;
  /** `grid`: icon tiles (the campus and service entries); `list`: rows, which carry names. */
  layout: 'grid' | 'list';
  rows: HubRow[];
}

/**
 * The groups the dashboard draws for `facts`, each with only its visible rows; empty ones vanish.
 * Before the probes settle, only the groups that read none of them (`SETTLED_FREE`).
 */
export function dashboardHubGroups(
  facts: DashboardFacts,
  actions: DashboardActions
): DashboardGroup[] {
  const drawn = (key: DashboardGroupKey) =>
    facts.probesSettled ||
    SETTLED_FREE.includes(key) ||
    (facts.menuFactsKnown === true && MANAGED_KEYS.includes(key));
  return GROUP_ORDER.filter(drawn)
    .map((key) => {
      const rows = MANAGED_KEYS.includes(key)
        ? managedRows(facts.memberships, key as ManagedKey)
        : ENTRIES.filter((e) => e.group === key && (e.may?.(facts) ?? true)).map((e) =>
            toRow(e, facts, actions)
          );
      return {
        key,
        label: groupLabel(key, facts),
        heading: !HEADINGLESS.includes(key),
        layout: GRID_GROUPS.includes(key) ? ('grid' as const) : ('list' as const),
        rows,
      };
    })
    .filter((g) => g.rows.length > 0);
}

/** An entry as a hub row: a link, or the action the page handed in. */
function toRow(e: DashboardEntry, f: DashboardFacts, actions: DashboardActions): HubRow {
  const base = {
    key: e.key,
    label: e.label(f),
    summary: e.summary?.(f),
    tone: e.tone,
  };
  // The reader's own row leads with their avatar; without a known id, with the glyph.
  const lead = e.key === 'profile' && f.userId ? { avatarUserId: f.userId } : { icon: e.icon };
  const row: HubRow =
    typeof e.target === 'string'
      ? { ...base, ...lead, href: e.target }
      : { ...base, ...lead, onSelect: actions[e.target.action], busy: f.signingOut };
  if (e.key === 'admin' && f.adminPending > 0) {
    row.badge = f.adminPending;
    row.badgeLabel = m.admin_hub_pending_count({ count: f.adminPending });
  }
  if (e.key === 'bureauLiveReports' && f.bureauLiveChatPending > 0) {
    row.badge = f.bureauLiveChatPending;
    row.badgeLabel = m.admin_hub_pending_count({ count: f.bureauLiveChatPending });
  }
  return row;
}
