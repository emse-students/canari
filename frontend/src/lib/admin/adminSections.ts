/**
 * THE PAGES OF THE ADMINISTRATION AREA, THE GROUP EACH BELONGS TO, AND WHO MAY OPEN EACH.
 *
 * ONE table feeds three things that used to be three expressions: the hub (which rows to draw),
 * the layout's guard (whether a typed URL may render) and the breadcrumb (the path above a page).
 * The strip of links and the dropdown groups it replaced each re-derived the tier rules, and the
 * layout never refused a page at all - the pages guarded themselves one by one. A page a tier
 * cannot open is therefore neither LISTED here nor RENDERED by the layout.
 *
 * The server stays the authority on every write; this is the client declining to draw what the
 * server would refuse to answer.
 */
import type { Component } from 'svelte';
import {
  Activity,
  BookUser,
  Building2,
  CalendarClock,
  PartyPopper,
  ChartColumn,
  CirclePlus,
  Database,
  FileCheckCorner,
  FileText,
  HardDrive,
  History,
  Layers,
  Map,
  ShieldAlert,
  UserCog,
  UserPlus,
  UserPen,
  UsersRound,
  Users,
  Wallet,
  Wrench,
} from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { Crumb, HubLinkRow } from '$lib/components/navigation/breadcrumb';
import { platformSubCrumbs } from '$lib/admin/platformSections';

/** The four tiers the console reads, ALREADY FOLDED: a platform administrator holds all four. */
export interface AdminTiers {
  isGlobalAdmin: boolean;
  isSuperAdmin: boolean;
  isModerator: boolean;
  isEventValidator: boolean;
}

export type AdminGroupKey =
  | 'todo'
  | 'people'
  | 'community'
  | 'observatory'
  | 'config'
  | 'shortcuts';

interface AdminEntry {
  key: string;
  /** An admin route (a prefix of every path below it) or, for a shortcut, any app route. */
  href: string;
  group: AdminGroupKey;
  /** The name in the breadcrumb and on the row. */
  label: () => string;
  /**
   * The line under the label, REQUIRED (owner, 2026-12-06): one short sentence in the infinitive
   * saying what the admin can DO there, so a new row without one fails the type check.
   */
  summary: () => string;
  icon: Component<{ size?: number }>;
  may: (t: AdminTiers) => boolean;
  /** The crumb of a page BELOW the entry's own (the cartography editor, one person); none: no sub-page crumb. */
  subpage?: () => string;
  /** The crumbs of any page BELOW the entry (the platform page's sections), whatever their depth. */
  subtrail?: (path: string) => Crumb[];
}

const GLOBAL = (t: AdminTiers) => t.isGlobalAdmin;
const BDE_OR_GLOBAL = (t: AdminTiers) => t.isGlobalAdmin || t.isSuperAdmin;

/** Every entry, in the order its group lists them. */
const ENTRIES: readonly AdminEntry[] = [
  {
    key: 'agenda',
    href: '/admin/agenda',
    group: 'todo',
    label: () => m.admin_pending_agenda_label(),
    summary: () => m.admin_card_agenda_desc(),
    icon: CalendarClock,
    may: (t) => t.isEventValidator,
  },
  {
    key: 'association-requests',
    href: '/admin/association-requests',
    group: 'todo',
    label: () => m.admin_assoc_requests_label(),
    summary: () => m.admin_assoc_requests_desc(),
    icon: UserPlus,
    // A BDE's MANAGE_ASSO holders and the platform admins decide (the server judges each request).
    may: BDE_OR_GLOBAL,
  },
  {
    key: 'moderation',
    href: '/admin/moderation',
    group: 'todo',
    label: () => m.admin_reported_posts_label(),
    summary: () => m.admin_card_moderation_desc(),
    icon: ShieldAlert,
    may: (t) => t.isGlobalAdmin || t.isModerator,
  },
  {
    key: 'spaces',
    href: '/admin/spaces',
    group: 'community',
    label: () => m.admin_spaces_label(),
    summary: () => m.admin_card_spaces_desc(),
    icon: Layers,
    may: GLOBAL,
  },
  {
    key: 'read-access',
    href: '/admin/read-access',
    group: 'community',
    label: () => m.readaccess_nav_label(),
    summary: () => m.readaccess_card_desc(),
    icon: FileCheckCorner,
    may: BDE_OR_GLOBAL,
  },
  {
    key: 'carte',
    href: '/admin/carte',
    group: 'community',
    label: () => m.carte_card_label(),
    summary: () => m.carte_card_desc(),
    icon: Map,
    may: BDE_OR_GLOBAL,
    subpage: () => m.admin_crumb_carte_editor(),
  },
  {
    key: 'platform',
    href: '/admin/platform',
    group: 'config',
    label: () => m.admin_platform_label(),
    summary: () => m.admin_card_platform_desc(),
    icon: Wrench,
    may: GLOBAL,
    subtrail: platformSubCrumbs,
  },
  {
    key: 'people',
    href: '/admin/people',
    group: 'people',
    label: () => m.admin_card_users_label(),
    summary: () => m.admin_card_users_desc(),
    icon: UserCog,
    may: GLOBAL,
    subpage: () => m.admin_person_crumb(),
  },
  {
    key: 'profile-corrections',
    href: '/admin/people?view=corrections',
    group: 'todo',
    label: () => m.profile_corrections_nav_label(),
    summary: () => m.profile_corrections_card_desc(),
    icon: UserPen,
    may: GLOBAL,
  },
  {
    key: 'alumni-duplicates',
    href: '/admin/people?view=duplicates',
    group: 'todo',
    label: () => m.alumni_duplicates_nav_label(),
    summary: () => m.alumni_duplicates_card_desc(),
    icon: UsersRound,
    may: GLOBAL,
  },
  {
    // PLACEHOLDER until the observatory page (PR #4513) merges: its one row
    // will replace this key, usage and storage; until then it opens the status page.
    key: 'observatory',
    href: '/admin/status',
    group: 'observatory',
    label: () => m.admin_observatory_label(),
    summary: () => m.admin_card_observatory_desc(),
    icon: Activity,
    may: GLOBAL,
  },
  {
    key: 'usage',
    href: '/admin/usage',
    group: 'observatory',
    label: () => m.admin_usage_label(),
    summary: () => m.admin_card_usage_desc(),
    icon: ChartColumn,
    may: GLOBAL,
  },
  {
    key: 'app-logs',
    href: '/admin/app-logs',
    group: 'observatory',
    label: () => m.admin_app_logs_label(),
    summary: () => m.admin_card_app_logs_desc(),
    icon: FileText,
    may: GLOBAL,
  },
  {
    key: 'cercle',
    href: '/admin/cercle',
    group: 'config',
    label: () => m.admin_cercle_label(),
    summary: () => m.admin_card_cercle_desc(),
    icon: Wallet,
    may: GLOBAL,
  },
  {
    key: 'storage',
    href: '/admin/storage',
    group: 'observatory',
    label: () => m.admin_storage_label(),
    summary: () => m.admin_card_storage_desc(),
    icon: HardDrive,
    may: GLOBAL,
  },
  {
    key: 'database',
    href: '/admin/database',
    group: 'config',
    label: () => m.admin_database_label(),
    summary: () => m.admin_card_database_desc(),
    icon: Database,
    may: GLOBAL,
  },
  {
    key: 'legacy-cotisations',
    href: '/admin/legacy-cotisations',
    group: 'config',
    label: () => m.admin_legacy_label(),
    summary: () => m.admin_card_legacy_desc(),
    icon: History,
    may: GLOBAL,
  },
  // Not admin pages: the links the dashboard-for-admins always carried, kept on the hub only.
  {
    key: 'directory',
    href: '/directory',
    group: 'shortcuts',
    label: () => m.directory_heading(),
    summary: () => m.admin_card_directory_desc(),
    icon: BookUser,
    may: () => true,
  },
  {
    key: 'associations',
    href: '/associations',
    group: 'shortcuts',
    label: () => m.admin_card_associations_label(),
    summary: () => m.admin_card_associations_desc(),
    icon: Users,
    may: GLOBAL,
  },
  {
    key: 'create-association',
    href: '/associations/new',
    group: 'shortcuts',
    label: () => m.admin_card_create_association_label(),
    summary: () => m.admin_card_create_association_desc(),
    icon: CirclePlus,
    may: GLOBAL,
  },
  {
    key: 'calendar',
    href: '/calendar',
    group: 'shortcuts',
    label: () => m.admin_card_global_calendar_label(),
    summary: () => m.admin_card_calendar_desc(),
    icon: PartyPopper,
    may: GLOBAL,
  },
];

const GROUPS: readonly {
  key: AdminGroupKey;
  label: () => string;
  icon: Component<{ size?: number }>;
}[] = [
  { key: 'todo', label: () => m.admin_group_todo_label(), icon: ShieldAlert },
  { key: 'people', label: () => m.admin_group_people_label(), icon: UserCog },
  { key: 'community', label: () => m.admin_group_community_label(), icon: Building2 },
  { key: 'observatory', label: () => m.admin_group_observatory_label(), icon: Activity },
  { key: 'config', label: () => m.admin_group_config_label(), icon: Wrench },
  { key: 'shortcuts', label: () => m.admin_group_shortcuts_label(), icon: BookUser },
];

/** The anchor of a group's heading on the hub: what the group crumb links to. */
function adminGroupHref(group: AdminGroupKey): string {
  return `/admin#group-${group}`;
}

/** An admin route is `/admin/<entry>` or anything below it; never a mere string prefix. */
function underEntry(path: string, href: string): boolean {
  return path === href || path.startsWith(`${href}/`);
}

/** The entry owning an `/admin/...` path (the longest match), or `undefined` for the hub itself. */
function entryForPath(path: string): AdminEntry | undefined {
  return ENTRIES.filter((e) => e.group !== 'shortcuts' && underEntry(path, e.href)).sort(
    (a, b) => b.href.length - a.href.length
  )[0];
}

/**
 * Routes kept only to redirect an old address to its page (a bookmark, a shared link, the push notice
 * and native link of an older app): they have no hub row of their own and open to the tier of the
 * page they forward to. The two queues of the people page (S6) are the entries `profile-corrections`
 * and `alumni-duplicates`: their rows link straight to `/admin/people?view=...` (a query, which is
 * never part of a path match), and their old paths forward here.
 */
export const REDIRECT_ONLY_PATHS: readonly string[] = [
  '/admin/users',
  '/admin/profile-corrections',
  '/admin/alumni-duplicates',
];

/**
 * Whether `path` may render for a reader holding `tiers`. The hub is open to anyone the layout
 * admitted; an admin page needs its entry's tier; a path matching NO entry is refused too, so a
 * typo or a page added without an entry fails closed rather than open.
 */
export function mayOpenAdminPath(path: string, tiers: AdminTiers): boolean {
  if (path === '/admin' || path === '/admin/') return true;
  if (REDIRECT_ONLY_PATHS.includes(path.replace(/\/+$/, ''))) return tiers.isGlobalAdmin;
  const entry = entryForPath(path);
  return entry !== undefined && entry.may(tiers);
}

/**
 * The groups the hub draws, each with only the rows `tiers` may open; empty groups vanish. A queue
 * row carries its pending count from `pending` (the server's `adminQueueCounts`, keyed by the entry's
 * key) as a badge, drawn above 0.
 */
export function adminHubGroups(
  tiers: AdminTiers,
  pending: Partial<Record<string, number>> = {}
): { key: AdminGroupKey; label: string; rows: HubLinkRow[] }[] {
  return GROUPS.map((g) => ({
    key: g.key,
    label: g.label(),
    rows: ENTRIES.filter((e) => e.group === g.key && e.may(tiers)).map((e): HubLinkRow => ({
      key: e.key,
      href: e.href,
      label: e.label(),
      summary: e.summary(),
      icon: e.icon,
      ...pendingBadge(pending[e.key]),
    })),
  })).filter((g) => g.rows.length > 0);
}

/** A queue's pending count as a row's badge and its spoken name; nothing for none. */
function pendingBadge(count: number | undefined): { badge?: number; badgeLabel?: string } {
  return count && count > 0
    ? { badge: count, badgeLabel: m.admin_hub_pending_count({ count }) }
    : {};
}

/**
 * The path above an admin page: `Admin > Group > Page` (and one more crumb for the cartography's
 * editor). Every crumb is a link - the group's leads to its heading on the hub - and the arrow is
 * the previous crumb, so this function IS the back behaviour of every level. `undefined` on the
 * hub itself, which has no level above.
 */
export function adminTrail(path: string, rootLabel: string): Crumb[] | undefined {
  const entry = entryForPath(path);
  if (!entry) return undefined;
  const group = GROUPS.find((g) => g.key === entry.group)!;
  const trail: Crumb[] = [
    { label: rootLabel, href: '/admin' },
    { label: group.label(), href: adminGroupHref(group.key) },
    { label: entry.label(), href: entry.href },
  ];
  if (path !== entry.href && entry.subtrail) {
    trail.push(...entry.subtrail(path));
  } else if (path !== entry.href && entry.subpage) {
    trail.push({ label: entry.subpage(), href: path });
  }
  return trail;
}
