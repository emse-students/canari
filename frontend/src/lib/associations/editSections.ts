/**
 * THE SECTIONS OF AN ASSOCIATION'S MANAGEMENT AREA, AND WHO MAY OPEN EACH.
 *
 * A section is a ROUTE segment (`/associations/<slug>/edit/<section>`), so the segment is user
 * input: anyone may type `/edit/danger`. The old page validated a requested section only against
 * the static list, which is how it rendered a section its reader held no right for. The rule lives
 * HERE, once, and both the hub (which rows to draw) and the section route (whether to render) ask
 * it - never a second expression.
 *
 * The server stays the authority on every write; this is the client refusing to DRAW what the
 * server would refuse to ANSWER, and it mirrors the guards each section's own endpoints carry.
 */
import {
  ASSOCIATION_ADMIN_PRESET,
  BDE_ONLY_FLAGS,
  AssociationPermissionFlag,
  TYPE_EXCLUDED_FLAGS,
  grantableFlags,
  INSTITUTION_PLATFORM_ADMIN_FLAGS,
  mayActOnAssociation,
  PUBLISHER_PRESET,
  type Association,
} from '$lib/associations/api';
import { mayWriteFields, PROFILE_FORM_FIELDS } from '$lib/associations/updateFields';

/** The section keys, in hub order. `republications` keeps its name: old notifications link to it. */
export const EDIT_SECTIONS = [
  'profile',
  'members',
  'payments',
  'documents',
  'achats',
  'cotisations',
  'delegation',
  'formulaires',
  'reservations',
  'partnerships',
  'republications',
  'audience',
  'danger',
] as const;

export type EditSection = (typeof EDIT_SECTIONS)[number];

/** The three tiers the rights are read from; see `mayActOnAssociation`. */
export interface EditPermissionContext {
  isGlobalAdmin: boolean;
  isSuperAdmin: boolean;
  memberPermissions?: number;
}

/** Narrows an untrusted string (a URL segment, a query value) to a section key. */
export function parseEditSection(value: string | null | undefined): EditSection | null {
  return (EDIT_SECTIONS as readonly string[]).includes(value ?? '') ? (value as EditSection) : null;
}

/** The rights the sections gate on, gathered once. */
export interface EditRights {
  /**
   * Whether the profile section's controls are editable: every field the form sends is writable
   * (`UPDATE_FIELD_RIGHTS`, all `EDIT_PROFILE`). The section itself opens for everyone, read-only
   * without it.
   */
  profile: boolean;
  /** A list's parent association: the platform admin's alone (`UPDATE_FIELD_RIGHTS`). */
  parent: boolean;
  /**
   * `MANAGE_MEMBERS`: the roster (the `members` section) and the cotisations panel; archiving is
   * `archive`. The same right on every kind - an institution's own managers write its roster
   * (owner, 2026-12-02).
   */
  members: boolean;
  /**
   * The flags the reader may grant or revoke on a member (`grantableFlags`), read from the SAME
   * context as every other right here, so an institution's roster never offers the BDE tier's
   * uncapped grant the server refuses it.
   */
  grantable: number;
  documents: boolean;
  products: boolean;
  forms: boolean;
  /** `MANAGE_BOOKINGS` (D30): the entity's bookable spaces. */
  bookings: boolean;
  partnerships: boolean;
  proposals: boolean;
  payoutAccount: boolean;
  audience: boolean;
  /** Archiving, the `danger` section's reversible card: the `archived` field's right. */
  archive: boolean;
  /** The delete card inside `danger`. */
  delete: boolean;
}

/**
 * Every right the management sections read, from one context. `assoType` matters in two ways. A
 * flag its kind excludes is held by nobody (`TYPE_EXCLUDED_FLAGS` - a list's payout account, an
 * institution's shop). And an institution is one no BDE MANAGES (owner, 2026-11-02 - the server's
 * `holdsBdeFlagOverSql` never grants the tier over one; its events stay on the BDE's agenda, which
 * these sections do not draw): the super-admin tier is dropped whatever the context says, and
 * its audience is the platform admin's alone (`AUDIENCE_INSTITUTION_ADMIN_ONLY`), and so is its
 * deletion (`INSTITUTION_DELETE_ADMIN_ONLY`) - a BDE star still deletes the associations and lists
 * it governs. Its own members keep their flags, `MANAGE_MEMBERS` included: they manage its roster
 * as an association's bureau does (owner, 2026-12-02).
 */
export function editRights(
  given: EditPermissionContext,
  assoType: Association['type'] = 'association'
): EditRights {
  const ctx = assoType === 'institution' ? { ...given, isSuperAdmin: false } : given;
  const typed = { ...ctx, assoType };
  const may = (flag: AssociationPermissionFlag) => mayActOnAssociation(flag, typed);
  const members = may(AssociationPermissionFlag.MANAGE_MEMBERS);
  return {
    profile: mayWriteFields(PROFILE_FORM_FIELDS, typed),
    parent: mayWriteFields(['parentAssociationId'], typed),
    members,
    // On an institution the BDE-only flags are the platform admin's alone, holder or not
    // (`INSTITUTION_PLATFORM_ADMIN_FLAGS`, the server's `assertInstitutionReachFlagsByPlatformAdmin`).
    grantable:
      assoType === 'institution' && !ctx.isGlobalAdmin
        ? grantableFlags(ctx) & ~INSTITUTION_PLATFORM_ADMIN_FLAGS
        : grantableFlags(ctx),
    documents: may(AssociationPermissionFlag.MANAGE_DOCUMENTS),
    products: may(AssociationPermissionFlag.MANAGE_PRODUCTS),
    forms: may(AssociationPermissionFlag.MANAGE_FORMS),
    bookings: may(AssociationPermissionFlag.MANAGE_BOOKINGS),
    partnerships: may(AssociationPermissionFlag.MANAGE_PARTNERSHIPS),
    // Republications (POST_AS_ASSO) and co-organisations (PROPOSE_EVENT) share one queue.
    proposals:
      may(AssociationPermissionFlag.POST_AS_ASSO) || may(AssociationPermissionFlag.PROPOSE_EVENT),
    payoutAccount: may(AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT),
    archive: mayWriteFields(['archived'], typed),
    audience: ctx.isGlobalAdmin || ctx.isSuperAdmin,
    delete: ctx.isGlobalAdmin || ctx.isSuperAdmin,
  };
}

/**
 * Whether a reader may enter an entity's management area at all: a global admin, the super-admin
 * OF THIS entity (a BDE governing it - which may delete its lists, owner 2026-11-02), or one of its
 * own members holding any right. The ONE rule both edit pages redirect on; the BDE tier must be
 * KNOWN (awaited) before it is asked, or the redirect races it (F2).
 */
export function mayEnterEditArea(ctx: {
  isGlobalAdmin: boolean;
  isSuperAdmin: boolean;
  isMemberAdmin: boolean;
}): boolean {
  return ctx.isGlobalAdmin || ctx.isSuperAdmin || ctx.isMemberAdmin;
}

/**
 * Whether `section` may be drawn for a reader holding `rights`. `profile` is the one open to all:
 * drawn read-only, and editable on `rights.profile`.
 */
export function mayOpenEditSection(section: EditSection, rights: EditRights): boolean {
  switch (section) {
    case 'profile':
      return true;
    case 'members':
      return rights.members;
    case 'payments':
      return rights.payoutAccount || rights.products;
    case 'documents':
      return rights.documents;
    case 'achats':
    case 'delegation':
      return rights.products;
    case 'cotisations':
      return rights.members || rights.products;
    case 'formulaires':
      return rights.forms;
    case 'reservations':
      return rights.bookings;
    case 'partnerships':
      return rights.partnerships;
    case 'republications':
      return rights.proposals;
    case 'audience':
      return rights.audience;
    case 'danger':
      return rights.archive;
  }
}

/**
 * THE ONE TABLE OF WHICH SECTIONS EACH KIND OF ENTITY HAS (owner, 2026-10-31, widened 2026-11-02).
 *
 * An association has every section. A LIST keeps the shop, its cotisation, its purchases and every
 * paid feature, but holds no Lydia account of its own and collects through a payment DELEGATION to
 * an association that accepts it: it has `payments` (the boutique alone - the page draws no Lydia
 * enrolment, its kind excluding the payout right), `achats`, `cotisations` and `delegation`. An
 * INSTITUTION collects nothing - no shop, cotisations, purchases, delegation or payments. Both
 * keep documents, forms, bookable spaces, partnerships and the republication/co-organisation
 * queue. An institution alone has an audience (a global admin's, `AUDIENCE_INSTITUTION_ADMIN_ONLY`;
 * a list's audience stays the BDE's and is not a section of its own). The rights are the SAME
 * `mayOpenEditSection` answers; only the roster of keys differs.
 *
 * The permission editor's offered flags are derived from THIS table AND the kind's excluded flags
 * (`permissionMaskFor`), so a kind is never offered a right it cannot hold - a list is offered the
 * shop and never the bank account.
 */
const SELLING_FREE_SECTIONS: readonly EditSection[] = [
  'profile',
  'members',
  'documents',
  'formulaires',
  'reservations',
  'partnerships',
  'republications',
  'danger',
];

/** The money sections a list keeps: it collects through a delegate (owner, 2026-11-02). */
const LIST_MONEY_SECTIONS: readonly EditSection[] = [
  'payments',
  'achats',
  'cotisations',
  'delegation',
];

export const EDIT_SECTIONS_BY_KIND: Record<Association['type'], readonly EditSection[]> = {
  association: EDIT_SECTIONS,
  list: EDIT_SECTIONS.filter(
    (s) => SELLING_FREE_SECTIONS.includes(s) || LIST_MONEY_SECTIONS.includes(s)
  ),
  institution: EDIT_SECTIONS.filter((s) => SELLING_FREE_SECTIONS.includes(s) || s === 'audience'),
};

/** The sections a list's management area has (see `EDIT_SECTIONS_BY_KIND`). */
export const LIST_EDIT_SECTIONS: readonly EditSection[] = EDIT_SECTIONS_BY_KIND.list;

/** The association rights each section is gated on, mirroring `mayOpenEditSection`. */
const SECTION_FLAGS: Record<EditSection, readonly AssociationPermissionFlag[]> = {
  profile: [AssociationPermissionFlag.EDIT_PROFILE],
  members: [AssociationPermissionFlag.MANAGE_MEMBERS],
  payments: [
    AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT,
    AssociationPermissionFlag.MANAGE_PRODUCTS,
  ],
  documents: [AssociationPermissionFlag.MANAGE_DOCUMENTS],
  achats: [AssociationPermissionFlag.MANAGE_PRODUCTS],
  cotisations: [
    AssociationPermissionFlag.MANAGE_MEMBERS,
    AssociationPermissionFlag.MANAGE_PRODUCTS,
  ],
  delegation: [AssociationPermissionFlag.MANAGE_PRODUCTS],
  formulaires: [AssociationPermissionFlag.MANAGE_FORMS],
  reservations: [AssociationPermissionFlag.MANAGE_BOOKINGS],
  partnerships: [AssociationPermissionFlag.MANAGE_PARTNERSHIPS],
  republications: [AssociationPermissionFlag.POST_AS_ASSO, AssociationPermissionFlag.PROPOSE_EVENT],
  audience: [],
  danger: [AssociationPermissionFlag.MANAGE_MEMBERS],
};

/**
 * The permission bits a kind's role editor offers: the union of the flags of its sections, minus
 * the flags its kind excludes (`TYPE_EXCLUDED_FLAGS`: a list's `payments` section carries the shop,
 * never the bank account). The BDE flags are not here - `AssociationMemberRow` adds them for a BDE
 * association on top.
 */
export function permissionMaskFor(kind: Association['type']): number {
  let mask = 0;
  for (const section of EDIT_SECTIONS_BY_KIND[kind]) {
    for (const flag of SECTION_FLAGS[section]) mask |= flag;
  }
  return mask & ~TYPE_EXCLUDED_FLAGS[kind];
}

/**
 * The admin preset a new member of `kind` receives: `ASSOCIATION_ADMIN_PRESET` narrowed to the
 * rights the kind has a section for, so a list's President is never handed a shop right.
 */
export function adminPresetFor(kind: Association['type']): number {
  return ASSOCIATION_ADMIN_PRESET & permissionMaskFor(kind);
}

/**
 * The BDE preset (reform F9, WP-D1): the admin preset plus the three rights that only mean
 * something in a BDE - validating its spaces' agenda, managing its associations, moderating. Offered
 * only on an association that governs a space (`isBDE`); anywhere else it is `null`, since those
 * flags are inert there and the members editor hides them.
 */
export function bdePresetFor(asso: Pick<Association, 'type' | 'isBDE'>): number | null {
  if (asso.type !== 'association' || !asso.isBDE) return null;
  let preset = adminPresetFor(asso.type);
  for (const flag of BDE_ONLY_FLAGS) preset |= flag;
  return preset;
}

/**
 * What a new member of `kind` is given by default, from what the viewer may grant. An institution's
 * members are added to PUBLISH in its name (being personnel gives no such right, D34-D36), so that
 * is its default - but only when the viewer may grant all of it: an institution's own manager whose
 * row lacks part of it (owner, 2026-12-02: its managers write its roster) starts at 0, which the
 * picker offers, never at a mask the server refuses. Elsewhere 0, a simple member.
 */
export function newMemberDefaultFor(kind: Association['type'], grantable: number): number {
  if (kind !== 'institution') return 0;
  return (PUBLISHER_PRESET & ~grantable) === 0 ? PUBLISHER_PRESET : 0;
}

/** Whether `kind` has `section` at all, whatever the reader's rights. */
export function kindHasSection(kind: Association['type'], section: EditSection): boolean {
  return EDIT_SECTIONS_BY_KIND[kind].includes(section);
}

/** Whether the role editor of `kind` offers `flag`. */
export function kindOffersFlag(
  kind: Association['type'],
  flag: AssociationPermissionFlag
): boolean {
  return (permissionMaskFor(kind) & flag) !== 0;
}

/** Where a management area lives: associations and institutions under `/associations`, lists under `/lists`. */
export type EditBase = '/associations' | '/lists';

/** The base an entity's public and management pages live under, from its kind. */
export function entityBase(kind: Association['type']): EditBase {
  return kind === 'list' ? '/lists' : '/associations';
}

/** The sections the hub lists, in order; `among` narrows the keys for a kind with fewer. */
export function visibleEditSections(
  rights: EditRights,
  among: readonly EditSection[] = EDIT_SECTIONS
): EditSection[] {
  return among.filter((s) => mayOpenEditSection(s, rights));
}

/** The route of the hub (no section) or of one section. */
export function editSectionHref<B extends EditBase = '/associations'>(
  slug: string,
  section?: EditSection | null,
  base: B = '/associations' as B
): `${B}/${string}/edit` | `${B}/${string}/edit/${EditSection}` {
  const root = `${base}/${encodeURIComponent(slug)}/edit` as const;
  return section ? `${root}/${section}` : root;
}

/** The localized names a trail is drawn with; the structure is `editTrail`'s, never the caller's. */
export interface EditTrailLabels {
  directory: string;
  directoryHref: string;
  /** The entity's own name; absent while it loads. */
  asso?: string;
  edit: string;
  section?: string;
  /** Where the entity's own public page lives; `/associations` unless it is a list. */
  base?: EditBase;
}

/**
 * The path to an edit page: directory > the entity > the management hub > the open section.
 * Back goes to the previous crumb, so this one function IS the back behaviour of every level.
 */
export function editTrail(
  slug: string,
  section: EditSection | null,
  labels: EditTrailLabels
): { label: string; href: string }[] {
  const base = labels.base ?? '/associations';
  const trail = [{ label: labels.directory, href: labels.directoryHref }];
  if (labels.asso !== undefined) {
    trail.push({ label: labels.asso, href: `${base}/${encodeURIComponent(slug)}` });
  }
  trail.push({ label: labels.edit, href: editSectionHref(slug, null, base) });
  if (section) {
    trail.push({
      label: labels.section ?? section,
      href: editSectionHref(slug, section, base),
    });
  }
  return trail;
}
