import { ExecutionContext, ForbiddenException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AssociationsController } from './associations.controller';
import { AssociationsService } from './associations.service';
import { HOLDS_BDE_FLAG_OVER_SQL } from '../spaces/bde';
import { AssociationPermissionFlag as F } from './entities/association-member.entity';
import {
  GlobalAdminOrAssociationRoleGuard,
  MEMBERS_ONLY_KEY,
  PERM_FLAG_KEY,
  PLATFORM_ACT_KEY,
  PLATFORM_ACT_QUERY_KEY,
} from './guards/global-admin-or-association-role.guard';

/**
 * THE ELEVATION PRINCIPLE (owner, 2026-12-24, docs/wiki/decisions/2026-12-24/a-platform-admin-acts-in-an-association-only-once-seated.md):
 * a platform admin who is NOT a member of an association does not act inside it. To act they seat
 * themselves with the right flag. The few platform-level acts they keep (seating a member, deciding a
 * payment delegation as the receiver) are the routes marked `@PlatformAct()`; the entity's own
 * members' reads (the vault, the notes, cotisants and purchases and their exports) are the routes
 * marked `@MembersOnly()`, which the parent BDE's super-admin does not pass either.
 *
 * The REAL guard runs over the REAL `mayAct`, so what is asserted is the policy, not a mock of it.
 */
const ASSO = '11111111-1111-4111-8111-111111111111';

interface Row {
  userId: string;
  associationId: string;
  permissions: number;
  /** The associations this row's BDE governs (its `MANAGE_ASSO` reaches them). */
  governs?: string[];
}

function guardOver(rows: Row[], kind = 'association') {
  const memberRepo = {
    findOne: jest.fn(({ where }: { where: { associationId: string; userId: string } }) =>
      Promise.resolve(
        rows.find((r) => r.userId === where.userId && r.associationId === where.associationId) ??
          null
      )
    ),
    query: jest.fn((sql: string, params: unknown[]) => {
      if (sql !== HOLDS_BDE_FLAG_OVER_SQL) return Promise.reject(new Error('unexpected query'));
      const [userId, associationId, flag] = params as [string, string, number];
      return Promise.resolve([
        {
          holds: rows.some(
            (r) =>
              r.userId === userId &&
              (r.governs ?? []).includes(associationId) &&
              (r.permissions & flag) !== 0
          ),
        },
      ]);
    }),
  };
  const assoRepo = {
    findOne: jest.fn(({ where: { id } }: { where: { id: string } }) =>
      Promise.resolve({ id, type: kind })
    ),
  };
  const service = new AssociationsService(
    assoRepo as never,
    memberRepo as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    { enabled: () => false, tell: async () => 0 } as never
  );
  const guard = new GlobalAdminOrAssociationRoleGuard(new Reflector(), service);
  const proto = AssociationsController.prototype as unknown as Record<string, () => unknown>;
  const run = (
    handler: string,
    userId: string,
    admin: boolean,
    query: Record<string, string> = {}
  ) =>
    guard.canActivate({
      getHandler: () => proto[handler],
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { 'x-user-id': userId, 'x-global-admin': admin ? 'true' : 'false' },
          params: { id: ASSO },
          query,
        }),
      }),
    } as unknown as ExecutionContext);
  return { run };
}

const codeOf = async (p: Promise<unknown>): Promise<unknown> => {
  try {
    await p;
    return 'allowed';
  } catch (e) {
    return e instanceof ForbiddenException
      ? (e.getResponse() as { code?: string }).code
      : String(e);
  }
};

beforeAll(() => {
  for (const level of ['log', 'warn', 'debug'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterAll(() => jest.restoreAllMocks());

/** The handlers of `AssociationsController` that carry `key` metadata, sorted. */
function marked(key: string): string[] {
  const proto = AssociationsController.prototype as unknown as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto)
    .filter((n) => typeof proto[n] === 'function' && Reflect.getMetadata(key, proto[n] as object))
    .sort();
}

describe('the platform admin and an association they are no member of (2026-12-24)', () => {
  // One representative route per removed bypass: the flag each one asks, from the real metadata.
  it.each([
    ['listAssociationProductsForManage', F.MANAGE_PRODUCTS],
    ['createProduct', F.MANAGE_PRODUCTS],
    ['listPartnershipClaims', F.MANAGE_PARTNERSHIPS],
    ['listAssociationForms', F.MANAGE_FORMS],
    ['createCalendarEvent', F.PROPOSE_EVENT],
    ['removeMember', F.MANAGE_MEMBERS],
    ['grantCotisant', F.MANAGE_MEMBERS],
    ['uploadLogo', F.EDIT_PROFILE],
  ])(
    '%s: refused to an unseated admin (typed), allowed once seated with its flag',
    async (route, flag) => {
      expect(
        Reflect.getMetadata(PERM_FLAG_KEY, AssociationsController.prototype[route as never])
      ).toBe(flag);
      const unseated = guardOver([]);
      expect(await codeOf(unseated.run(route, 'admin', true))).toBe(
        'PLATFORM_ADMIN_ELEVATION_REQUIRED'
      );
      const seated = guardOver([{ userId: 'admin', associationId: ASSO, permissions: flag }]);
      expect(await codeOf(seated.run(route, 'admin', true))).toBe('allowed');
      const wrongFlag = guardOver([
        {
          userId: 'admin',
          associationId: ASSO,
          permissions: F.EDIT_PROFILE === flag ? F.MANAGE_FORMS : F.EDIT_PROFILE,
        },
      ]);
      expect(await codeOf(wrongFlag.run(route, 'admin', true))).toBe(
        'PLATFORM_ADMIN_ELEVATION_REQUIRED'
      );
    }
  );

  it('a flag the entity KIND excludes answers its own typed code, never "elevate yourself"', async () => {
    // An institution sells nothing: no seat can carry MANAGE_PRODUCTS there.
    const { run } = guardOver([], 'institution');
    expect(await codeOf(run('createProduct', 'admin', true))).toBe(
      'PLATFORM_ADMIN_FLAG_NOT_APPLICABLE'
    );
    // The same route on a kind that holds the flag still asks the admin to seat themselves.
    expect(await codeOf(guardOver([]).run('createProduct', 'admin', true))).toBe(
      'PLATFORM_ADMIN_ELEVATION_REQUIRED'
    );
  });

  it.each(['addMember', 'updateMemberRole', 'approvePaymentDelegation', 'rejectPaymentDelegation'])(
    'KEPT PLATFORM ACT %s: the admin passes without any seat',
    async (route) => {
      expect(
        Reflect.getMetadata(PLATFORM_ACT_KEY, AssociationsController.prototype[route as never])
      ).toBe(true);
      expect(await codeOf(guardOver([]).run(route, 'admin', true))).toBe('allowed');
      // ... and a non-admin stranger is still refused: the allowance is the admin's alone.
      expect(await codeOf(guardOver([]).run(route, 'stranger', false))).toBe(
        'NOT_AN_ASSOCIATION_MEMBER'
      );
    }
  );

  it('names exactly the platform-act routes, so a new one is a decision, not a drift', () => {
    expect(marked(PLATFORM_ACT_KEY)).toEqual(
      [
        'addMember',
        'approvePaymentDelegation',
        'rejectPaymentDelegation',
        'updateMemberRole',
        // The rescues of money the platform owns the recourse of (owner, 2026-12-24, with Lydia).
        'closePaidNotGranted',
        'deleteWebhookDelivery',
        'listParkedDeliveries',
        'listWebhookFailures',
        'retryWebhookDelivery',
      ].sort()
    );
  });

  it.each([
    'closePaidNotGranted',
    'listWebhookFailures',
    'listParkedDeliveries',
    'retryWebhookDelivery',
    'deleteWebhookDelivery',
  ])('RESCUE %s: the admin passes without a seat, a stranger does not', async (route) => {
    expect(await codeOf(guardOver([]).run(route, 'admin', true))).toBe('allowed');
    expect(await codeOf(guardOver([]).run(route, 'stranger', false))).toBe(
      'NOT_AN_ASSOCIATION_MEMBER'
    );
  });

  it('removing the Lydia Responsable is a rescue ONLY with the typed confirmation in the query', async () => {
    expect(
      Reflect.getMetadata(
        PLATFORM_ACT_QUERY_KEY,
        AssociationsController.prototype['removeMember' as never]
      )
    ).toBe('lydiaResponsableAcknowledged');
    const unconfirmed = guardOver([]);
    expect(await codeOf(unconfirmed.run('removeMember', 'admin', true))).toBe(
      'PLATFORM_ADMIN_ELEVATION_REQUIRED'
    );
    const confirmed = guardOver([]);
    expect(
      await codeOf(
        confirmed.run('removeMember', 'admin', true, { lydiaResponsableAcknowledged: 'true' })
      )
    ).toBe('allowed');
    // A non-admin cannot use the flag to open the door.
    expect(
      await codeOf(
        guardOver([]).run('removeMember', 'stranger', false, {
          lydiaResponsableAcknowledged: 'true',
        })
      )
    ).toBe('NOT_AN_ASSOCIATION_MEMBER');
  });
});

describe('the entity own members only (vault, notes, cotisants, purchases and their exports)', () => {
  const ROUTES: [string, number][] = [
    ['getVaultKey', F.MANAGE_DOCUMENTS],
    ['listDocuments', F.MANAGE_DOCUMENTS],
    ['getNotes', F.MANAGE_DOCUMENTS],
    ['setNotes', F.MANAGE_DOCUMENTS],
    ['listCotisants', F.MANAGE_MEMBERS],
    ['listTags', F.MANAGE_MEMBERS],
    ['exportCotisants', F.MANAGE_MEMBERS],
    ['listAssociationPurchases', F.MANAGE_PRODUCTS],
    ['exportAssociationPurchases', F.MANAGE_PRODUCTS],
    ['exportChildPurchases', F.MANAGE_PRODUCTS],
    ['listPartnershipClaims', F.MANAGE_PARTNERSHIPS],
  ];

  it.each(ROUTES)(
    '%s: neither the admin nor the BDE super-admin passes; the seated member does',
    async (route, flag) => {
      expect(
        Reflect.getMetadata(MEMBERS_ONLY_KEY, AssociationsController.prototype[route as never])
      ).toBe(true);
      const rows: Row[] = [
        { userId: 'bde', associationId: 'bde-asso', permissions: F.MANAGE_ASSO, governs: [ASSO] },
        { userId: 'member', associationId: ASSO, permissions: flag },
      ];
      const { run } = guardOver(rows);
      // The platform admin, unseated: the elevation message.
      expect(await codeOf(run(route, 'admin', true))).toBe('PLATFORM_ADMIN_ELEVATION_REQUIRED');
      // The BDE super-admin governs the association but is no member: refused.
      expect(await codeOf(run(route, 'bde', false))).toBe('NOT_AN_ASSOCIATION_MEMBER');
      // The own member passes.
      expect(await codeOf(run(route, 'member', false))).toBe('allowed');
      // The admin seated with the flag passes too (elevation).
      const seated = guardOver([{ userId: 'admin', associationId: ASSO, permissions: flag }]);
      expect(await codeOf(seated.run(route, 'admin', true))).toBe('allowed');
    }
  );

  it('keeps the BDE super-admin on what it still MANAGES: members and products of its children', async () => {
    const rows: Row[] = [
      { userId: 'bde', associationId: 'bde-asso', permissions: F.MANAGE_ASSO, governs: [ASSO] },
    ];
    const { run } = guardOver(rows);
    expect(await codeOf(run('removeMember', 'bde', false))).toBe('allowed');
    expect(await codeOf(run('createProduct', 'bde', false))).toBe('allowed');
    expect(await codeOf(run('listAssociationProductsForManage', 'bde', false))).toBe('allowed');
  });

  it('names exactly the vault, the notes, the cotisants and purchase reads and exports', () => {
    expect(marked(MEMBERS_ONLY_KEY)).toEqual(
      [
        'createDocument',
        'deleteDocument',
        'exportAssociationPurchases',
        'exportChildPurchases',
        'exportCotisants',
        'getDocumentDetail',
        'getNotes',
        'getVaultKey',
        'listChildPurchases',
        'listAssociationPurchases',
        'listCotisants',
        'listDocuments',
        'listProductPurchases',
        'listPartnershipClaims',
        'listTags',
        'setNotes',
        'updateDocument',
      ].sort()
    );
  });
});

describe('every roster, answer or export READ is members-only, so a new open one fails (2026-12-24)', () => {
  /**
   * The GET routes of the controller gated on a flag whose data is a roster, a purchase list, a
   * document or an export. Each must be `@MembersOnly()` unless named below with the reason it holds
   * no roster. A NEW read behind one of these flags fails here until it is decided.
   */
  const ROSTER_FLAGS = [
    F.MANAGE_MEMBERS,
    F.MANAGE_PRODUCTS,
    F.MANAGE_DOCUMENTS,
    F.MANAGE_PARTNERSHIPS,
  ];
  const NOT_A_ROSTER: Record<string, string> = {
    listCotisationTiers: 'the tier definitions (price, duration), no person',
    listAssociationPartnershipsForManage: 'the cards and their code counts, no claimant',
    listAssociationProductsForManage: 'the catalogue, no buyer; the BDE manages it',
    quoteCashSale: 'a price quote for one cash sale',
    listWebhookFailures: 'platform rescue, the screen of the retry and delete rescues',
    listParkedDeliveries: 'platform rescue, the parked half of the Cercle screen',
    getPaymentDelegation: 'the delegation settings, no person',
    listDelegatedChildren: 'the children names of a delegation, no person',
  };

  function getRoutes(): string[] {
    const proto = AssociationsController.prototype as unknown as Record<string, unknown>;
    return Object.getOwnPropertyNames(proto).filter((n) => {
      const fn = proto[n];
      // RequestMethod.GET is 0, stored under the `method` metadata key of a route handler.
      return typeof fn === 'function' && Reflect.getMetadata('method', fn as object) === 0;
    });
  }

  it('finds the GET routes it polices', () => {
    expect(getRoutes()).toEqual(expect.arrayContaining(['listCotisants', 'listTags']));
  });

  it('every GET behind a roster flag is MembersOnly or a named non-roster read', () => {
    const proto = AssociationsController.prototype as unknown as Record<string, object>;
    const open = getRoutes().filter((n) => {
      const flag = Reflect.getMetadata(PERM_FLAG_KEY, proto[n]) as number | undefined;
      if (!flag || !ROSTER_FLAGS.includes(flag)) return false;
      if (Reflect.getMetadata(MEMBERS_ONLY_KEY, proto[n]) === true) return false;
      return !(n in NOT_A_ROSTER);
    });
    expect(open).toEqual([]);
  });
});
