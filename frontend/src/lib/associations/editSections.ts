/**
 * THE SECTIONS OF AN ASSOCIATION'S MANAGEMENT AREA, AND WHO MAY OPEN EACH.
 *
 * A section is a ROUTE segment (`/associations/<slug>/edit/<section>`), so the segment is user
 * input: anyone may type `/edit/archive`. The old page validated a requested section only against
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
  holdsAnyRight,
  INSTITUTION_PLATFORM_ADMIN_FLAGS,
  mayActOnAssociation,
  PUBLISHER_PRESET,
  type Association,
} from '$lib/associations/api';
import { mayWriteFields, PROFILE_FORM_FIELDS } from '$lib/associations/updateFields';

/**
 * THE HUB'S GROUPS, IN ORDER (owner, 2026-12-09): five HEADED groups, then a bottom zone apart. The
 * ONE place the order, the grouping and the keys are written - the hub of every kind and both
 * routes read it, never a list of their own. A group a reader (or a kind) has no section in is not
 * drawn. The headings are localized by `editSectionView.ts`, keyed by `EditGroupKey`.
 */
export const EDIT_GROUPS = [
  { key: 'identity', sections: ['profile'] },
  { key: 'people', sections: ['members', 'membership'] },
  { key: 'money', sections: ['shop', 'sales', 'collection'] },
  { key: 'activities', sections: ['forms', 'bookings', 'partnerships', 'collaborations'] },
  { key: 'vault', sections: ['documents'] },
] as const;

/** The sections drawn apart, under every group: the reversible and destructive controls. */
export const EDIT_BOTTOM_SECTIONS = ['archive'] as const;

export type EditGroupKey = (typeof EDIT_GROUPS)[number]['key'];

export type EditSection =
  | (typeof EDIT_GROUPS)[number]['sections'][number]
  | (typeof EDIT_BOTTOM_SECTIONS)[number];

/** Every section key, in hub order (groups first, then the bottom zone). */
export const EDIT_SECTIONS: readonly EditSection[] = [
  ...EDIT_GROUPS.flatMap((g) => g.sections as readonly EditSection[]),
  ...EDIT_BOTTOM_SECTIONS,
];

/**
 * The URL segments of the 13-section hub and where each now lives (owner, 2026-12-09). Old
 * notifications, bookmarks and the forms' return flow still carry them, so every one REDIRECTS
 * (`resolveEditSection`). `payments` held two things, the shop and the Lydia account: it lands on
 * `shop` (the boutique was its page) and a reader without the shop right is moved on to
 * `collection` (`refusedSectionTarget`), where the Lydia account is a block. `audience`
 * became a block of `profile`; `delegation` merged with the Lydia account in `collection`.
 * `partnerships` kept its key and is not listed.
 */
export const LEGACY_EDIT_SECTIONS: Readonly<Record<string, EditSection>> = {
  payments: 'shop',
  achats: 'sales',
  cotisations: 'membership',
  delegation: 'collection',
  formulaires: 'forms',
  reservations: 'bookings',
  republications: 'collaborations',
  audience: 'profile',
  danger: 'archive',
};

/**
 * The three tiers the rights are read from; see `mayActOnAssociation`. The platform admin holds
 * only the platform acts unseated: `memberPermissions` is their own row once they seated themselves.
 */
export interface EditPermissionContext {
  isGlobalAdmin: boolean;
  isSuperAdmin: boolean;
  memberPermissions?: number;
}

/** Narrows an untrusted string (a URL segment, a query value) to a section key. */
export function parseEditSection(value: string | null | undefined): EditSection | null {
  return (EDIT_SECTIONS as readonly string[]).includes(value ?? '') ? (value as EditSection) : null;
}

/**
 * Like `parseEditSection`, but an OLD segment (`LEGACY_EDIT_SECTIONS`) maps to the section it
 * moved to: what both routes' loaders redirect on, so no old link dies. `null` is neither.
 */
export function resolveEditSection(value: string | null | undefined): EditSection | null {
  const current = parseEditSection(value);
  if (current) return current;
  if (value && Object.prototype.hasOwnProperty.call(LEGACY_EDIT_SECTIONS, value)) {
    return LEGACY_EDIT_SECTIONS[value];
  }
  return null;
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
  /**
   * The READS the server keeps to the entity's own members (`@MembersOnly`, owner, 2026-12-24):
   * the cotisants roster and its export (`MANAGE_MEMBERS`), the purchases and their exports
   * (`MANAGE_PRODUCTS`), a form's answers (`MANAGE_FORMS`). Neither the platform admin nor the
   * parent BDE's super-admin passes unseated, though both keep `members`, `products` and `forms`
   * (the management of the entity), so a screen drawing one of these reads asks THESE, or the
   * server answers 403 under a control that was offered.
   */
  cotisants: boolean;
  purchases: boolean;
  formAnswers: boolean;
  /** `MANAGE_BOOKINGS` (D30): the entity's bookable spaces. */
  bookings: boolean;
  partnerships: boolean;
  proposals: boolean;
  payoutAccount: boolean;
  audience: boolean;
  /** Archiving, the `archive` section's reversible card: the `archived` field's right. */
  archive: boolean;
  /** The delete card inside `archive`. */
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
    // The vault, the notes and the documents are the entity's own members' (owner, 2026-12-24):
    // neither the platform admin nor the parent BDE reads them unseated.
    documents: mayActOnAssociation(AssociationPermissionFlag.MANAGE_DOCUMENTS, {
      ...typed,
      membersOnly: true,
    }),
    products: may(AssociationPermissionFlag.MANAGE_PRODUCTS),
    forms: may(AssociationPermissionFlag.MANAGE_FORMS),
    cotisants: mayActOnAssociation(AssociationPermissionFlag.MANAGE_MEMBERS, {
      ...typed,
      membersOnly: true,
    }),
    purchases: mayActOnAssociation(AssociationPermissionFlag.MANAGE_PRODUCTS, {
      ...typed,
      membersOnly: true,
    }),
    formAnswers: mayActOnAssociation(AssociationPermissionFlag.MANAGE_FORMS, {
      ...typed,
      membersOnly: true,
    }),
    bookings: may(AssociationPermissionFlag.MANAGE_BOOKINGS),
    partnerships: may(AssociationPermissionFlag.MANAGE_PARTNERSHIPS),
    // Republications (POST_AS_ASSO) and co-organisations (PROPOSE_EVENT) share one queue.
    proposals:
      may(AssociationPermissionFlag.POST_AS_ASSO) || may(AssociationPermissionFlag.PROPOSE_EVENT),
    // All of Lydia stays a platform act: the admin keeps it without a seat (owner, 2026-12-24).
    payoutAccount: mayActOnAssociation(AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT, {
      ...typed,
      platformAct: true,
    }),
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
  /** The caller's own roster bitmask (null when not a member) - never the board flag. */
  memberPermissions: number | null | undefined;
}): boolean {
  return ctx.isGlobalAdmin || ctx.isSuperAdmin || holdsAnyRight(ctx.memberPermissions);
}

/**
 * The CONTROLS a section is made of, where a section holds several the rights gate differently
 * (owner, 2026-12-09: "each block keeps its own gate"). `audience` is the institution/BDE-star
 * block of `profile`; `lydia` and `delegation` are the two blocks of `collection`.
 */
export type EditBlock = 'audience' | 'lydia' | 'delegation';

/** Whether a reader holding `rights` may use `block`: the right each block was gated on before the merge. */
export function mayOpenEditBlock(block: EditBlock, rights: EditRights): boolean {
  switch (block) {
    case 'audience':
      return rights.audience;
    case 'lydia':
      return rights.payoutAccount;
    case 'delegation':
      return rights.products;
  }
}

/** Whether `kind` draws `block` at all: a list has no Lydia account, an institution no money. */
export function kindHasBlock(kind: Association['type'], block: EditBlock): boolean {
  switch (block) {
    case 'audience':
      // Every kind has one: a list's is its BDE's to narrow, as an association's (owner, 2026-12-17).
      return true;
    case 'lydia':
      return kind === 'association';
    case 'delegation':
      return kind !== 'institution';
  }
}

/**
 * Whether `section` may be drawn for a reader holding `rights`. `profile` is the one open to all:
 * drawn read-only, and editable on `rights.profile`. A section made of blocks opens when the reader
 * may open ANY of them (`collection`), so no right that opened a page before closes it now.
 */
export function mayOpenEditSection(section: EditSection, rights: EditRights): boolean {
  switch (section) {
    case 'profile':
      return true;
    case 'members':
      return rights.members;
    case 'membership':
      return rights.members || rights.products;
    case 'shop':
      return rights.products;
    case 'sales':
      // The purchases are an own-members read: the section opens for those, not for a BDE unseated.
      return rights.purchases;
    case 'collection':
      return mayOpenEditBlock('lydia', rights) || mayOpenEditBlock('delegation', rights);
    case 'documents':
      return rights.documents;
    case 'forms':
      return rights.forms;
    case 'bookings':
      return rights.bookings;
    case 'partnerships':
      return rights.partnerships;
    case 'collaborations':
      return rights.proposals;
    case 'archive':
      return rights.archive;
  }
}

/**
 * Where a reader goes when the section named in the URL is refused: the section that now holds what
 * they could do, else `null` (the hub). The legacy `payments` link lands on `shop`, but a payout-only
 * member (`MANAGE_PAYOUT_ACCOUNT` without `MANAGE_PRODUCTS`) holds no shop: their Lydia account is a
 * block of `collection`. The rights are known only after the roster loads, so the loaders cannot
 * decide this; both edit pages ask this ONE function from their refusal guard instead of each
 * issuing a second redirect of its own.
 */
export function refusedSectionTarget(
  kind: Association['type'],
  section: EditSection,
  rights: EditRights
): EditSection | null {
  if (
    section === 'shop' &&
    !mayOpenEditSection('shop', rights) &&
    kindHasSection(kind, 'collection') &&
    mayOpenEditSection('collection', rights)
  ) {
    return 'collection';
  }
  return null;
}

/**
 * THE ONE TABLE OF WHICH SECTIONS EACH KIND OF ENTITY HAS (owner, 2026-10-31, widened 2026-11-02,
 * regrouped 2026-12-09). An association has every section. A LIST keeps the shop, its membership,
 * its sales and a `collection` of delegation alone (it holds no Lydia account and collects through
 * a payment DELEGATION to an association that accepts it). An INSTITUTION collects nothing: no
 * shop, membership, sales or collection; its audience is a block of its profile. Both keep
 * documents, forms, bookable spaces, partnerships and the collaboration queue. The rights are the
 * SAME `mayOpenEditSection` answers; only the roster of keys differs.
 *
 * The permission editor's offered flags are derived from THIS table AND the kind's excluded flags
 * (`permissionMaskFor`), so a kind is never offered a right it cannot hold - a list is offered the
 * shop and never the bank account.
 */
const MONEY_SECTIONS: readonly EditSection[] = ['membership', 'shop', 'sales', 'collection'];

export const EDIT_SECTIONS_BY_KIND: Record<Association['type'], readonly EditSection[]> = {
  association: EDIT_SECTIONS,
  list: EDIT_SECTIONS,
  institution: EDIT_SECTIONS.filter((s) => !MONEY_SECTIONS.includes(s)),
};

/** The sections a list's management area has (see `EDIT_SECTIONS_BY_KIND`). */
export const LIST_EDIT_SECTIONS: readonly EditSection[] = EDIT_SECTIONS_BY_KIND.list;

/** The association rights each section is gated on, mirroring `mayOpenEditSection`. */
const SECTION_FLAGS: Record<EditSection, readonly AssociationPermissionFlag[]> = {
  profile: [AssociationPermissionFlag.EDIT_PROFILE],
  members: [AssociationPermissionFlag.MANAGE_MEMBERS],
  membership: [AssociationPermissionFlag.MANAGE_MEMBERS, AssociationPermissionFlag.MANAGE_PRODUCTS],
  shop: [AssociationPermissionFlag.MANAGE_PRODUCTS],
  sales: [AssociationPermissionFlag.MANAGE_PRODUCTS],
  collection: [
    AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT,
    AssociationPermissionFlag.MANAGE_PRODUCTS,
  ],
  documents: [AssociationPermissionFlag.MANAGE_DOCUMENTS],
  forms: [AssociationPermissionFlag.MANAGE_FORMS],
  bookings: [AssociationPermissionFlag.MANAGE_BOOKINGS],
  partnerships: [AssociationPermissionFlag.MANAGE_PARTNERSHIPS],
  collaborations: [AssociationPermissionFlag.POST_AS_ASSO, AssociationPermissionFlag.PROPOSE_EVENT],
  archive: [AssociationPermissionFlag.MANAGE_MEMBERS],
};

/**
 * The permission bits a kind's role editor offers: the union of the flags of its sections, minus
 * the flags its kind excludes (`TYPE_EXCLUDED_FLAGS`: a list's `collection` carries delegation and its `shop` the shop,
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

/** One headed group of the hub, with the sections of it a reader may open (never empty). */
export interface EditHubGroup {
  key: EditGroupKey;
  sections: EditSection[];
}

/**
 * THE HUB, as data: the headed groups in order, each with only the sections `kind` has AND the
 * reader may open (an empty group is dropped, heading included), then the bottom zone apart. Both
 * routes draw exactly this - there is no per-route list.
 */
export function editHubLayout(
  rights: EditRights,
  kind: Association['type']
): { groups: EditHubGroup[]; bottom: EditSection[] } {
  const open = (s: EditSection) => kindHasSection(kind, s) && mayOpenEditSection(s, rights);
  const groups: EditHubGroup[] = [];
  for (const group of EDIT_GROUPS) {
    const sections = (group.sections as readonly EditSection[]).filter(open);
    if (sections.length > 0) groups.push({ key: group.key, sections });
  }
  return { groups, bottom: EDIT_BOTTOM_SECTIONS.filter(open) };
}
