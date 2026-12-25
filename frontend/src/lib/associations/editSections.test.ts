/**
 * THE RIGHTS A SECTION IS GATED ON, and the path that makes Back go up exactly one level.
 *
 * The old edit page validated a requested section only against its static list, so a typed
 * `/edit/archive` (or `?section=`) opened a section its reader held no right for. A section is a
 * route segment now, which makes the segment user input: `mayOpenEditSection` is what refuses it.
 */
import { describe, it, expect } from 'vitest';
import {
  ALL_PERMISSION_FLAGS,
  ASSOCIATION_ADMIN_PRESET,
  AssociationPermissionFlag,
  PUBLISHER_PRESET,
} from '$lib/associations/api';
import {
  EDIT_SECTIONS,
  EDIT_SECTIONS_BY_KIND,
  LIST_EDIT_SECTIONS,
  mayEnterEditArea,
  adminPresetFor,
  entityBase,
  kindHasBlock,
  kindHasSection,
  refusedSectionTarget,
  kindOffersFlag,
  permissionMaskFor,
  editRights,
  editSectionHref,
  editTrail,
  mayOpenEditBlock,
  mayOpenEditSection,
  newMemberDefaultFor,
  parseEditSection,
  visibleEditSections,
} from './editSections';
import { previousCrumb } from '$lib/components/navigation/breadcrumb';

const none = { isGlobalAdmin: false, isSuperAdmin: false, memberPermissions: 0 };
// A platform admin who seated themselves with every flag (elevation, 2026-12-24).
const seatedAdmin = { ...none, isGlobalAdmin: true, memberPermissions: ALL_PERMISSION_FLAGS };
const withFlags = (...flags: AssociationPermissionFlag[]) => ({
  ...none,
  memberPermissions: flags.reduce((a, f) => a | f, 0),
});

describe('which sections a reader may open', () => {
  it('gives a member holding no right the profile alone', () => {
    expect(visibleEditSections(editRights(none))).toEqual(['profile']);
  });

  it('refuses every gated section to a member without its flag', () => {
    const rights = editRights(none);
    for (const s of EDIT_SECTIONS.filter((x) => x !== 'profile')) {
      expect(mayOpenEditSection(s, rights), s).toBe(false);
    }
  });

  it('opens a section on its own flag and no other', () => {
    const forms = editRights(withFlags(AssociationPermissionFlag.MANAGE_FORMS));
    expect(visibleEditSections(forms)).toEqual(['profile', 'forms']);
    const docs = editRights(withFlags(AssociationPermissionFlag.MANAGE_DOCUMENTS));
    expect(mayOpenEditSection('documents', docs)).toBe(true);
    expect(mayOpenEditSection('forms', docs)).toBe(false);
  });

  /**
   * EDIT_PROFILE (owner, 2026-11-02): the profile is editable on its own right, never on
   * MANAGE_MEMBERS, which used to carry it. The section opens for everyone, read-only without it.
   */
  it('makes the profile editable on EDIT_PROFILE alone, never on MANAGE_MEMBERS', () => {
    const profile = editRights(withFlags(AssociationPermissionFlag.EDIT_PROFILE));
    expect(profile.profile).toBe(true);
    expect(profile.members).toBe(false);
    expect(visibleEditSections(profile)).toEqual(['profile']);
    const members = editRights(withFlags(AssociationPermissionFlag.MANAGE_MEMBERS));
    expect(members.profile).toBe(false);
    expect(mayOpenEditSection('members', members)).toBe(true);
  });

  it("gives a list's parent to the platform admin alone, whatever the flags", () => {
    expect(editRights({ ...none, isGlobalAdmin: true }).parent).toBe(true);
    expect(editRights({ ...none, isSuperAdmin: true }).parent).toBe(false);
    expect(editRights(withFlags(AssociationPermissionFlag.EDIT_PROFILE)).parent).toBe(false);
  });

  it('lets a BDE super-admin edit the profile, as the server grants it', () => {
    expect(editRights({ ...none, isSuperAdmin: true }).profile).toBe(true);
    // The platform admin is no exception to the seat (owner, 2026-12-24: elevation).
    expect(editRights({ ...none, isGlobalAdmin: true }).profile).toBe(false);
    expect(editRights({ ...seatedAdmin }).profile).toBe(true);
  });

  it('opens the archive on MANAGE_MEMBERS, never on EDIT_PROFILE', () => {
    const F = AssociationPermissionFlag;
    expect(editRights(withFlags(F.MANAGE_MEMBERS)).archive).toBe(true);
    expect(editRights(withFlags(F.EDIT_PROFILE)).archive).toBe(false);
    expect(mayOpenEditSection('archive', editRights(withFlags(F.EDIT_PROFILE)))).toBe(false);
  });

  it('opens the bookings section on MANAGE_BOOKINGS alone, never on MANAGE_FORMS (D30)', () => {
    const bookings = editRights(withFlags(AssociationPermissionFlag.MANAGE_BOOKINGS));
    expect(visibleEditSections(bookings)).toEqual(['profile', 'bookings']);
    const forms = editRights(withFlags(AssociationPermissionFlag.MANAGE_FORMS));
    expect(mayOpenEditSection('bookings', forms)).toBe(false);
    const list = editRights(withFlags(AssociationPermissionFlag.MANAGE_BOOKINGS), 'list');
    expect(visibleEditSections(list, LIST_EDIT_SECTIONS)).toEqual(['profile', 'bookings']);
  });

  it('opens the shop on the shop right, and membership on members OR shop', () => {
    const shop = editRights(withFlags(AssociationPermissionFlag.MANAGE_PRODUCTS));
    expect(mayOpenEditSection('shop', shop)).toBe(true);
    expect(mayOpenEditSection('sales', shop)).toBe(true);
    expect(mayOpenEditSection('membership', shop)).toBe(true);
    expect(mayOpenEditSection('members', shop)).toBe(false);
  });

  it('opens the proposal queue on either of its two flags', () => {
    expect(
      mayOpenEditSection(
        'collaborations',
        editRights(withFlags(AssociationPermissionFlag.PROPOSE_EVENT))
      )
    ).toBe(true);
    expect(
      mayOpenEditSection(
        'collaborations',
        editRights(withFlags(AssociationPermissionFlag.POST_AS_ASSO))
      )
    ).toBe(true);
  });

  it('gives archive to whoever may archive and the audience block to a global admin or BDE star', () => {
    expect(
      mayOpenEditSection('archive', editRights(withFlags(AssociationPermissionFlag.MANAGE_MEMBERS)))
    ).toBe(true);
    // An association's own admin never holds the audience, however many flags they have.
    const everyFlag = withFlags(
      ...(Object.values(AssociationPermissionFlag).filter(
        (v) => typeof v === 'number'
      ) as AssociationPermissionFlag[])
    );
    expect(mayOpenEditBlock('audience', editRights(everyFlag))).toBe(false);
    expect(mayOpenEditBlock('audience', editRights({ ...none, isGlobalAdmin: true }))).toBe(true);
    expect(mayOpenEditBlock('audience', editRights({ ...none, isSuperAdmin: true }))).toBe(true);
  });

  // Owner, 2026-12-02: "les institutions devraient pouvoir se gerer elle-meme au niveau de leurs
  // membres, commes les associations" - the roster is MANAGE_MEMBERS on every kind.
  it("opens an institution's roster to its own MANAGE_MEMBERS holder, as an association's", () => {
    const manager = withFlags(AssociationPermissionFlag.MANAGE_MEMBERS);
    expect(mayOpenEditSection('members', editRights(manager, 'institution'))).toBe(true);
    expect(mayOpenEditSection('members', editRights(manager))).toBe(true);
    expect(mayOpenEditSection('members', editRights({ ...seatedAdmin }, 'institution'))).toBe(true);
    expect(
      mayOpenEditSection('members', editRights({ ...none, isGlobalAdmin: true }, 'institution'))
    ).toBe(false);
    // A member without the right, and a BDE star (no BDE governs an institution), do not.
    expect(
      mayOpenEditSection(
        'members',
        editRights(withFlags(AssociationPermissionFlag.POST_AS_ASSO), 'institution')
      )
    ).toBe(false);
    expect(
      mayOpenEditSection('members', editRights({ ...none, isSuperAdmin: true }, 'institution'))
    ).toBe(false);
    // Its archive stays the platform admin's (lead, 2026-12-02): the roster is not the danger zone.
    expect(mayOpenEditSection('archive', editRights(manager, 'institution'))).toBe(false);
    expect(
      mayOpenEditSection('archive', editRights({ ...none, isGlobalAdmin: true }, 'institution'))
    ).toBe(true);
    expect(mayOpenEditSection('archive', editRights(manager, 'association'))).toBe(true);
  });

  it("keeps an institution's BDE-only flags out of its manager's reach, even when it holds them", () => {
    const F = AssociationPermissionFlag;
    const holder = withFlags(F.MANAGE_MEMBERS, F.MODERATE, F.VALIDATE_EVENTS, F.MANAGE_ASSO);
    expect(editRights(holder, 'institution').grantable).toBe(F.MANAGE_MEMBERS);
    expect(editRights(holder, 'association').grantable & F.MODERATE).toBe(F.MODERATE);
    expect(editRights({ ...none, isGlobalAdmin: true }, 'institution').grantable & F.MODERATE).toBe(
      F.MODERATE
    );
  });

  it("caps what an institution's manager may grant at its own row, never at the BDE tier", () => {
    const F = AssociationPermissionFlag;
    const own = withFlags(F.MANAGE_MEMBERS, F.POST_AS_ASSO);
    expect(editRights(own, 'institution').grantable).toBe(F.MANAGE_MEMBERS | F.POST_AS_ASSO);
    // The super-admin tier is dropped on an institution, whatever the context says.
    expect(editRights({ ...own, isSuperAdmin: true }, 'institution').grantable).toBe(
      F.MANAGE_MEMBERS | F.POST_AS_ASSO
    );
    expect(editRights({ ...own, isSuperAdmin: true }, 'association').grantable).toBe(
      editRights({ ...none, isGlobalAdmin: true }).grantable
    );
    expect(editRights(own, 'institution').grantable & F.MODERATE).toBe(0);
  });

  it('gives a BDE super-admin nothing on an institution: it has no governing BDE', () => {
    const star = editRights({ ...none, isSuperAdmin: true }, 'institution');
    expect(visibleEditSections(star)).toEqual(['profile']);
    expect(star.delete).toBe(false);
    expect(mayOpenEditSection('archive', star)).toBe(false);
    // Its own members keep their flags.
    const own = editRights(withFlags(AssociationPermissionFlag.MANAGE_DOCUMENTS), 'institution');
    expect(own.documents).toBe(true);
  });

  it('keeps an institution audience to the global admin', () => {
    const star = editRights({ ...none, isSuperAdmin: true }, 'institution');
    expect(mayOpenEditBlock('audience', star)).toBe(false);
    expect(
      mayOpenEditBlock('audience', editRights({ ...none, isGlobalAdmin: true }, 'institution'))
    ).toBe(true);
  });

  it('keeps deleting an institution to the global admin (owner, 2026-11-02)', () => {
    expect(editRights({ ...none, isSuperAdmin: true }, 'institution').delete).toBe(false);
    expect(editRights({ ...none, isGlobalAdmin: true }, 'institution').delete).toBe(true);
    // The BDE star keeps the associations and lists it governs.
    expect(editRights({ ...none, isSuperAdmin: true }, 'association').delete).toBe(true);
    expect(editRights({ ...none, isSuperAdmin: true }, 'list').delete).toBe(true);
  });

  // Owner, 2026-11-02 (G3): a list keeps the shop, its membership, its sales, and collects through
  // a delegation - its money sections stay, with no Lydia account of its own (2026-12-09 regroup).
  it('gives a list its sections in hub order, its money ones included', () => {
    const admin = editRights({ ...seatedAdmin }, 'list');
    expect(visibleEditSections(admin, LIST_EDIT_SECTIONS)).toEqual([
      'profile',
      'members',
      'membership',
      'shop',
      'sales',
      'collection',
      'forms',
      'bookings',
      'partnerships',
      'collaborations',
      'documents',
      'archive',
    ]);
    const plain = editRights(none, 'list');
    expect(visibleEditSections(plain, LIST_EDIT_SECTIONS)).toEqual(['profile']);
    // Its audience is a block of its profile, drawn for its BDE and the platform admin only.
    expect(kindHasBlock('list', 'audience')).toBe(true);
    expect(mayOpenEditBlock('audience', plain)).toBe(false);
    expect(mayOpenEditBlock('audience', editRights({ ...none, isSuperAdmin: true }, 'list'))).toBe(
      true
    );
  });

  it('moves a payout-only member off the refused shop (the legacy payments link) to collection', () => {
    const payoutOnly = editRights(
      withFlags(AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT),
      'association'
    );
    expect(mayOpenEditSection('shop', payoutOnly)).toBe(false);
    expect(refusedSectionTarget('association', 'shop', payoutOnly)).toBe('collection');
    // A products holder opens the shop itself; a reader with neither right lands on the hub.
    const products = editRights(
      withFlags(AssociationPermissionFlag.MANAGE_PRODUCTS),
      'association'
    );
    expect(refusedSectionTarget('association', 'shop', products)).toBeNull();
    expect(refusedSectionTarget('association', 'shop', editRights(none, 'association'))).toBeNull();
    // Only the shop has a successor; a list holds no payout account.
    expect(refusedSectionTarget('association', 'sales', payoutOnly)).toBeNull();
    expect(
      refusedSectionTarget(
        'list',
        'shop',
        editRights(withFlags(AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT), 'list')
      )
    ).toBeNull();
  });

  it("opens a list's money sections on its shop right, and never holds its bank account", () => {
    const shop = editRights(withFlags(AssociationPermissionFlag.MANAGE_PRODUCTS), 'list');
    expect(visibleEditSections(shop, LIST_EDIT_SECTIONS)).toEqual([
      'profile',
      'membership',
      'shop',
      'sales',
      'collection',
    ]);
    // Nobody holds a list's payout account - its own member, a BDE star, the platform admin.
    const payout = withFlags(AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT);
    expect(editRights(payout, 'list').payoutAccount).toBe(false);
    expect(editRights({ ...none, isGlobalAdmin: true }, 'list').payoutAccount).toBe(false);
    expect(editRights({ ...none, isGlobalAdmin: true }, 'association').payoutAccount).toBe(true);
    // So a list's collection is its delegation block alone.
    expect(kindHasBlock('list', 'lydia')).toBe(false);
    expect(kindHasBlock('list', 'delegation')).toBe(true);
  });

  it('gives an institution its selling-free sections, its audience a block of the profile', () => {
    expect(EDIT_SECTIONS_BY_KIND.institution).toEqual([
      'profile',
      'members',
      'forms',
      'bookings',
      'partnerships',
      'collaborations',
      'documents',
      'archive',
    ]);
    expect(kindHasBlock('institution', 'audience')).toBe(true);
    expect(editRights({ ...none, isGlobalAdmin: true }, 'institution').products).toBe(false);
    for (const s of ['membership', 'shop', 'sales', 'collection'] as const) {
      expect(kindHasSection('institution', s)).toBe(false);
    }
    expect(EDIT_SECTIONS_BY_KIND.association).toEqual([...EDIT_SECTIONS]);
  });

  it('opens the proposal queue of a list on either of its flags', () => {
    const list = (f: AssociationPermissionFlag) => editRights(withFlags(f), 'list');
    expect(
      visibleEditSections(list(AssociationPermissionFlag.PROPOSE_EVENT), LIST_EDIT_SECTIONS)
    ).toContain('collaborations');
    expect(
      visibleEditSections(list(AssociationPermissionFlag.MANAGE_FORMS), LIST_EDIT_SECTIONS)
    ).toContain('forms');
  });

  // F2: a BDE governing a list (its super-admin) enters the area without being a member - it may
  // delete its lists (owner, 2026-11-02); a member with no right and a stranger may not.
  it('admits a global admin, the BDE governing the entity and its own officers, nobody else', () => {
    const base = { isGlobalAdmin: false, isSuperAdmin: false, memberPermissions: null };
    expect(mayEnterEditArea(base)).toBe(false);
    expect(mayEnterEditArea({ ...base, isSuperAdmin: true })).toBe(true);
    expect(mayEnterEditArea({ ...base, isGlobalAdmin: true })).toBe(true);
    expect(mayEnterEditArea({ ...base, memberPermissions: 0 })).toBe(false);
    // A member holding only a non-board right enters: the roster `isAdmin` (MANAGE_MEMBERS) is not the gate.
    expect(
      mayEnterEditArea({ ...base, memberPermissions: AssociationPermissionFlag.PROPOSE_EVENT })
    ).toBe(true);
  });

  it('gives a global admin every section', () => {
    expect(visibleEditSections(editRights({ ...seatedAdmin }))).toEqual([...EDIT_SECTIONS]);
  });
});

describe('parseEditSection', () => {
  it('accepts a section key and nothing else', () => {
    expect(parseEditSection('collaborations')).toBe('collaborations');
    // An old segment is not a section any more: `resolveEditSection` maps it.
    expect(parseEditSection('republications')).toBeNull();
    expect(parseEditSection('admin')).toBeNull();
    expect(parseEditSection('')).toBeNull();
    expect(parseEditSection(null)).toBeNull();
    expect(parseEditSection(undefined)).toBeNull();
  });
});

describe('Back goes up exactly one level', () => {
  const labels = {
    directory: 'Associations',
    directoryHref: '/associations',
    asso: 'BDE',
    edit: 'Gestion',
    section: 'Partenariats',
  };

  it('section -> hub', () => {
    const trail = editTrail('bde', 'partnerships', labels);
    expect(trail.map((c) => c.label)).toEqual(['Associations', 'BDE', 'Gestion', 'Partenariats']);
    expect(previousCrumb(trail)?.href).toBe('/associations/bde/edit');
  });

  it('hub -> the public page of the entity', () => {
    expect(previousCrumb(editTrail('bde', null, labels))?.href).toBe('/associations/bde');
  });

  it('public page -> the directory', () => {
    const trail = editTrail('bde', null, labels);
    expect(trail[0]).toEqual({ label: 'Associations', href: '/associations' });
    expect(trail[1].href).toBe('/associations/bde');
  });

  it('every crumb of the path is a link and the last one is the current section', () => {
    const trail = editTrail('bde', 'members', labels);
    expect(trail.every((c) => c.href.startsWith('/'))).toBe(true);
    expect(trail.at(-1)?.href).toBe(editSectionHref('bde', 'members'));
  });

  it('a list keeps every level of its path under /lists', () => {
    const trail = editTrail('liste-x', 'members', {
      ...labels,
      directoryHref: '/lists',
      base: '/lists',
    });
    expect(trail.map((c) => c.href)).toEqual([
      '/lists',
      '/lists/liste-x',
      '/lists/liste-x/edit',
      '/lists/liste-x/edit/members',
    ]);
  });

  it('drops the entity crumb until its name is known', () => {
    const trail = editTrail('bde', null, { ...labels, asso: undefined });
    expect(trail.map((c) => c.label)).toEqual(['Associations', 'Gestion']);
  });
});

describe('the permissions a kind offers are derived from its sections', () => {
  const F = AssociationPermissionFlag;
  const offered = (kind: 'association' | 'list' | 'institution') =>
    Object.values(F)
      .filter((v): v is AssociationPermissionFlag => typeof v === 'number')
      .filter((f) => kindOffersFlag(kind, f));

  it('offers a list the shop and never the bank account (G2)', () => {
    expect(offered('list').sort()).toEqual(
      [
        F.EDIT_PROFILE,
        F.POST_AS_ASSO,
        F.PROPOSE_EVENT,
        F.MANAGE_MEMBERS,
        F.MANAGE_DOCUMENTS,
        F.MANAGE_FORMS,
        F.MANAGE_PRODUCTS,
        F.MANAGE_PARTNERSHIPS,
        F.MANAGE_BOOKINGS,
      ].sort()
    );
  });

  it('offers an institution the same set minus the shop, and never a bank right', () => {
    expect(permissionMaskFor('institution')).toBe(permissionMaskFor('list') & ~F.MANAGE_PRODUCTS);
    expect(kindOffersFlag('institution', F.MANAGE_PRODUCTS)).toBe(false);
    expect(kindOffersFlag('institution', F.MANAGE_PAYOUT_ACCOUNT)).toBe(false);
  });

  it('keeps every right for an association', () => {
    expect(kindOffersFlag('association', F.MANAGE_PRODUCTS)).toBe(true);
    expect(kindOffersFlag('association', F.MANAGE_PAYOUT_ACCOUNT)).toBe(true);
    expect(kindOffersFlag('association', F.MANAGE_PARTNERSHIPS)).toBe(true);
  });

  it('presets a new list admin with the shop and never the bank account (7455)', () => {
    expect(adminPresetFor('list') & F.MANAGE_PAYOUT_ACCOUNT).toBe(0);
    expect(adminPresetFor('list') & F.MANAGE_PRODUCTS).toBe(F.MANAGE_PRODUCTS);
    expect(adminPresetFor('list')).toBe(7455);
    expect(adminPresetFor('institution') & (F.MANAGE_PRODUCTS | F.MANAGE_PAYOUT_ACCOUNT)).toBe(0);
    expect(adminPresetFor('list') & F.MANAGE_PARTNERSHIPS).toBe(F.MANAGE_PARTNERSHIPS);
    expect(adminPresetFor('association')).toBe(ASSOCIATION_ADMIN_PRESET);
  });

  it("hands an institution's first admin the same preset as any kind, MANAGE_MEMBERS included", () => {
    expect(adminPresetFor('institution') & F.MANAGE_MEMBERS).toBe(F.MANAGE_MEMBERS);
  });

  it("defaults an institution's new member to the publisher preset only when it may be granted", () => {
    expect(newMemberDefaultFor('institution', 0xffff)).toBe(PUBLISHER_PRESET);
    expect(newMemberDefaultFor('institution', F.MANAGE_MEMBERS | F.POST_AS_ASSO)).toBe(0);
    expect(newMemberDefaultFor('association', 0xffff)).toBe(0);
    expect(newMemberDefaultFor('list', 0xffff)).toBe(0);
  });

  it('puts a list under /lists and every other kind under /associations', () => {
    expect(entityBase('list')).toBe('/lists');
    expect(entityBase('association')).toBe('/associations');
    expect(entityBase('institution')).toBe('/associations');
  });
});

describe('the own-members reads (owner, 2026-12-24): a BDE super-admin manages but does not read', () => {
  const bde = { ...none, isSuperAdmin: true, memberPermissions: undefined };
  const admin = { ...none, isGlobalAdmin: true, memberPermissions: undefined };

  it('keeps the BDE its management rights and takes the cotisants, purchases and answers', () => {
    const r = editRights(bde);
    expect(r).toMatchObject({ members: true, products: true, forms: true });
    expect(r).toMatchObject({ cotisants: false, purchases: false, formAnswers: false });
    // The sales section IS the purchases list: closed with it.
    expect(mayOpenEditSection('sales', r)).toBe(false);
    expect(mayOpenEditSection('shop', r)).toBe(true);
  });

  it('closes them to an unseated platform admin and opens them once seated', () => {
    expect(editRights(admin)).toMatchObject({
      cotisants: false,
      purchases: false,
      formAnswers: false,
    });
    expect(editRights(seatedAdmin)).toMatchObject({
      cotisants: true,
      purchases: true,
      formAnswers: true,
    });
  });
});
