/**
 * THE REGROUPED HUB (owner, 2026-12-09): five headed groups, a bottom zone, twelve sections, and
 * not one right lost. The table below is the OLD gate of each of the 13 sections written out, and
 * is compared with the new section/block over EVERY combination of the flags the sections read,
 * for the three tiers and the three kinds - so a regroup that dropped or widened a right fails
 * here, whatever the wording of the registry.
 */
import { describe, it, expect } from 'vitest';
import { ALL_PERMISSION_FLAGS, AssociationPermissionFlag as F } from '$lib/associations/api';
import {
  EDIT_BOTTOM_SECTIONS,
  EDIT_GROUPS,
  EDIT_SECTIONS,
  EDIT_SECTIONS_BY_KIND,
  LEGACY_EDIT_SECTIONS,
  editHubLayout,
  editRights,
  kindHasBlock,
  mayOpenEditBlock,
  mayOpenEditSection,
  parseEditSection,
  resolveEditSection,
  type EditRights,
  type EditSection,
} from './editSections';
import { buildEditHub, editGroupLabel, editSectionLabel } from './editSectionView';

const FLAGS = [
  F.MANAGE_MEMBERS,
  F.MANAGE_PRODUCTS,
  F.MANAGE_PAYOUT_ACCOUNT,
  F.MANAGE_FORMS,
  F.MANAGE_BOOKINGS,
  F.MANAGE_PARTNERSHIPS,
  F.MANAGE_DOCUMENTS,
  F.POST_AS_ASSO,
  F.PROPOSE_EVENT,
];

const TIERS = [
  { isGlobalAdmin: false, isSuperAdmin: false },
  { isGlobalAdmin: true, isSuperAdmin: false },
  { isGlobalAdmin: false, isSuperAdmin: true },
];

/** Every reader: each subset of the flags, under each tier. */
function* readers() {
  for (let mask = 0; mask < 1 << FLAGS.length; mask++) {
    const memberPermissions = FLAGS.reduce((a, f, i) => (mask & (1 << i) ? a | f : a), 0);
    for (const tier of TIERS) yield { ...tier, memberPermissions };
  }
}

/** The 13 sections as they were gated, one entry per OLD key. */
const OLD_GATES: Record<string, (r: EditRights) => boolean> = {
  profile: () => true,
  members: (r) => r.members,
  payments: (r) => r.payoutAccount || r.products,
  documents: (r) => r.documents,
  // The purchases list is an own-members read (owner, 2026-12-24): the sales section follows it.
  achats: (r) => r.purchases,
  cotisations: (r) => r.members || r.products,
  delegation: (r) => r.products,
  formulaires: (r) => r.forms,
  reservations: (r) => r.bookings,
  partnerships: (r) => r.partnerships,
  republications: (r) => r.proposals,
  audience: (r) => r.audience,
  danger: (r) => r.archive,
};

/** Where each old key's controls are now, as the readers' right to open them. */
const NEW_GATES: Record<string, (r: EditRights) => boolean> = {
  profile: (r) => mayOpenEditSection('profile', r),
  members: (r) => mayOpenEditSection('members', r),
  // The shop block (the boutique) or the Lydia block (the account): the page held both.
  payments: (r) => mayOpenEditSection('shop', r) || mayOpenEditBlock('lydia', r),
  documents: (r) => mayOpenEditSection('documents', r),
  achats: (r) => mayOpenEditSection('sales', r),
  cotisations: (r) => mayOpenEditSection('membership', r),
  delegation: (r) => mayOpenEditBlock('delegation', r),
  formulaires: (r) => mayOpenEditSection('forms', r),
  reservations: (r) => mayOpenEditSection('bookings', r),
  partnerships: (r) => mayOpenEditSection('partnerships', r),
  republications: (r) => mayOpenEditSection('collaborations', r),
  audience: (r) => mayOpenEditBlock('audience', r),
  danger: (r) => mayOpenEditSection('archive', r),
};

describe('no right is lost in the regroup', () => {
  it('opens every old section controls to exactly the readers who held them', () => {
    expect(Object.keys(NEW_GATES).sort()).toEqual(Object.keys(OLD_GATES).sort());
    for (const kind of ['association', 'list', 'institution'] as const) {
      for (const reader of readers()) {
        const rights = editRights(reader, kind);
        for (const old of Object.keys(OLD_GATES)) {
          expect(NEW_GATES[old](rights), `${kind} ${old} ${JSON.stringify(reader)}`).toBe(
            OLD_GATES[old](rights)
          );
        }
      }
    }
  });

  it('reaches every old destination from the hub of an association', () => {
    // The hub of an association draws the section holding each block the reader may use.
    for (const reader of readers()) {
      const rights = editRights(reader, 'association');
      const layout = editHubLayout(rights, 'association');
      const drawn = new Set<EditSection>([
        ...layout.groups.flatMap((g) => g.sections),
        ...layout.bottom,
      ]);
      if (mayOpenEditBlock('lydia', rights)) expect(drawn.has('collection')).toBe(true);
      if (mayOpenEditBlock('delegation', rights)) expect(drawn.has('collection')).toBe(true);
      if (rights.products) expect(drawn.has('shop')).toBe(true);
      if (rights.purchases) expect(drawn.has('sales')).toBe(true);
      if (mayOpenEditBlock('audience', rights)) expect(drawn.has('profile')).toBe(true);
    }
  });

  it('keeps each right on its own block inside the collection section', () => {
    const lydiaOnly = editRights(
      { isGlobalAdmin: false, isSuperAdmin: false, memberPermissions: F.MANAGE_PAYOUT_ACCOUNT },
      'association'
    );
    expect(mayOpenEditSection('collection', lydiaOnly)).toBe(true);
    expect(mayOpenEditBlock('lydia', lydiaOnly)).toBe(true);
    expect(mayOpenEditBlock('delegation', lydiaOnly)).toBe(false);
    expect(mayOpenEditSection('shop', lydiaOnly)).toBe(false);
    const shopOnly = editRights(
      { isGlobalAdmin: false, isSuperAdmin: false, memberPermissions: F.MANAGE_PRODUCTS },
      'association'
    );
    expect(mayOpenEditBlock('lydia', shopOnly)).toBe(false);
    expect(mayOpenEditBlock('delegation', shopOnly)).toBe(true);
    expect(mayOpenEditSection('shop', shopOnly)).toBe(true);
  });
});

describe('the registry', () => {
  it('has five headed groups in the owner order, then archive apart', () => {
    expect(EDIT_GROUPS.map((g) => [g.key, [...g.sections]])).toEqual([
      ['identity', ['profile']],
      ['people', ['members', 'membership']],
      ['money', ['shop', 'sales', 'collection']],
      ['activities', ['forms', 'bookings', 'partnerships', 'collaborations']],
      ['vault', ['documents']],
    ]);
    expect([...EDIT_BOTTOM_SECTIONS]).toEqual(['archive']);
    expect(EDIT_SECTIONS).toHaveLength(12);
    expect(new Set(EDIT_SECTIONS).size).toBe(12);
  });

  it('gives each kind its sections: lists keep money, institutions none', () => {
    expect(EDIT_SECTIONS_BY_KIND.association).toEqual([...EDIT_SECTIONS]);
    expect(EDIT_SECTIONS_BY_KIND.list).toEqual([...EDIT_SECTIONS]);
    expect(EDIT_SECTIONS_BY_KIND.institution).not.toContain('shop');
    expect(EDIT_SECTIONS_BY_KIND.institution).not.toContain('collection');
    expect(EDIT_SECTIONS_BY_KIND.institution).not.toContain('membership');
    expect(EDIT_SECTIONS_BY_KIND.institution).not.toContain('sales');
    expect(kindHasBlock('association', 'lydia')).toBe(true);
    expect(kindHasBlock('list', 'lydia')).toBe(false);
    expect(kindHasBlock('institution', 'delegation')).toBe(false);
  });

  it('redirects every old segment, and only those', () => {
    expect(LEGACY_EDIT_SECTIONS).toEqual({
      payments: 'shop',
      achats: 'sales',
      cotisations: 'membership',
      delegation: 'collection',
      formulaires: 'forms',
      reservations: 'bookings',
      republications: 'collaborations',
      audience: 'profile',
      danger: 'archive',
    });
    for (const [old, now] of Object.entries(LEGACY_EDIT_SECTIONS)) {
      expect(parseEditSection(old), old).toBeNull();
      expect(resolveEditSection(old), old).toBe(now);
      expect(parseEditSection(now), now).toBe(now);
    }
    // A current key resolves to itself; an unknown one, an inherited property and empty to null.
    expect(resolveEditSection('partnerships')).toBe('partnerships');
    expect(resolveEditSection('constructor')).toBeNull();
    expect(resolveEditSection('nope')).toBeNull();
    expect(resolveEditSection(null)).toBeNull();
  });
});

describe('the hub layout and view', () => {
  // A platform admin holds the member rights only once seated (owner, 2026-12-24): the full seat.
  const admin = {
    isGlobalAdmin: true,
    isSuperAdmin: false,
    memberPermissions: ALL_PERMISSION_FLAGS,
  };
  const plain = { isGlobalAdmin: false, isSuperAdmin: false, memberPermissions: 0 };

  it('draws five groups and the bottom zone for a global admin on an association', () => {
    const layout = editHubLayout(editRights(admin, 'association'), 'association');
    expect(layout.groups.map((g) => g.key)).toEqual([
      'identity',
      'people',
      'money',
      'activities',
      'vault',
    ]);
    expect(layout.bottom).toEqual(['archive']);
  });

  it('drops a group the reader or the kind has nothing in, heading included', () => {
    const onlyProfile = editHubLayout(editRights(plain, 'association'), 'association');
    expect(onlyProfile.groups.map((g) => g.key)).toEqual(['identity']);
    expect(onlyProfile.bottom).toEqual([]);
    // An institution has no money group at all.
    const inst = editHubLayout(editRights(admin, 'institution'), 'institution');
    expect(inst.groups.map((g) => g.key)).toEqual(['identity', 'people', 'activities', 'vault']);
    // A list's money group is there, its collection being the delegation alone.
    const list = editHubLayout(editRights(admin, 'list'), 'list');
    expect(list.groups.find((g) => g.key === 'money')?.sections).toEqual([
      'shop',
      'sales',
      'collection',
    ]);
  });

  it('dresses the groups with localized headings and links under the entity base', () => {
    const view = buildEditHub({
      slug: 'bde',
      base: '/associations',
      kind: 'association',
      rights: editRights(admin, 'association'),
      memberCount: 3,
    });
    expect(view.groups.map((g) => g.label)).toEqual(
      ['identity', 'people', 'money', 'activities', 'vault'].map((k) =>
        editGroupLabel(k as Parameters<typeof editGroupLabel>[0])
      )
    );
    expect(view.groups[2].rows.map((r) => r.key)).toEqual(['shop', 'sales', 'collection']);
    expect(view.groups[2].rows[2]).toMatchObject({
      href: '/associations/bde/edit/collection',
      label: editSectionLabel('collection'),
    });
    expect(view.bottom).toHaveLength(1);
    expect(view.bottom[0]).toMatchObject({ key: 'archive', tone: 'danger' });
    // The guided-help anchors: the roster row, and the profile row for a reader holding the audience.
    expect(view.groups[0].rows[0].guideAnchor).toBe('asso.edit.audience');
    expect(view.groups[1].rows[0].guideAnchor).toBe('asso.edit.members');
    const listView = buildEditHub({
      slug: 'liste',
      base: '/lists',
      kind: 'list',
      rights: editRights(admin, 'list'),
      memberCount: 0,
    });
    expect(listView.groups[0].rows[0].guideAnchor).toBe('asso.edit.audience');
    expect(listView.groups[2].rows[2].href).toBe('/lists/liste/edit/collection');
  });
});
