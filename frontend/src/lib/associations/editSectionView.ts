/**
 * HOW THE MANAGEMENT HUB LOOKS: the localized names, the glyphs and the hub rows of every section,
 * written once for both routes (`/associations/<slug>/edit` and `/lists/<slug>/edit`). The
 * STRUCTURE (which groups, in which order, for which kind and rights) is `editHubLayout`'s; this
 * file only dresses it, so a route never carries a list of sections of its own.
 */
import {
  Building2,
  CalendarClock,
  ClipboardList,
  CreditCard,
  FolderLock,
  HandCoins,
  Handshake,
  Inbox,
  Receipt,
  ShoppingBag,
  TriangleAlert,
  Users,
} from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { HubIcon, HubRow } from '$lib/components/navigation/breadcrumb';
import type { Association } from '$lib/associations/api';
import {
  editHubLayout,
  editSectionHref,
  kindHasBlock,
  type EditBase,
  type EditGroupKey,
  type EditRights,
  type EditSection,
} from '$lib/associations/editSections';

const SECTION_ICONS: Record<EditSection, HubIcon> = {
  profile: Building2,
  members: Users,
  membership: HandCoins,
  shop: ShoppingBag,
  sales: Receipt,
  collection: CreditCard,
  forms: ClipboardList,
  bookings: CalendarClock,
  partnerships: Handshake,
  collaborations: Inbox,
  documents: FolderLock,
  archive: TriangleAlert,
};

/** The localized name of a section; a message is read at render time, hence a function. */
export function editSectionLabel(section: EditSection): string {
  switch (section) {
    case 'profile':
      return m.asso_edit_tab_profile();
    case 'members':
      return m.common_members_label();
    case 'membership':
      return m.asso_edit_section_membership();
    case 'shop':
      return m.asso_edit_section_shop();
    case 'sales':
      return m.asso_edit_section_sales();
    case 'collection':
      return m.asso_edit_section_collection();
    case 'forms':
      return m.asso_edit_tab_formulaires();
    case 'bookings':
      return m.bookings_tab_label();
    case 'partnerships':
      return m.asso_edit_tab_partenariats();
    case 'collaborations':
      return m.asso_edit_section_collaborations();
    case 'documents':
      return m.asso_edit_tab_documents();
    case 'archive':
      return m.asso_edit_section_archive();
  }
}

/** The heading of a hub group. */
export function editGroupLabel(group: EditGroupKey): string {
  switch (group) {
    case 'identity':
      return m.asso_edit_group_identity();
    case 'people':
      return m.asso_edit_group_people();
    case 'money':
      return m.asso_edit_group_money();
    case 'activities':
      return m.asso_edit_group_activities();
    case 'vault':
      return m.asso_edit_group_vault();
  }
}

/** A headed group of hub rows. */
interface EditHubSection {
  key: EditGroupKey;
  label: string;
  rows: HubRow[];
}

/** What a route hands the hub: its groups (headings and rows) and the bottom zone's rows. */
export interface EditHubView {
  groups: EditHubSection[];
  bottom: HubRow[];
}

/**
 * The hub of one entity for one reader: the layout (`editHubLayout`) dressed with names, glyphs,
 * links and the first-time-help anchors. A count appears only where the roster already holds it.
 */
export function buildEditHub(opts: {
  slug: string;
  base: EditBase;
  kind: Association['type'];
  rights: EditRights;
  memberCount: number;
}): EditHubView {
  const { slug, base, kind, rights, memberCount } = opts;
  const row = (section: EditSection): HubRow => ({
    key: section,
    href: editSectionHref(slug, section, base),
    label: editSectionLabel(section),
    icon: SECTION_ICONS[section],
    // The first-time help points at the rows the reader holds the right to open: the hub draws a
    // row only then, so the anchor follows the right. The audience now lives in the profile row.
    guideAnchor:
      section === 'members'
        ? 'asso.edit.members'
        : section === 'profile' && kindHasBlock(kind, 'audience') && rights.audience
          ? 'asso.edit.audience'
          : undefined,
    summary:
      section === 'members' ? m.asso_edit_hub_members_summary({ count: memberCount }) : undefined,
    tone: section === 'archive' ? 'danger' : 'default',
  });
  const layout = editHubLayout(rights, kind);
  return {
    groups: layout.groups.map((g) => ({
      key: g.key,
      label: editGroupLabel(g.key),
      rows: g.sections.map(row),
    })),
    bottom: layout.bottom.map(row),
  };
}
