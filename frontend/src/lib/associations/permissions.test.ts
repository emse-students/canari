import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_CORE_FLAGS,
  ASSOCIATION_ADMIN_PRESET,
  AssociationPermissionFlag,
  BDE_ONLY_FLAGS,
  SUPER_ADMIN_EXCLUDED_FLAGS,
  TYPE_EXCLUDED_FLAGS,
  ALL_PERMISSION_FLAGS,
  MEMBER_FLAGS_BEYOND_GRANTER,
  INSTITUTION_PLATFORM_ADMIN_FLAGS,
  mayRemoveMember,
  grantableFlags,
  findBdeAssociationWithFlag,
  hasPermissionFlag,
  holdsBdeFlag,
  holdsModerationDoor,
  mayActOnAssociation,
  offersBdeOnlyFlag,
  type Association,
} from './api';

const { MANAGE_MEMBERS, MANAGE_ASSO, MANAGE_PAYOUT_ACCOUNT, POST_AS_ASSO, VALIDATE_EVENTS } =
  AssociationPermissionFlag;

/** Only the three fields the predicates read; the rest of `Association` is irrelevant here. */
function asso(id: string, isBDE: boolean, permissions?: number): Association {
  return { id, isBDE, permissions } as Association;
}

describe('mayActOnAssociation', () => {
  it('grants a platform administrator only the platform acts unseated (owner, 2026-12-24)', () => {
    const unseated = { isGlobalAdmin: true, isSuperAdmin: false, memberPermissions: undefined };
    for (const flag of [MANAGE_MEMBERS, MANAGE_PAYOUT_ACCOUNT, POST_AS_ASSO]) {
      expect(mayActOnAssociation(flag, unseated)).toBe(false);
      expect(mayActOnAssociation(flag, { ...unseated, platformAct: true })).toBe(true);
      expect(mayActOnAssociation(flag, { ...unseated, memberPermissions: flag })).toBe(true);
    }
  });

  it('drops BOTH the admin and the BDE tier for the entity own members reads (membersOnly)', () => {
    const base = { platformAct: true, membersOnly: true };
    expect(
      mayActOnAssociation(MANAGE_MEMBERS, { ...base, isGlobalAdmin: true, isSuperAdmin: false })
    ).toBe(false);
    expect(
      mayActOnAssociation(MANAGE_MEMBERS, { ...base, isGlobalAdmin: false, isSuperAdmin: true })
    ).toBe(false);
    expect(
      mayActOnAssociation(MANAGE_MEMBERS, {
        ...base,
        isGlobalAdmin: false,
        isSuperAdmin: false,
        memberPermissions: MANAGE_MEMBERS,
      })
    ).toBe(true);
  });

  it('refuses a non-member with no tier', () => {
    expect(
      mayActOnAssociation(MANAGE_MEMBERS, {
        isGlobalAdmin: false,
        isSuperAdmin: false,
        memberPermissions: undefined,
      })
    ).toBe(false);
  });

  it('judges a plain member on their bitmask alone', () => {
    const ctx = { isGlobalAdmin: false, isSuperAdmin: false };
    expect(mayActOnAssociation(MANAGE_MEMBERS, { ...ctx, memberPermissions: MANAGE_MEMBERS })).toBe(
      true
    );
    expect(mayActOnAssociation(MANAGE_MEMBERS, { ...ctx, memberPermissions: POST_AS_ASSO })).toBe(
      false
    );
  });

  it('grants a BDE super-admin an administration right they do not hold locally', () => {
    expect(mayActOnAssociation(MANAGE_MEMBERS, { isGlobalAdmin: false, isSuperAdmin: true })).toBe(
      true
    );
  });

  // These two are the whole point of sharing one predicate: the edit page used to spell the
  // payout-account exception out by hand, so the exception and the rule could drift apart.
  it.each([
    ['MANAGE_PAYOUT_ACCOUNT', MANAGE_PAYOUT_ACCOUNT],
    ['POST_AS_ASSO', POST_AS_ASSO],
  ])('withholds %s from a BDE super-admin', (_name, flag) => {
    expect(mayActOnAssociation(flag, { isGlobalAdmin: false, isSuperAdmin: true })).toBe(false);
    // ... but never from the association's own holder of it.
    expect(
      mayActOnAssociation(flag, {
        isGlobalAdmin: false,
        isSuperAdmin: true,
        memberPermissions: flag,
      })
    ).toBe(true);
  });
});

describe('BDE-wide flag lookup', () => {
  const mine = [asso('club', false, MANAGE_ASSO | VALIDATE_EVENTS), asso('bde', true, MANAGE_ASSO)];

  it('names the BDE association carrying the flag, not just the verdict', () => {
    expect(findBdeAssociationWithFlag(mine, MANAGE_ASSO)?.id).toBe('bde');
    expect(holdsBdeFlag(mine, MANAGE_ASSO)).toBe(true);
  });

  it('ignores the same flag held in a non-BDE association', () => {
    expect(findBdeAssociationWithFlag(mine, VALIDATE_EVENTS)).toBeUndefined();
    expect(holdsBdeFlag(mine, VALIDATE_EVENTS)).toBe(false);
  });

  it('treats a withheld bitmask as no flags rather than guessing', () => {
    expect(holdsBdeFlag([asso('bde', true, undefined)], MANAGE_ASSO)).toBe(false);
  });
});

describe('the moderation door (owner, 2026-11-15, decisions 3 and 4)', () => {
  const { MODERATE } = AssociationPermissionFlag;
  const typed = (type: Association['type'], isBDE: boolean, permissions?: number) =>
    ({ id: type, type, isBDE, permissions }) as Association;

  it('opens to MODERATE in a BDE, or in any institution - governing a space or not', () => {
    expect(holdsModerationDoor([typed('association', true, MODERATE)])).toBe(true);
    expect(holdsModerationDoor([typed('institution', false, MODERATE)])).toBe(true);
    expect(holdsModerationDoor([typed('institution', true, MODERATE)])).toBe(true);
  });

  it('stays shut for MODERATE in a club or a list, and for another flag', () => {
    expect(holdsModerationDoor([typed('association', false, MODERATE)])).toBe(false);
    expect(holdsModerationDoor([typed('list', true, MODERATE)])).toBe(false);
    expect(holdsModerationDoor([typed('institution', false, VALIDATE_EVENTS)])).toBe(false);
    expect(holdsModerationDoor([typed('institution', false, undefined)])).toBe(false);
  });

  it('offers each BDE-only flag where the server honours it', () => {
    // A BDE: all three.
    for (const flag of BDE_ONLY_FLAGS)
      expect(offersBdeOnlyFlag('association', true, flag)).toBe(true);
    // A club: none.
    for (const flag of BDE_ONLY_FLAGS)
      expect(offersBdeOnlyFlag('association', false, flag)).toBe(false);
    // An institution: MODERATE always (its own content), the agenda where it governs a space, never
    // the management of associations.
    expect(offersBdeOnlyFlag('institution', false, MODERATE)).toBe(true);
    expect(offersBdeOnlyFlag('institution', false, VALIDATE_EVENTS)).toBe(false);
    expect(offersBdeOnlyFlag('institution', true, VALIDATE_EVENTS)).toBe(true);
    expect(offersBdeOnlyFlag('institution', true, MANAGE_ASSO)).toBe(false);
  });
});

describe('the constants the server also defines', () => {
  it('keeps the super-admin exclusion set to the two flags that are not administration', () => {
    expect(SUPER_ADMIN_EXCLUDED_FLAGS).toBe(MANAGE_PAYOUT_ACCOUNT | POST_AS_ASSO);
  });

  // Owner, 2026-11-02: nobody holds a list's payout account, nor an institution's shop. The server's
  // table is read from its source, so a change on one side alone fails here.
  it('mirrors the backend TYPE_EXCLUDED_FLAGS, and holds a list payout account for nobody', () => {
    expect(TYPE_EXCLUDED_FLAGS).toEqual({
      association: 0,
      list: MANAGE_PAYOUT_ACCOUNT,
      institution: AssociationPermissionFlag.MANAGE_PRODUCTS | MANAGE_PAYOUT_ACCOUNT,
    });
    const server = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '../../../../apps/social-service/src/associations/entities/association-member.entity.ts'
      ),
      'utf8'
    );
    const table = server.slice(server.indexOf('export const TYPE_EXCLUDED_FLAGS'));
    const body = table.slice(table.indexOf('{'), table.indexOf('};'));
    expect(body).toMatch(/association: 0,/);
    expect(body).toMatch(/list: AssociationPermissionFlag\.MANAGE_PAYOUT_ACCOUNT,/);
    expect(body.replace(/\s+/g, ' ')).toContain(
      'institution: AssociationPermissionFlag.MANAGE_PRODUCTS | AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT'
    );
    const ctx = {
      isGlobalAdmin: true,
      isSuperAdmin: false,
      assoType: 'list' as const,
      memberPermissions: ALL_PERMISSION_FLAGS,
    };
    expect(mayActOnAssociation(MANAGE_PAYOUT_ACCOUNT, ctx)).toBe(false);
    expect(mayActOnAssociation(AssociationPermissionFlag.MANAGE_PRODUCTS, ctx)).toBe(true);
  });

  // Lead, 2026-12-02: the flags an institution's own managers never write. Read from the server's
  // source, so a flag added or dropped on one side alone fails here.
  it('mirrors the backend INSTITUTION_PLATFORM_ADMIN_FLAGS', () => {
    expect(INSTITUTION_PLATFORM_ADMIN_FLAGS).toBe(
      VALIDATE_EVENTS | MANAGE_ASSO | AssociationPermissionFlag.MODERATE
    );
    const server = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '../../../../apps/social-service/src/associations/member-flag-ceiling.ts'
      ),
      'utf8'
    );
    const decl = server.slice(server.indexOf('export const INSTITUTION_PLATFORM_ADMIN_FLAGS'));
    const names = [
      ...decl.slice(0, decl.indexOf(';')).matchAll(/AssociationPermissionFlag\.(\w+)/g),
    ]
      .map((m) => m[1])
      .sort();
    expect(names).toEqual(['MANAGE_ASSO', 'MODERATE', 'VALIDATE_EVENTS']);
  });

  it('mirrors the backend ALL_CORE_FLAGS value', () => {
    expect(ALL_CORE_FLAGS).toBe(7455);
    expect(ASSOCIATION_ADMIN_PRESET).toBe(7455 | MANAGE_PAYOUT_ACCOUNT);
  });

  it('lists exactly the three flags the server gates on a.isBDE', () => {
    expect([...BDE_ONLY_FLAGS].sort((a, b) => a - b)).toEqual([
      VALIDATE_EVENTS,
      MANAGE_ASSO,
      AssociationPermissionFlag.MODERATE,
    ]);
  });

  /**
   * Every core flag must be grantable from the members editor. `MANAGE_PARTNERSHIPS` was in the
   * preset and in `ALL_CORE_FLAGS` but absent from that editor's label list, so it could be handed
   * out on creation and never afterwards seen or revoked.
   */
  it('has the admin preset cover every non-BDE flag', () => {
    const nonBde = Object.values(AssociationPermissionFlag)
      .filter((v): v is AssociationPermissionFlag => typeof v === 'number')
      .filter((flag) => !BDE_ONLY_FLAGS.has(flag));
    for (const flag of nonBde) {
      expect(hasPermissionFlag(ASSOCIATION_ADMIN_PRESET, flag)).toBe(true);
    }
  });
});

describe('the role editor', () => {
  /**
   * The members editor is the ONLY screen that grants a flag, and its label list is a `$derived`
   * inside a component, out of a unit test's reach: read the source instead. Dropping a flag's row
   * (as `MANAGE_PARTNERSHIPS` once was) leaves a right that can be handed out and never taken back.
   */
  it('has a FLAG_LABELS row for every flag the enum defines', () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '../components/associations/AssociationMemberRow.svelte'
      ),
      'utf8'
    );
    const names = Object.keys(AssociationPermissionFlag).filter((k) => Number.isNaN(Number(k)));
    expect(names).toContain('EDIT_PROFILE');
    for (const name of names) {
      expect(source, `no FLAG_LABELS row for ${name}`).toMatch(
        new RegExp(String.raw`flag:\s*AssociationPermissionFlag\.${name}\b`)
      );
    }
  });

  it('offers only the rights of the entity kind, and toggles a bit without touching the others', () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '../components/associations/AssociationMemberRow.svelte'
      ),
      'utf8'
    );
    // The filter is the one derived from the section table, never a list written here.
    expect(source).toMatch(/kindOffersFlag\(kind, flag\)/);
    // A toggle edits ITS bit: a hidden bit already held survives a save.
    expect(source).toMatch(/permissions & ~flag : permissions \| flag/);
  });

  it('draws only the boxes the viewer may change, counts every held flag, and never toggles another', () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '../components/associations/AssociationMemberRow.svelte'
      ),
      'utf8'
    );
    // Drawn from the toggleable list only, never greyed; the summary still counts FLAG_LABELS.
    expect(source).toMatch(/each toggleableFlags as/);
    expect(source).not.toMatch(/disabled=\{!mayToggle\}/);
    expect(source).toMatch(/FLAG_LABELS\.reduce\(/);
    // No box to tick: no expand button either.
    expect(source).toMatch(
      /canOpenPanel = \$derived\(canEditPermissions && toggleableFlags\.length > 0\)/
    );
    expect(source).toMatch(/!hasPermissionFlag\(grantable, flag\)\) return;/);
  });
});

describe('mayRemoveMember - the remove button follows the removal ceiling', () => {
  it('offers removal only of a member whose every flag the viewer may change', () => {
    expect(mayRemoveMember(POST_AS_ASSO, POST_AS_ASSO | MANAGE_MEMBERS)).toBe(true);
    expect(mayRemoveMember(0, 0)).toBe(true);
    expect(mayRemoveMember(POST_AS_ASSO | MANAGE_PAYOUT_ACCOUNT, POST_AS_ASSO)).toBe(false);
    expect(mayRemoveMember(AssociationPermissionFlag.MODERATE, ALL_PERMISSION_FLAGS)).toBe(true);
  });

  it('is what the row asks before drawing its remove button', () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '../components/associations/AssociationMemberRow.svelte'
      ),
      'utf8'
    );
    expect(source).toMatch(/\{#if mayRemoveMember\(permissions \?\? 0, grantable\)\}/);
  });
});

describe('grantableFlags - the client mirror of the server grant ceiling', () => {
  const { MANAGE_FORMS } = AssociationPermissionFlag;

  it('gives the platform administrator every flag', () => {
    expect(grantableFlags({ isGlobalAdmin: true, isSuperAdmin: false })).toBe(ALL_PERMISSION_FLAGS);
  });

  it('caps an ordinary member at its own bitmask, and a stranger at nothing', () => {
    const own = MANAGE_MEMBERS | MANAGE_FORMS;
    expect(
      grantableFlags({ isGlobalAdmin: false, isSuperAdmin: false, memberPermissions: own })
    ).toBe(own);
    expect(grantableFlags({ isGlobalAdmin: false, isSuperAdmin: false })).toBe(0);
  });

  it('leaves the super-admin tier uncapped, the excluded flags included (owner, 2026-11-02)', () => {
    const tier = grantableFlags({ isGlobalAdmin: false, isSuperAdmin: true });
    expect(tier).toBe(ALL_PERMISSION_FLAGS);
    expect(tier & SUPER_ADMIN_EXCLUDED_FLAGS).toBe(SUPER_ADMIN_EXCLUDED_FLAGS);
    // ...while the tier still does not EXERCISE them: granting is not inheriting.
    expect(mayActOnAssociation(POST_AS_ASSO, { isGlobalAdmin: false, isSuperAdmin: true })).toBe(
      false
    );
  });

  it('names the same refusal codes and the same tier as the server', () => {
    const server = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '..',
        '..',
        '..',
        '..',
        'apps',
        'social-service',
        'src',
        'associations',
        'member-flag-ceiling.ts'
      ),
      'utf8'
    );
    expect(server).toContain(
      `export const MEMBER_FLAGS_BEYOND_GRANTER = '${MEMBER_FLAGS_BEYOND_GRANTER}'`
    );
    expect(server).toMatch(
      /if \(standing\.isGlobalAdmin \|\| standing\.isSuperAdminOf\) return ALL_PERMISSION_FLAGS;/
    );
  });
});
