/**
 * THE SECTIONS OF THE PLATFORM PAGE (`/admin/platform/<section>`, owner, 2026-12-23): ONE table
 * feeding the hub's rows, the route's guard and the breadcrumb, the way `editSections.ts` does for an
 * association. A segment is user input - anyone may type `/admin/platform/anything` - so the section
 * route asks `parsePlatformSection` and sends an unknown name back to the hub.
 *
 * The platform-admin tier itself is decided one level up (`adminSections.ts`, entry `platform`); the
 * server stays the authority on every write.
 *
 * The Lydia credentials screen is the `payments/credentials` entry under `payments`; its hub line
 * reads the shared `lydiaCredentialsState`, loaded by the Paiements sub-hub.
 */
import type { Component } from 'svelte';
import {
  BadgeEuro,
  Database,
  FileClock,
  GraduationCap,
  Handshake,
  KeyRound,
  Megaphone,
  Power,
  ShieldAlert,
  SlidersHorizontal,
  Wallet,
} from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { Crumb, HubLinkRow } from '$lib/components/navigation/breadcrumb';
import type { PlatformConfig } from '$lib/admin/platformConfig';
import { lydiaCredentialsState } from '$lib/admin/lydiaCredentialsState.svelte';
import { lydiaRefusedCount } from '$lib/admin/lydiaCredentials';
import { currentGrid, gridKnown } from '$lib/grid/campusGrid.svelte';

export type PlatformGroupKey = 'urgent' | 'features' | 'communication' | 'history';

export type PlatformSection =
  | 'maintenance'
  | 'payments'
  | 'payments/provider'
  | 'payments/contract'
  | 'payments/credentials'
  | 'features'
  | 'data'
  | 'campuses'
  | 'announcement'
  | 'schemes'
  | 'journal';

interface PlatformEntry {
  key: PlatformSection;
  /** The section a deeper one belongs to (`payments/provider` is under `payments`). */
  parent?: PlatformSection;
  /** Which hub group lists it (top-level sections only). */
  group?: PlatformGroupKey;
  label: () => string;
  /** One line: the state when the config is loaded, else what the section is for. */
  summary: (config: PlatformConfig | null) => string;
  icon: Component<{ size?: number }>;
}

/** The "off" values that count as a closed feature on the hub line. */
function closedFeatures(c: PlatformConfig): number {
  return [
    c.callsMode === 'off',
    c.groupCallsMode === 'off',
    c.livesMode === 'off',
    c.mailMode === 'off',
  ].filter(Boolean).length;
}

/** Every entry, in the order of its group. */
const ENTRIES: readonly PlatformEntry[] = [
  {
    key: 'maintenance',
    group: 'urgent',
    label: () => m.admin_platform_section_maintenance(),
    summary: (c) =>
      !c
        ? m.admin_platform_section_maintenance_desc()
        : c.maintenanceEnabled
          ? m.admin_platform_state_maintenance_on()
          : m.admin_platform_state_maintenance_off({ version: c.minClientVersion }),
    icon: Power,
  },
  {
    key: 'payments',
    group: 'urgent',
    label: () => m.admin_platform_section_payments(),
    summary: (c) =>
      !c
        ? m.admin_platform_section_payments_desc()
        : c.paymentProvider === 'disabled'
          ? m.admin_platform_state_payments_off()
          : m.admin_platform_state_payments_on(),
    icon: Wallet,
  },
  {
    key: 'payments/provider',
    parent: 'payments',
    label: () => m.admin_platform_section_provider(),
    summary: (c) =>
      !c
        ? m.admin_platform_section_provider_desc()
        : c.paymentProvider === 'disabled'
          ? m.admin_platform_state_payments_off()
          : m.admin_platform_state_payments_on(),
    icon: BadgeEuro,
  },
  {
    key: 'payments/contract',
    parent: 'payments',
    label: () => m.admin_platform_section_contract(),
    summary: () => m.admin_platform_section_contract_desc(),
    icon: Handshake,
  },
  {
    key: 'payments/credentials',
    parent: 'payments',
    label: () => m.admin_platform_section_credentials(),
    summary: () => {
      const overview = lydiaCredentialsState.overview;
      if (!overview) return m.admin_platform_section_credentials_desc();
      const refused = lydiaRefusedCount(overview);
      return refused > 0
        ? m.admin_platform_state_credentials_refused({ count: refused })
        : m.admin_platform_state_credentials_ok();
    },
    icon: KeyRound,
  },
  {
    key: 'features',
    group: 'features',
    label: () => m.admin_platform_section_features(),
    summary: (c) => {
      if (!c) return m.admin_platform_section_features_desc();
      const closed = closedFeatures(c);
      return closed === 0
        ? m.admin_platform_state_features_open()
        : m.admin_platform_state_features_closed({ count: closed });
    },
    icon: SlidersHorizontal,
  },
  {
    key: 'data',
    group: 'features',
    label: () => m.admin_platform_section_data(),
    summary: (c) =>
      c ? m.admin_platform_state_data({ mb: c.mediaMaxMb }) : m.admin_platform_section_data_desc(),
    icon: Database,
  },
  {
    key: 'campuses',
    group: 'features',
    label: () => m.admin_grid_section_title(),
    summary: () =>
      gridKnown()
        ? m.admin_grid_state({
            campuses: currentGrid().campuses.length,
            formations: currentGrid().formations.length,
          })
        : m.admin_grid_section_desc(),
    icon: GraduationCap,
  },
  {
    key: 'announcement',
    group: 'communication',
    label: () => m.admin_announcement_section_title(),
    summary: () => m.admin_platform_section_announcement_desc(),
    icon: Megaphone,
  },
  {
    key: 'schemes',
    group: 'communication',
    label: () => m.admin_platform_section_schemes(),
    summary: () => m.admin_platform_section_schemes_desc(),
    icon: ShieldAlert,
  },
  {
    key: 'journal',
    group: 'history',
    label: () => m.admin_platform_journal_title(),
    summary: () => m.admin_platform_section_journal_desc(),
    icon: FileClock,
  },
];

const GROUPS: readonly { key: PlatformGroupKey; label: () => string }[] = [
  { key: 'urgent', label: () => m.admin_platform_group_urgent() },
  { key: 'features', label: () => m.admin_platform_group_features() },
  { key: 'communication', label: () => m.admin_platform_group_communication() },
  { key: 'history', label: () => m.admin_platform_group_history() },
];

const HUB = '/admin/platform';

/** The route of a section. */
export function platformSectionHref(key: PlatformSection): string {
  return `${HUB}/${key}`;
}

/** The section a URL segment (or `a/b` path) names, or `undefined` for anything else. */
export function parsePlatformSection(segment: string | undefined): PlatformSection | undefined {
  const clean = (segment ?? '').replace(/^\/+|\/+$/g, '');
  return ENTRIES.find((e) => e.key === clean)?.key;
}

function entry(key: PlatformSection): PlatformEntry {
  return ENTRIES.find((e) => e.key === key)!;
}

function row(e: PlatformEntry, config: PlatformConfig | null): HubLinkRow {
  return {
    key: e.key,
    href: platformSectionHref(e.key),
    label: e.label(),
    summary: e.summary(config),
    icon: e.icon,
  };
}

/** The hub: groups of rows, each row one line of state read from the config already loaded. */
export function platformHubGroups(
  config: PlatformConfig | null
): { key: PlatformGroupKey; label: string; rows: HubLinkRow[] }[] {
  return GROUPS.map((g) => ({
    key: g.key,
    label: g.label(),
    rows: ENTRIES.filter((e) => e.group === g.key).map((e) => row(e, config)),
  })).filter((g) => g.rows.length > 0);
}

/** The rows of a section that is itself a small hub (Paiements), or none. */
export function platformChildRows(
  key: PlatformSection,
  config: PlatformConfig | null
): HubLinkRow[] {
  return ENTRIES.filter((e) => e.parent === key).map((e) => row(e, config));
}

/** The crumbs BELOW `Admin > Configuration > Plateforme` for a path (a parent, then the section). */
export function platformSubCrumbs(path: string): Crumb[] {
  const key = parsePlatformSection(path.slice(HUB.length));
  if (!key) return [];
  const e = entry(key);
  const crumbs: Crumb[] = [];
  if (e.parent) {
    crumbs.push({ label: entry(e.parent).label(), href: platformSectionHref(e.parent) });
  }
  crumbs.push({ label: e.label(), href: platformSectionHref(key) });
  return crumbs;
}

/** The name of a section, for its own heading. */
export function platformSectionLabel(key: PlatformSection): string {
  return entry(key).label();
}
