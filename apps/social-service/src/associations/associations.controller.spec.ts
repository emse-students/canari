import { BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { routeParamKindsOf } from '../common/route-params';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { GlobalAdminOrBdeSuperAdminGuard } from './guards/global-admin-or-bde-super-admin.guard';
import { AssociationsController, INSTITUTION_DELETE_ADMIN_ONLY } from './associations.controller';
import { AssociationsService, type AgendaSubscriptionRow } from './associations.service';
import { ProductsService } from './products.service';
import { PartnershipsService } from './partnerships.service';
import { FollowsService } from '../follows/follows.service';
import { UserTagService } from '../users/user-tag.service';
import { UserProfileService } from './user-profile.service';
import {
  agendaSubscriptionToken,
  DailySightings,
  signAgendaSelection,
  signEventIcs,
  withEventIcsSig,
} from './agenda-signature';
import { AGENDA_TOKEN_NOT_ALONE } from './directory-query';
import { AssociationPermissionFlag } from './entities/association-member.entity';
import { assertReviewerReachesAssociation } from './review-cohort-reach';
import type { SpaceCampus, SpaceFormation } from '../spaces/space.entity';
import { testGridService } from '../grid/grid.fixture';

describe('AssociationsController cotisation config gating (D5)', () => {
  function makeController() {
    const service = {
      withPaymentsReady: jest.fn((rows: unknown[]) => Promise.resolve(rows)),
      // The controller asks ONE predicate now; the three tiers it folds in are tested against the
      // real implementation in associations.service.may-act.spec.ts.
      mayAct: jest.fn(() => Promise.resolve(false)),
      // Read only when the body carries a field an institution reserves (`archived`).
      kindOf: jest.fn(() => Promise.resolve('association')),
      update: jest.fn((_id: string, patch: unknown) =>
        Promise.resolve({
          id: 'asso1',
          type: 'association',
          cotisationEnabled: false,
          ...(patch as object),
        })
      ),
    };
    const productsService = {
      provisionCotisationProduct: jest.fn(() => Promise.resolve({ id: 'prod1' })),
    };
    const partnershipsService = {};
    const followsService = {};
    const userTagService = {};
    const userProfileService = {};

    const controller = new AssociationsController(
      service as unknown as AssociationsService,
      productsService as unknown as ProductsService,
      partnershipsService as PartnershipsService,
      followsService as FollowsService,
      userTagService as UserTagService,
      userProfileService as UserProfileService,
      {} as never,
      testGridService()
    );

    return { controller, service, productsService };
  }

  it('rejects a cotisation config change from a member without MANAGE_PRODUCTS', async () => {
    const { controller, service } = makeController();

    await expect(
      controller.update('asso1', 'user1', undefined, {
        cotisationEnabled: true,
        cotisationMode: 'lifetime',
      })
    ).rejects.toThrow(ForbiddenException);
    expect(service.update).not.toHaveBeenCalled();
  });

  it('allows a cotisation config change from a member holding MANAGE_PRODUCTS and provisions the product', async () => {
    const { controller, service, productsService } = makeController();
    service.mayAct.mockResolvedValue(true);

    const result = await controller.update('asso1', 'user1', undefined, {
      cotisationEnabled: true,
      cotisationMode: 'lifetime',
    });

    expect(service.update).toHaveBeenCalled();
    expect(productsService.provisionCotisationProduct).toHaveBeenCalled();
    expect(result.cotisationEnabled).toBe(true);
  });

  it('hands a global admin to the predicate for cotisation config - a member answer, no platform act (2026-12-24)', async () => {
    const { controller, service, productsService } = makeController();

    service.mayAct.mockResolvedValue(true);

    await controller.update('asso1', 'user1', 'true', {
      cotisationEnabled: true,
      cotisationMode: 'dated',
    });

    // The controller hands the header to the predicate instead of branching on it first, and names
    // no platform act: the admin edits a shop's settings as a member, or is refused.
    expect(service.mayAct).toHaveBeenCalledWith('user1', 'asso1', expect.any(Number), {
      isGlobalAdmin: true,
      platformAct: false,
    });
    expect(service.update).toHaveBeenCalled();
    expect(productsService.provisionCotisationProduct).toHaveBeenCalled();
  });

  it('names archiving, and only archiving, a platform act (owner, 2026-12-24)', async () => {
    const { controller, service } = makeController();
    service.mayAct.mockResolvedValue(true);

    await controller.update('asso1', 'user1', 'true', { archived: true });

    expect(service.mayAct).toHaveBeenCalledWith('user1', 'asso1', expect.any(Number), {
      isGlobalAdmin: true,
      platformAct: true,
    });
  });

  it('refuses an admin who is no member a cotisation setting, with the mayAct answer', async () => {
    const { controller, service } = makeController();
    service.mayAct.mockResolvedValue(false);

    await expect(
      controller.update('asso1', 'user1', 'true', { cotisationEnabled: true })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.update).not.toHaveBeenCalled();
  });

  it('saves a list whose cotisation was stored enabled without provisioning a product, so no 403 follows the write', async () => {
    const { controller, service, productsService } = makeController();
    service.mayAct.mockResolvedValue(true);
    service.update.mockImplementation((_id: string, patch: unknown) =>
      Promise.resolve({ id: 'asso1', type: 'list', cotisationEnabled: true, ...(patch as object) })
    );

    await controller.update('asso1', 'user1', undefined, { cotisationMode: 'dated' });

    expect(service.update).toHaveBeenCalled();
    expect(productsService.provisionCotisationProduct).not.toHaveBeenCalled();
  });

  it('does not check MANAGE_PRODUCTS for updates that do not touch cotisation fields', async () => {
    const { controller, service, productsService } = makeController();
    service.mayAct.mockResolvedValue(true);

    await controller.update('asso1', 'user1', undefined, { name: 'New name' });

    expect(service.mayAct).toHaveBeenCalledTimes(1);
    expect(service.mayAct).not.toHaveBeenCalledWith(
      'user1',
      'asso1',
      AssociationPermissionFlag.MANAGE_PRODUCTS,
      expect.anything()
    );
    expect(service.update).toHaveBeenCalled();
    expect(productsService.provisionCotisationProduct).not.toHaveBeenCalled();
  });
});

/**
 * WHAT A MEMBER READS OF AN ASSOCIATION IS AN ALLOWLIST (2026-10-15).
 *
 * The reads spread the entity through a denylist that nulled the vault key and the notes, and so
 * answered `lydiaAccountId` - the Lydia `vendor_token`, all `request/cancel` needs besides a
 * sequential request id - to every signed-in member; `me/list` skipped even the denylist. Every
 * private column here carries a recognisable value, and each route that answers a row must carry
 * none of them, by value or by key name.
 */
describe('AssociationsController cotisation options capability', () => {
  it('says it derives a new tier key from its label, so a client may offer tier creation', async () => {
    const service = { mayAct: jest.fn(() => Promise.resolve(false)) };
    const userTagService = {
      listCotisationTiers: jest.fn(() =>
        Promise.resolve([{ variantKey: null, name: 'Cotisation', tagName: 'cotisant:bde' }])
      ),
    };
    const controller = new AssociationsController(
      service as unknown as AssociationsService,
      {} as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      userTagService as unknown as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );

    const out = await controller.cotisationOptions('asso1', 'user1', undefined);

    expect(out).toEqual({
      tiers: [{ variantKey: null, name: 'Cotisation' }],
      mayGrant: false,
      tierKeyFromLabel: true,
    });
  });
});

describe('AssociationsController response shape', () => {
  const VENDOR_TOKEN = 'vendor_tok_LEAK_9f8e7d';
  const DASHBOARD_URL = 'https://lydia.example/dashboard/LEAK';
  const VAULT_KEY = 'b'.repeat(64);
  const NOTES = 'notes-ciphertext-LEAK';
  const row = {
    id: 'asso1',
    slug: 'bde',
    name: 'BDE',
    type: 'association' as const,
    memberCount: 3,
    parentName: null,
    lydiaOnboardingComplete: true,
    cotisationEnabled: false,
    lydiaAccountId: VENDOR_TOKEN,
    lydiaDashboardUrl: DASHBOARD_URL,
    documentVaultKey: VAULT_KEY,
    notesCiphertext: NOTES,
  };
  const membership = { ...row, role: 'Treasurer', permissions: 512, isAdmin: true };

  function makeController() {
    const service = {
      withPaymentsReady: jest.fn((rows: unknown[]) => Promise.resolve(rows)),
      list: jest.fn(() => Promise.resolve([row])),
      findBySlug: jest.fn(() => Promise.resolve(row)),
      findById: jest.fn(() => Promise.resolve(row)),
      listByUser: jest.fn(() => Promise.resolve([membership])),
      create: jest.fn(() => Promise.resolve(row)),
      update: jest.fn(() => Promise.resolve(row)),
      setLogoFromUpload: jest.fn(() => Promise.resolve(row)),
      clearStoredLogo: jest.fn(() => Promise.resolve(row)),
      mayAct: jest.fn(() => Promise.resolve(true)),
      callerHasAnyBdeFlag: jest.fn(() => Promise.resolve(true)),
    };
    return new AssociationsController(
      service as unknown as AssociationsService,
      {} as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );
  }

  const file = { buffer: Buffer.from('x'), mimetype: 'image/png', size: 1 };

  it.each([
    ['GET /', async (c: AssociationsController) => (await c.list('u1'))[0]],
    ['GET slug/:slug', (c: AssociationsController) => c.findBySlug('bde')],
    ['GET :id', (c: AssociationsController) => c.findOne('asso1')],
    ['GET me/list', async (c: AssociationsController) => (await c.myAssociations('u1'))[0]],
    [
      'POST /',
      (c: AssociationsController) => c.create('u1', 'true', { name: 'BDE', slug: 'bde' } as never),
    ],
    ['PATCH :id', (c: AssociationsController) => c.update('asso1', 'u1', 'true', { name: 'BDE' })],
    ['POST :id/logo', (c: AssociationsController) => c.uploadLogo('asso1', 'Bearer t', file)],
    ['DELETE :id/logo', (c: AssociationsController) => c.deleteLogo('asso1', 'Bearer t')],
  ])('%s answers no payout account, vault key or notes', async (_route, read) => {
    const result = (await read(makeController())) as Record<string, unknown>;
    const body = JSON.stringify(result);

    for (const secret of [VENDOR_TOKEN, DASHBOARD_URL, VAULT_KEY, NOTES]) {
      expect(body).not.toContain(secret);
    }
    expect(
      Object.keys(result).filter((k) => /account|vendor|token|dashboard|vault|notes/i.test(k))
    ).toEqual([]);
    // What the app reads still reaches it.
    expect(result).toMatchObject({ id: 'asso1', name: 'BDE', lydiaOnboardingComplete: true });
  });

  it('keeps the caller own membership on me/list', async () => {
    const [mine] = await makeController().myAssociations('u1');
    expect(mine).toMatchObject({ role: 'Treasurer', permissions: 512, isAdmin: true });
  });

  it('answers only { ok: true } to the internal POST :id/lydia-account, even if the service hands back the row', async () => {
    const previous = process.env.INTERNAL_SECRET;
    process.env.INTERNAL_SECRET = 'internal-secret-for-tests';
    try {
      const controller = makeController();
      const service = (controller as unknown as { service: Record<string, jest.Mock> }).service;
      // The service USED to return `{ ...asso, ...update }`; a row coming back must not get out.
      service.setLydiaAccountId = jest.fn(() => Promise.resolve(row));
      const result = await controller.setLydiaAccount(
        'asso1',
        {
          lydiaAccountId: VENDOR_TOKEN,
          lydiaDashboardUrl: DASHBOARD_URL,
          businessPrivateToken: 'throwaway-business-key',
        },
        'internal-secret-for-tests'
      );
      expect(result).toEqual({ ok: true });
      const body = JSON.stringify(result);
      for (const secret of [
        VENDOR_TOKEN,
        DASHBOARD_URL,
        VAULT_KEY,
        NOTES,
        'throwaway-business-key',
      ]) {
        expect(body).not.toContain(secret);
      }
    } finally {
      if (previous === undefined) delete process.env.INTERNAL_SECRET;
      else process.env.INTERNAL_SECRET = previous;
    }
  });
});

/**
 * A MALFORMED ID IS A 400, NEVER A 500. The two payout-account routes hand `:id` to `mayAct`, whose
 * SQL compares it with a `uuid` column, so a non-UUID reached Postgres as a syntax error. The id is
 * declared a uuid, which is what the global guard reads (its refusal is `route-params.spec.ts`'s).
 */
describe('AssociationsController payout routes validate the id', () => {
  it.each(['payoutAccount', 'managePermission'] as const)(
    '%s declares :id as a uuid',
    (handler) => {
      const fn = Reflect.get(AssociationsController.prototype, handler) as object;
      expect(routeParamKindsOf(new Reflector(), AssociationsController, fn).id).toBe('uuid');
    }
  );
});

/**
 * THE PAYOUT ACCOUNT HAS ITS OWN READ, AT THE PERMISSION THE LYDIA PANEL ALREADY NEEDS.
 *
 * `canManagePayoutAccount` is what core-service asks before an onboarding or a disconnect, and it
 * withholds MANAGE_PAYOUT_ACCOUNT from a BDE super-admin. A member without it gets a 403 and the
 * service is never asked for the columns.
 */
describe('AssociationsController payout account read', () => {
  const account = {
    lydiaAccountId: 'vendor_tok_x',
    lydiaDashboardUrl: 'https://lydia.example/d',
    lydiaOnboardingComplete: false,
  };

  function makeController(allowed: boolean) {
    const service = {
      withPaymentsReady: jest.fn((rows: unknown[]) => Promise.resolve(rows)),
      canManagePayoutAccount: jest.fn(() => Promise.resolve(allowed)),
      getPayoutAccount: jest.fn(() => Promise.resolve(account)),
    };
    const controller = new AssociationsController(
      service as unknown as AssociationsService,
      {} as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );
    return { controller, service };
  }

  it('is behind the sign-in guard', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      AssociationsController.prototype['payoutAccount']
    ) as unknown[] | undefined;
    expect(guards).toContain(NginxAuthGuard);
  });

  it('refuses a member without MANAGE_PAYOUT_ACCOUNT with a 403', async () => {
    const { controller, service } = makeController(false);
    await expect(controller.payoutAccount('member', undefined, 'asso1')).rejects.toMatchObject({
      status: 403,
    });
    expect(service.canManagePayoutAccount).toHaveBeenCalledWith('member', 'asso1', {
      isGlobalAdmin: false,
    });
    expect(service.getPayoutAccount).not.toHaveBeenCalled();
  });

  it('answers the account to a holder, and hands the admin header to the same predicate', async () => {
    const { controller, service } = makeController(true);
    await expect(controller.payoutAccount('admin', 'true', 'asso1')).resolves.toEqual(account);
    expect(service.canManagePayoutAccount).toHaveBeenCalledWith('admin', 'asso1', {
      isGlobalAdmin: true,
    });
  });
});

/**
 * THE DIRECTORY (D37) IS THE DEFAULT, THE CATALOGUE IS ASKED FOR BY NAME. The listing hands the
 * service a viewer only in the directory scope - that viewer is what narrows the SQL - and passes
 * the map filters through in either scope. A typo in a new parameter is a 400, never a silent
 * widening.
 */
describe('AssociationsController directory scope (D37)', () => {
  function makeController() {
    const service = {
      list: jest.fn(() => Promise.resolve([])),
      withPaymentsReady: jest.fn((rows: unknown[]) => Promise.resolve(rows)),
    };
    const controller = new AssociationsController(
      service as unknown as AssociationsService,
      {} as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );
    return { controller, service };
  }

  it('lists the caller directory by default', async () => {
    const { controller, service } = makeController();
    await controller.list('u1', 'list');
    expect(service.list).toHaveBeenCalledWith('list', {
      viewerId: 'u1',
      campus: null,
      formation: null,
    });
  });

  it('lists the whole catalogue with scope=all, filters kept', async () => {
    const { controller, service } = makeController();
    await controller.list('u1', undefined, 'all', 'gardanne', 'ISMIN');
    expect(service.list).toHaveBeenCalledWith(undefined, {
      viewerId: undefined,
      campus: 'gardanne',
      formation: 'ISMIN',
    });
  });

  it.each([
    ['scope', ['u1', undefined, 'everything']],
    ['campus', ['u1', undefined, undefined, 'paris']],
    ['formation', ['u1', undefined, undefined, undefined, 'MBA']],
  ] as const)('refuses an unknown %s', async (_name, args) => {
    const { controller, service } = makeController();
    await expect(
      controller.list(...(args as unknown as Parameters<typeof controller.list>))
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(service.list).not.toHaveBeenCalled();
  });
});

/**
 * The allowlist is only half the fix. The three reads still answer what a member reads -
 * `createdBy`, the document quota, the cotisation configuration - and nginx
 * lets an anonymous request through `/api/associations` because `AuthController.check()` answers
 * 200 for anonymous. The guard is therefore load-bearing, and it is a decorator: nothing in the
 * type system notices when one goes missing, so the metadata Nest reads is what has to be asserted.
 */
describe('AssociationsController read guards', () => {
  it.each(['list', 'findBySlug', 'findOne'] as const)(
    '%s is behind NginxAuthGuard',
    (handlerName) => {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        AssociationsController.prototype[handlerName]
      ) as unknown[] | undefined;

      expect(guards).toContain(NginxAuthGuard);
    }
  );
});

/**
 * DELETING AN ASSOCIATION IS THE ONE CALL HERE THAT DOES NOT COME BACK, AND ITS TIER MOVED.
 *
 * It was `GlobalAdminGuard` - the platform administrator alone - and on 2026-09-10 the user widened
 * it to the same tier that already CREATES an association: a global admin, or a BDE member holding
 * `MANAGE_ASSO`. A guard is a decorator, so nothing in the type system notices one being swapped
 * back or dropped; the metadata Nest actually reads is the only thing that can be asserted.
 *
 * The pair below is the point. Asserting the new guard alone would still pass if someone ADDED
 * `GlobalAdminGuard` beside it, which would silently restore the old behaviour - two guards are an
 * AND.
 */
describe('AssociationsController delete tier', () => {
  function makeController(
    governs: boolean,
    type: 'association' | 'list' | 'institution' = 'association'
  ) {
    const service = {
      withPaymentsReady: jest.fn((rows: unknown[]) => Promise.resolve(rows)),
      remove: jest.fn(() => Promise.resolve({ ok: true })),
      isAssociationSuperAdminOf: jest.fn(() => Promise.resolve(governs)),
      findById: jest.fn(() => Promise.resolve({ id: 'asso1', type })),
    };
    const controller = new AssociationsController(
      service as unknown as AssociationsService,
      {} as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );
    return { controller, service };
  }

  it('is a signed-in route whose tier is checked in the handler, never a narrower guard', () => {
    // Indexed rather than dotted, like the read-guard block above: a bare `prototype.remove` is an
    // unbound method reference and the linter is right to say so, even though nothing calls it.
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      AssociationsController.prototype['remove']
    ) as unknown[] | undefined;

    expect(guards).toContain(NginxAuthGuard);
    // The unscoped guard would admit a BDE of ANOTHER space (WP6c step 2).
    expect(guards).not.toContain(GlobalAdminOrBdeSuperAdminGuard);
    expect(guards).not.toContain(GlobalAdminGuard);
  });

  it('hands the caller down, because the service line that records the deletion needs a name', async () => {
    const { controller, service } = makeController(true);

    await controller.remove('asso1', 'user-42', undefined);

    expect(service.isAssociationSuperAdminOf).toHaveBeenCalledWith('user-42', 'asso1');
    expect(service.remove).toHaveBeenCalledWith('asso1', 'user-42', false, false);
  });

  it('refuses MANAGE_ASSO in the BDE of a space the association does not reach', async () => {
    const { controller, service } = makeController(false);

    await expect(controller.remove('asso1', 'user-42', undefined)).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(service.remove).not.toHaveBeenCalled();
  });

  it('lets a global admin delete without consulting any BDE', async () => {
    const { controller, service } = makeController(false);

    await controller.remove('asso1', 'admin', 'true');

    expect(service.isAssociationSuperAdminOf).not.toHaveBeenCalled();
    expect(service.remove).toHaveBeenCalledWith('asso1', 'admin', true, false);
  });

  // Owner, 2026-11-02: an institution is the global admin's to delete, as it is theirs to create.
  it('refuses a BDE that governs an INSTITUTION, with a typed 403', async () => {
    const { controller, service } = makeController(true, 'institution');

    const refusal = await controller.remove('asso1', 'user-42', undefined).catch((e: unknown) => e);

    expect(refusal).toBeInstanceOf(ForbiddenException);
    expect((refusal as ForbiddenException).getResponse()).toMatchObject({
      code: INSTITUTION_DELETE_ADMIN_ONLY,
    });
    expect(service.remove).not.toHaveBeenCalled();
  });

  it('still lets that BDE delete a list it governs', async () => {
    const { controller, service } = makeController(true, 'list');

    await controller.remove('asso1', 'user-42', undefined);

    expect(service.remove).toHaveBeenCalledWith('asso1', 'user-42', false, false);
  });

  it('lets a global admin delete an institution', async () => {
    const { controller, service } = makeController(false, 'institution');

    await controller.remove('asso1', 'admin', 'true');

    expect(service.findById).not.toHaveBeenCalled();
    expect(service.remove).toHaveBeenCalledWith('asso1', 'admin', true, false);
  });
});

/**
 * THE TWO POSTER ROUTES ASKED NOBODY ANYTHING.
 *
 * `POST` and `DELETE :id/events/:eventId/image` carried `NginxAuthGuard` alone - proof that someone
 * is signed in, and nothing else - while their own doc comments claimed a permission was required
 * and the `PATCH` / `DELETE` beside them each spelled that check out by hand. So any account could
 * put a poster on any association's event, or wipe one. These pin the rule on all four, and that it
 * is ONE rule rather than four copies of it.
 */
describe('AssociationsController calendar event writes', () => {
  function makeController(mayAct: boolean, isBde = false) {
    // On the service's own prototype, so `assertMayRegulateEvent` is the REAL rule (it moved into the
    // service so the co-organiser route shares it), run over the two answers mocked below - these
    // cases still pin the rule, not a stub of it.
    const service = Object.assign(Object.create(AssociationsService.prototype) as object, {
      mayAct: jest.fn(() => Promise.resolve(mayAct)),
      mayValidateEvent: jest.fn(() => Promise.resolve(isBde)),
      updateCalendarEvent: jest.fn(() => Promise.resolve({ id: 'ev1' })),
      deleteCalendarEvent: jest.fn(() => Promise.resolve({ ok: true })),
      setEventImageFromUpload: jest.fn(() => Promise.resolve({ id: 'ev1' })),
      clearEventImage: jest.fn(() => Promise.resolve({ id: 'ev1' })),
      // The event's row, for the side (E2): its organiser is the association every case routes through.
      calendarRepo: {
        findOne: jest.fn(() => Promise.resolve({ id: 'ev1', associationId: 'asso1' })),
      },
      logger: { debug: jest.fn(), log: jest.fn() },
    });
    const controller = new AssociationsController(
      service as unknown as AssociationsService,
      {} as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );
    return { controller, service };
  }

  const file = { buffer: Buffer.from('x'), mimetype: 'image/png', size: 3 } as never;

  it('refuses a poster upload from a signed-in account with no right on the association', async () => {
    const { controller, service } = makeController(false);
    await expect(
      controller.uploadEventImage('user1', undefined, 'asso1', 'ev1', file, 'Bearer t')
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.setEventImageFromUpload).not.toHaveBeenCalled();
  });

  it('refuses a poster deletion from the same account', async () => {
    const { controller, service } = makeController(false);
    await expect(
      controller.deleteEventImage('user1', undefined, 'asso1', 'ev1')
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.clearEventImage).not.toHaveBeenCalled();
  });

  it('accepts a poster upload from a PROPOSE_EVENT holder, and says it may not cross associations', async () => {
    const { controller, service } = makeController(true);
    await controller.uploadEventImage('user1', undefined, 'asso1', 'ev1', file, 'Bearer t');
    expect(service.setEventImageFromUpload).toHaveBeenCalledWith('asso1', 'ev1', file, 'Bearer t', {
      isGlobalAdmin: false,
      isBde: false,
      side: 'organiser',
    });
  });

  it('refuses the platform admin a poster change: a rewrite is the organiser own, typed', async () => {
    const { controller, service } = makeController(false);
    await expect(
      controller.deleteEventImage('admin1', 'true', 'asso1', 'ev1')
    ).rejects.toMatchObject({ response: { code: 'CALENDAR_EVENT_REWRITE_ORGANISER_ONLY' } });
    expect(service.clearEventImage).not.toHaveBeenCalled();
    // Read through the member's own flags: neither the admin tier nor the governing BDE is offered.
    expect(service.mayAct).toHaveBeenCalledWith('admin1', 'asso1', expect.any(Number), {
      withoutGoverningBde: true,
    });
  });

  it('refuses a rewrite to a governing validator, a parent super-admin and the platform admin', async () => {
    // mayAct answers false to the member-only question a super-admin is asked, whatever else holds.
    const validator = makeController(false, true);
    await expect(
      validator.controller.updateCalendarEvent('bde1', undefined, 'other-asso', 'ev1', {
        title: 'Reworded',
      } as never)
    ).rejects.toMatchObject({ response: { code: 'CALENDAR_EVENT_REWRITE_ORGANISER_ONLY' } });
    const admin = makeController(false);
    await expect(
      admin.controller.updateCalendarEvent('admin1', 'true', 'asso1', 'ev1', {
        title: 'Reworded',
      } as never)
    ).rejects.toMatchObject({ response: { code: 'CALENDAR_EVENT_REWRITE_ORGANISER_ONLY' } });
    expect(validator.service.updateCalendarEvent).not.toHaveBeenCalled();
    expect(admin.service.updateCalendarEvent).not.toHaveBeenCalled();
  });

  it('lets the organiser own PROPOSE_EVENT member rewrite, from the organiser side', async () => {
    const { controller, service } = makeController(true);
    await controller.updateCalendarEvent('user1', undefined, 'asso1', 'ev1', {
      title: 'Reworded',
    } as never);
    expect(service.updateCalendarEvent).toHaveBeenCalledWith(
      'asso1',
      'ev1',
      { title: 'Reworded' },
      { isGlobalAdmin: false, isBde: false, callerUserId: 'user1' }
    );
  });

  it('holds the same rule on the update and delete routes beside them', async () => {
    const { controller, service } = makeController(false);
    await expect(
      controller.updateCalendarEvent('user1', undefined, 'asso1', 'ev1', {} as never)
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.deleteCalendarEvent('user1', undefined, 'asso1', 'ev1')
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.updateCalendarEvent).not.toHaveBeenCalled();
    expect(service.deleteCalendarEvent).not.toHaveBeenCalled();
  });

  it('still lets the platform admin and a governing BDE DELETE another body event (regulation)', async () => {
    const admin = makeController(false);
    await admin.controller.deleteCalendarEvent('admin1', 'true', 'asso1', 'ev1');
    expect(admin.service.deleteCalendarEvent).toHaveBeenCalledWith('asso1', 'ev1', {
      isGlobalAdmin: true,
      isBde: false,
      callerUserId: 'admin1',
    });
    const bde = makeController(false, true);
    await bde.controller.deleteCalendarEvent('user1', undefined, 'other-asso', 'ev1');
    expect(bde.service.mayValidateEvent).toHaveBeenCalledWith('user1', 'ev1');
    expect(bde.service.deleteCalendarEvent).toHaveBeenCalledWith('other-asso', 'ev1', {
      isGlobalAdmin: false,
      isBde: true,
      callerUserId: 'user1',
    });
  });

  it('refuses an EMPTY update, and one whose only key is undefined, to a validator and the platform admin', async () => {
    const validator = makeController(false, true);
    const admin = makeController(false);
    for (const dto of [{}, { kind: undefined }]) {
      await expect(
        validator.controller.updateCalendarEvent(
          'bde1',
          undefined,
          'other-asso',
          'ev1',
          dto as never
        )
      ).rejects.toMatchObject({ response: { code: 'CALENDAR_EVENT_REWRITE_ORGANISER_ONLY' } });
      await expect(
        admin.controller.updateCalendarEvent('admin1', 'true', 'asso1', 'ev1', dto as never)
      ).rejects.toMatchObject({ response: { code: 'CALENDAR_EVENT_REWRITE_ORGANISER_ONLY' } });
    }
    expect(validator.service.updateCalendarEvent).not.toHaveBeenCalled();
    expect(admin.service.updateCalendarEvent).not.toHaveBeenCalled();
  });

  it('leaves the validator its own decision: an update carrying only the kind', async () => {
    const { controller, service } = makeController(false, true);
    await controller.updateCalendarEvent('user1', undefined, 'other-asso', 'ev1', {
      kind: 'break',
    } as never);
    expect(service.updateCalendarEvent).toHaveBeenCalledWith(
      'other-asso',
      'ev1',
      { kind: 'break' },
      { isGlobalAdmin: false, isBde: true, callerUserId: 'user1' }
    );
    // ...and the moment another field rides along, it is a rewrite.
    await expect(
      controller.updateCalendarEvent('user1', undefined, 'other-asso', 'ev1', {
        kind: 'break',
        title: 'Reworded',
      } as never)
    ).rejects.toMatchObject({ response: { code: 'CALENDAR_EVENT_REWRITE_ORGANISER_ONLY' } });
  });
});

/**
 * WP6c STEP 2: A VERDICT ON AN EVENT BELONGS TO THE BDE OF THE EVENT ASSOCIATION'S SPACE.
 *
 * The controller asks `mayValidateEvent(user, eventId)` - the event's own association, never the
 * one in the URL - and the SQL behind it is proven against PostgreSQL in `bde.integration.spec.ts`.
 */
describe('AssociationsController event verdicts and deposits (WP6c step 2)', () => {
  function makeController(governsEvent: boolean, governsTarget = governsEvent) {
    const service = {
      withPaymentsReady: jest.fn((rows: unknown[]) => Promise.resolve(rows)),
      mayValidateEvent: jest.fn(() => Promise.resolve(governsEvent)),
      mayValidateEventsOf: jest.fn(() => Promise.resolve(governsTarget)),
      validateCalendarEvent: jest.fn(() => Promise.resolve({ id: 'ev1' })),
      rejectCalendarEvent: jest.fn(() => Promise.resolve({ id: 'ev1' })),
      createCalendarEvent: jest.fn(() => Promise.resolve({ id: 'ev2' })),
    };
    const controller = new AssociationsController(
      service as unknown as AssociationsService,
      {} as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );
    return { controller, service };
  }

  it('lets the BDE of the event association space validate and reject', async () => {
    const { controller, service } = makeController(true);
    await controller.validateCalendarEvent('bde1', undefined, 'asso1', 'ev1');
    await controller.rejectCalendarEvent('bde1', undefined, 'asso1', 'ev1', { reason: 'no' });
    expect(service.mayValidateEvent).toHaveBeenCalledWith('bde1', 'ev1');
    expect(service.validateCalendarEvent).toHaveBeenCalledWith('asso1', 'ev1', 'bde1', {
      isGlobalAdmin: false,
    });
    expect(service.rejectCalendarEvent).toHaveBeenCalledWith('asso1', 'ev1', 'bde1', 'no', {
      isGlobalAdmin: false,
    });
  });

  it('refuses the BDE of another space, on both verdicts', async () => {
    const { controller, service } = makeController(false);
    await expect(
      controller.validateCalendarEvent('bde2', undefined, 'asso1', 'ev1')
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.rejectCalendarEvent('bde2', undefined, 'asso1', 'ev1', {})
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.validateCalendarEvent).not.toHaveBeenCalled();
    expect(service.rejectCalendarEvent).not.toHaveBeenCalled();
  });

  it('lets a global admin decide without asking any BDE', async () => {
    const { controller, service } = makeController(false);
    await controller.validateCalendarEvent('admin', 'true', 'asso1', 'ev1');
    expect(service.mayValidateEvent).not.toHaveBeenCalled();
    expect(service.validateCalendarEvent).toHaveBeenCalled();
  });

  it('reads the deposit grant on the TARGET association, not the one routed through', async () => {
    const { controller, service } = makeController(false, true);
    await controller.createCalendarEvent('bde1', undefined, 'bde-asso', {
      targetAssocId: 'club',
    } as never);
    expect(service.mayValidateEventsOf).toHaveBeenCalledWith('bde1', 'club');
    expect(service.createCalendarEvent).toHaveBeenCalledWith(
      'bde-asso',
      { targetAssocId: 'club' },
      'bde1',
      { isGlobalAdmin: false, isBde: true }
    );
  });

  it('refuses a deposit on an association the caller BDE does not govern, instead of filing it on :id', async () => {
    const { controller, service } = makeController(false, false);
    await expect(
      controller.createCalendarEvent('bde2', undefined, 'bde-asso', {
        targetAssocId: 'club',
      } as never)
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.createCalendarEvent).not.toHaveBeenCalled();
  });

  it('an admin seated in A does NOT deposit on B: the platform admin tier is no deposit reach (2026-12-24)', async () => {
    const { controller, service } = makeController(false, false);
    await expect(
      controller.createCalendarEvent('admin', 'true', 'assoA', { targetAssocId: 'assoB' } as never)
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.mayValidateEventsOf).toHaveBeenCalledWith('admin', 'assoB');
    expect(service.createCalendarEvent).not.toHaveBeenCalled();
  });

  it('an admin who is ALSO the BDE governing B deposits on B through that tier', async () => {
    const { controller, service } = makeController(false, true);
    await controller.createCalendarEvent('admin', 'true', 'assoA', {
      targetAssocId: 'assoB',
    } as never);
    expect(service.createCalendarEvent).toHaveBeenCalledWith(
      'assoA',
      { targetAssocId: 'assoB' },
      'admin',
      { isGlobalAdmin: true, isBde: true }
    );
  });

  it('files a plain proposal on :id with the grant read on :id', async () => {
    const { controller, service } = makeController(false, false);
    await controller.createCalendarEvent('member', undefined, 'club', {} as never);
    expect(service.mayValidateEventsOf).toHaveBeenCalledWith('member', 'club');
    expect(service.createCalendarEvent).toHaveBeenCalledWith('club', {}, 'member', {
      isGlobalAdmin: false,
      isBde: false,
    });
  });
});

describe('AssociationsController feed.ics eventId and the signed selection', () => {
  const KEY = 'agenda-test-key-0123456789abcdef0123456789';
  const previousKey = process.env.AGENDA_SIGNING_KEY;
  const previousInternal = process.env.INTERNAL_SECRET;
  beforeAll(() => {
    process.env.AGENDA_SIGNING_KEY = KEY;
    process.env.INTERNAL_SECRET = 'internal-secret-for-tests';
  });
  afterAll(() => {
    if (previousKey === undefined) delete process.env.AGENDA_SIGNING_KEY;
    else process.env.AGENDA_SIGNING_KEY = previousKey;
    if (previousInternal === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = previousInternal;
  });

  const rows = [1, 2].map((n) => ({
    id: `ev${n}`,
    title: `Soiree ${n}`,
    description: null,
    startsAt: '2026-11-05T18:00:00.000Z',
    endsAt: null,
    associationName: 'BDE',
    associationSlug: 'bde',
    status: 'validated',
    createdBy: `proposer-${n}`,
    validatedBy: `validator-${n}`,
    rejectedBy: null,
  }));

  function makeController() {
    const service = { listAggregatedCalendarFeed: jest.fn(() => Promise.resolve(rows)) };
    return new AssociationsController(
      service as unknown as AssociationsService,
      {} as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );
  }
  const res = { setHeader: jest.fn() } as never;
  const sigOf = (campus: SpaceCampus | null, formation: SpaceFormation | null = null) =>
    signAgendaSelection({ campus, formation, associationId: null });
  const ics = (
    controller: AssociationsController,
    args: {
      campus?: string;
      formation?: string;
      associationId?: string;
      eventId?: string;
      sig?: string;
      token?: string;
    }
  ) =>
    controller.aggregatedCalendarFeedIcs(
      undefined,
      undefined,
      args.associationId,
      args.eventId,
      res,
      args.campus,
      args.formation,
      args.sig,
      args.token
    );
  const json = (args: { campus?: string; formation?: string; userId?: string; sig?: string }) =>
    makeController().aggregatedCalendarFeed(
      undefined,
      undefined,
      undefined,
      undefined,
      args.userId,
      undefined,
      args.campus,
      args.formation,
      args.sig
    );

  it('answers a read with NO holder the events and no account; a signed-in reader keeps them', async () => {
    const pair = { campus: 'gardanne', formation: 'ICM', sig: sigOf('gardanne', 'ICM') };
    const anonymous = (await json(pair)) as Record<string, unknown>[];
    expect(anonymous.map((e) => e.id)).toEqual(['ev1', 'ev2']);
    for (const event of anonymous) {
      expect(event).toMatchObject({ createdBy: null, validatedBy: null, rejectedBy: null });
      expect(event.title).toEqual(expect.any(String));
      expect(event.icsSig).toEqual(expect.any(String));
    }
    expect(JSON.stringify(anonymous)).not.toMatch(/proposer-|validator-/);

    const signedIn = (await json({ ...pair, userId: 'reader' })) as Record<string, unknown>[];
    expect(signedIn.map((e) => [e.createdBy, e.validatedBy])).toEqual([
      ['proposer-1', 'validator-1'],
      ['proposer-2', 'validator-2'],
    ]);
  });

  it('hands a SIGNED selection to the feed, and refuses an unknown campus with a 400 (D40)', async () => {
    const controller = makeController();
    await ics(controller, { campus: 'gardanne', formation: 'ICM', sig: sigOf('gardanne', 'ICM') });
    const service = (
      controller as unknown as { service: { listAggregatedCalendarFeed: jest.Mock } }
    ).service;
    expect(service.listAggregatedCalendarFeed).toHaveBeenCalledWith(
      undefined,
      undefined,
      undefined,
      {
        selection: { campus: 'gardanne', formation: 'ICM' },
        // Not a one-event link: an anonymous read withholds a public-only event (2026-11-13).
        signedEvent: false,
        // The calendar app expands a series itself, from its RRULE: the export reads it raw.
        occurrences: 'raw',
      }
    );
    await expect(ics(controller, { campus: 'paris' })).rejects.toThrow('Unknown campus: paris');
  });

  it('serves the whole window of a signed PAIR without an eventId', async () => {
    const body = await ics(makeController(), {
      campus: 'gardanne',
      formation: 'ICM',
      sig: sigOf('gardanne', 'ICM'),
    });
    expect(body).toContain('UID:ev1@canari');
    expect(body).toContain('UID:ev2@canari');
  });

  it('answers a legacy link that is not a pair with a valid EMPTY calendar, and reads no feed (2026-11-14)', async () => {
    for (const args of [
      { campus: 'gardanne', sig: sigOf('gardanne') },
      { formation: 'ICM', sig: sigOf(null, 'ICM') },
      {
        associationId: 'a1',
        sig: signAgendaSelection({ campus: null, formation: null, associationId: 'a1' }),
      },
    ]) {
      const controller = makeController();
      const body = await ics(controller, args);
      expect(body).toContain('BEGIN:VCALENDAR');
      expect(body).not.toContain('BEGIN:VEVENT');
      const service = (
        controller as unknown as { service: { listAggregatedCalendarFeed: jest.Mock } }
      ).service;
      expect(service.listAggregatedCalendarFeed).not.toHaveBeenCalled();
    }
    await expect(json({ campus: 'gardanne', sig: sigOf('gardanne') })).resolves.toEqual([]);
  });

  it('REFUSES the bare public feed with a typed 400 (D40)', async () => {
    await expect(ics(makeController(), {})).rejects.toMatchObject({
      response: { code: 'AGENDA_SELECTION_REQUIRED' },
    });
    await expect(json({})).rejects.toMatchObject({
      response: { code: 'AGENDA_SELECTION_REQUIRED' },
    });
    // A signed-in reader is narrowed to their own spaces, so the JSON feed answers them.
    await expect(json({ userId: 'u1' })).resolves.toBeDefined();
  });

  describe('the signature (2026-10-06)', () => {
    it('REFUSES an unsigned campus, formation or association with a typed 403', async () => {
      for (const args of [{ campus: 'gardanne' }, { formation: 'ICM' }, { associationId: 'a1' }]) {
        await expect(ics(makeController(), args)).rejects.toMatchObject({
          status: 403,
          response: { code: 'AGENDA_SIGNATURE_REQUIRED' },
        });
      }
      await expect(json({ campus: 'gardanne' })).rejects.toMatchObject({
        response: { code: 'AGENDA_SIGNATURE_REQUIRED' },
      });
    });

    it('REFUSES a tampered signature', async () => {
      const sig = sigOf('gardanne');
      const flipped = `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`;
      await expect(
        ics(makeController(), { campus: 'gardanne', sig: flipped })
      ).rejects.toMatchObject({ status: 403, response: { code: 'AGENDA_SIGNATURE_INVALID' } });
      await expect(
        ics(makeController(), { campus: 'gardanne', sig: 'short' })
      ).rejects.toMatchObject({ response: { code: 'AGENDA_SIGNATURE_INVALID' } });
    });

    it('REFUSES the signature of another selection: another campus, a widened or narrowed one', async () => {
      const invalid = { response: { code: 'AGENDA_SIGNATURE_INVALID' } };
      const c = makeController();
      await expect(
        ics(c, { campus: 'saint-etienne', sig: sigOf('gardanne') })
      ).rejects.toMatchObject(invalid);
      await expect(
        ics(c, { campus: 'gardanne', formation: 'ICM', sig: sigOf('gardanne') })
      ).rejects.toMatchObject(invalid);
      await expect(
        ics(c, { formation: 'ICM', sig: sigOf('gardanne', 'ICM') })
      ).rejects.toMatchObject(invalid);
      await expect(ics(c, { associationId: 'a1', sig: sigOf('gardanne') })).rejects.toMatchObject(
        invalid
      );
    });

    it('accepts an association signature for that association only', async () => {
      const sig = signAgendaSelection({ campus: null, formation: null, associationId: 'a1' });
      await expect(ics(makeController(), { associationId: 'a1', sig })).resolves.toContain(
        'BEGIN:VCALENDAR'
      );
      await expect(ics(makeController(), { associationId: 'a2', sig })).rejects.toMatchObject({
        response: { code: 'AGENDA_SIGNATURE_INVALID' },
      });
    });

    it('refuses a signature made under another key (rotation ends every saved URL)', async () => {
      const sig = sigOf('gardanne');
      process.env.AGENDA_SIGNING_KEY = `${KEY}-rotated`;
      try {
        await expect(ics(makeController(), { campus: 'gardanne', sig })).rejects.toMatchObject({
          response: { code: 'AGENDA_SIGNATURE_INVALID' },
        });
      } finally {
        process.env.AGENDA_SIGNING_KEY = KEY;
      }
    });

    it('fails CLOSED with a 503 when the key is unset', async () => {
      delete process.env.AGENDA_SIGNING_KEY;
      try {
        await expect(ics(makeController(), { campus: 'gardanne', sig: 'x' })).rejects.toMatchObject(
          { status: 503 }
        );
      } finally {
        process.env.AGENDA_SIGNING_KEY = KEY;
      }
    });

    it('grants the internal secret nothing: no anonymous read of the feed is unsigned (2026-11-02)', async () => {
      // `json` no longer takes the header: the route does not read it.
      await expect(json({ campus: 'gardanne' })).rejects.toMatchObject({
        response: { code: 'AGENDA_SIGNATURE_REQUIRED' },
      });
    });
  });

  describe("one event's signed .ics link (2026-11-02)", () => {
    it('serves the event to a link signed for THAT event', async () => {
      const body = await ics(makeController(), { eventId: 'ev2', sig: signEventIcs('ev2') });
      expect(body).toContain('UID:ev2@canari');
      expect(body).not.toContain('UID:ev1@canari');
    });

    it('reads the feed as a signed one-event link: no public is withheld from it (2026-11-13)', async () => {
      const controller = makeController();
      await ics(controller, { eventId: 'ev2', sig: signEventIcs('ev2') });
      const service = (
        controller as unknown as { service: { listAggregatedCalendarFeed: jest.Mock } }
      ).service;
      expect(service.listAggregatedCalendarFeed).toHaveBeenCalledWith(
        undefined,
        undefined,
        undefined,
        expect.objectContaining({ signedEvent: true })
      );
    });

    it('refuses an unsigned or wrongly signed link with a BODYLESS 403, and reads no feed', async () => {
      for (const sig of [undefined, signEventIcs('ev1'), sigOf('gardanne')]) {
        const controller = makeController();
        const status = jest.fn();
        const body = await controller.aggregatedCalendarFeedIcs(
          undefined,
          undefined,
          undefined,
          'ev2',
          { setHeader: jest.fn(), status } as never,
          undefined,
          undefined,
          sig,
          undefined
        );
        expect(status).toHaveBeenCalledWith(403);
        expect(body).toBe('');
        const service = (
          controller as unknown as { service: { listAggregatedCalendarFeed: jest.Mock } }
        ).service;
        expect(service.listAggregatedCalendarFeed).not.toHaveBeenCalled();
      }
    });

    it('serves the signature on each validated event, never on another', () => {
      const served = withEventIcsSig([
        { id: 'ev1', status: 'validated' },
        { id: 'ev2', status: 'pending' },
      ]);
      expect(served[0].icsSig).toBe(signEventIcs('ev1'));
      expect(served[1]).not.toHaveProperty('icsSig');
      // An event's signature opens that event only, and is no selection's signature.
      expect(signEventIcs('ev1')).not.toBe(signEventIcs('ev2'));
    });
  });
});

describe('AssociationsController POST calendar/feed-signature (2026-10-06)', () => {
  it('is behind the sign-in guard', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      AssociationsController.prototype['signCalendarFeedSelection']
    ) as unknown[] | undefined;
    expect(guards).toContain(NginxAuthGuard);
  });

  it('asks the service to sign the parsed selection, and refuses an empty one with a 400', async () => {
    const service = { signAgendaFeedSelection: jest.fn(() => Promise.resolve({ sig: 's' })) };
    const controller = new AssociationsController(
      service as unknown as AssociationsService,
      {} as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );
    await expect(
      controller.signCalendarFeedSelection('u1', { campus: 'gardanne', formation: 'ICM' })
    ).resolves.toEqual({ sig: 's' });
    expect(service.signAgendaFeedSelection).toHaveBeenCalledWith(
      'u1',
      { campus: 'gardanne', formation: 'ICM' },
      null
    );
    await expect(controller.signCalendarFeedSelection('u1', {})).rejects.toMatchObject({
      response: { code: 'AGENDA_SELECTION_REQUIRED' },
    });
    await expect(controller.signCalendarFeedSelection('u1', { campus: 'paris' })).rejects.toThrow(
      'Unknown campus: paris'
    );
  });
});

describe('AssociationsController - the subscription link is its holder (2026-11-14)', () => {
  const KEY = 'agenda-test-key-0123456789abcdef0123456789';
  const previousKey = process.env.AGENDA_SIGNING_KEY;
  beforeAll(() => {
    process.env.AGENDA_SIGNING_KEY = KEY;
  });
  afterAll(() => {
    if (previousKey === undefined) delete process.env.AGENDA_SIGNING_KEY;
    else process.env.AGENDA_SIGNING_KEY = previousKey;
  });

  const SUB = '00000000-0000-4000-8000-00000000a001';
  const ASSO = '00000000-0000-4000-8000-00000000b001';
  const rows = [
    {
      id: 'ev1',
      title: 'Gala',
      description: null,
      startsAt: '2026-11-05T18:00:00.000Z',
      endsAt: null,
      associationName: 'BDE',
      associationSlug: 'bde',
    },
  ];

  /** A service holding subscription rows in memory, the way the table does. */
  function makeController(initial: Record<string, AgendaSubscriptionRow> = {}) {
    const table = new Map(Object.entries(initial));
    const service = {
      listAggregatedCalendarFeed: jest.fn(() => Promise.resolve(rows)),
      findAgendaSubscription: jest.fn((id: string) => Promise.resolve(table.get(id) ?? null)),
      subscribeAgenda: jest.fn(() => Promise.resolve({ token: agendaSubscriptionToken(SUB) })),
      revokeAgendaSubscriptions: jest.fn((userId: string) => {
        let revoked = 0;
        for (const [id, row] of table) {
          if (row.userId === userId) {
            table.delete(id);
            revoked += 1;
          }
        }
        return Promise.resolve({ revoked });
      }),
    };
    const controller = new AssociationsController(
      service as unknown as AssociationsService,
      {} as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );
    return { controller, service };
  }
  const holder: AgendaSubscriptionRow = {
    userId: 'holder',
    campus: 'saint-etienne',
    formation: 'ICM',
    associationId: null,
  };
  const response = () => ({ setHeader: jest.fn(), status: jest.fn() });
  const ics = (
    controller: AssociationsController,
    res: ReturnType<typeof response>,
    args: {
      token?: string;
      sig?: string;
      campus?: string;
      associationId?: string;
      eventId?: string;
    }
  ) =>
    controller.aggregatedCalendarFeedIcs(
      undefined,
      undefined,
      args.associationId,
      args.eventId,
      res as never,
      args.campus,
      undefined,
      args.sig,
      args.token
    );

  it("serves EXACTLY the holder's signed-in agenda for the row's selection, privately cached", async () => {
    const { controller, service } = makeController({ [SUB]: holder });
    const res = response();
    const body = await ics(controller, res, { token: agendaSubscriptionToken(SUB) });
    expect(body).toContain('UID:ev1@canari');
    expect(service.listAggregatedCalendarFeed).toHaveBeenCalledWith(
      undefined,
      undefined,
      undefined,
      {
        occurrences: 'raw',
        viewer: { userId: 'holder' },
        selection: { campus: 'saint-etienne', formation: 'ICM' },
      }
    );
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, max-age=120');
    expect(res.setHeader).not.toHaveBeenCalledWith('Cache-Control', 'public, max-age=120');
    expect(res.status).not.toHaveBeenCalled();
  });

  it("an association row reads that association's agenda as its holder", async () => {
    const { controller, service } = makeController({
      [SUB]: { ...holder, campus: null, formation: null, associationId: ASSO },
    });
    await ics(controller, response(), { token: agendaSubscriptionToken(SUB) });
    expect(service.listAggregatedCalendarFeed).toHaveBeenCalledWith(undefined, undefined, ASSO, {
      viewer: { userId: 'holder' },
      selection: { campus: null, formation: null },
      occurrences: 'raw',
    });
  });

  it('refuses an unknown, a forged or a malformed token with a BODYLESS 403, logged, and reads no feed', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const token = agendaSubscriptionToken(SUB);
      const forged = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
      const other = agendaSubscriptionToken('00000000-0000-4000-8000-00000000a002');
      const selectionSig = signAgendaSelection({
        campus: 'gardanne',
        formation: null,
        associationId: null,
      });
      for (const [rowsHeld, candidate] of [
        [{}, token],
        [{ [SUB]: holder }, forged],
        [{ [SUB]: holder }, `${SUB}.${other.split('.')[1]}`],
        [{ [SUB]: holder }, `${SUB}.${selectionSig}`],
        [{ [SUB]: holder }, 'not-a-token'],
      ] as const) {
        const { controller, service } = makeController(rowsHeld);
        const res = response();
        expect(await ics(controller, res, { token: candidate })).toBe('');
        expect(res.status).toHaveBeenCalledWith(403);
        expect(service.listAggregatedCalendarFeed).not.toHaveBeenCalled();
      }
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines.filter((l) => l.startsWith('[AGENDA_SUBSCRIPTION_REFUSED]'))).toHaveLength(5);
      // A refused token is never logged whole.
      expect(lines.some((l) => l.includes(token))).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it('refuses a token with a sig, a selection or an event beside it: a 400, never one of them', async () => {
    const token = agendaSubscriptionToken(SUB);
    for (const extra of [
      { sig: 'x' },
      { campus: 'gardanne' },
      { associationId: ASSO },
      { eventId: 'ev1' },
    ]) {
      const { controller, service } = makeController({ [SUB]: holder });
      await expect(ics(controller, response(), { token, ...extra })).rejects.toMatchObject({
        status: 400,
        response: { code: AGENDA_TOKEN_NOT_ALONE },
      });
      expect(service.listAggregatedCalendarFeed).not.toHaveBeenCalled();
    }
  });

  it('the JSON feed reads NO token: a token there is a 400, and no feed is read', async () => {
    const { controller, service } = makeController({ [SUB]: holder });
    await expect(
      controller.aggregatedCalendarFeed(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        agendaSubscriptionToken(SUB)
      )
    ).rejects.toMatchObject({ status: 400, response: { code: AGENDA_TOKEN_NOT_ALONE } });
    expect(service.listAggregatedCalendarFeed).not.toHaveBeenCalled();
    expect(service.findAgendaSubscription).not.toHaveBeenCalled();
  });

  it('DELETE calendar/subscriptions revokes: the old token then answers 403', async () => {
    const { controller } = makeController({
      [SUB]: holder,
      '00000000-0000-4000-8000-00000000a003': { ...holder, userId: 'someone-else' },
    });
    const token = agendaSubscriptionToken(SUB);
    const before = response();
    await ics(controller, before, { token });
    expect(before.status).not.toHaveBeenCalled();
    await expect(controller.revokeCalendarSubscriptions('holder')).resolves.toEqual({ revoked: 1 });
    const after = response();
    expect(await ics(controller, after, { token })).toBe('');
    expect(after.status).toHaveBeenCalledWith(403);
    // Another holder's link is not theirs to revoke.
    const theirs = response();
    await ics(controller, theirs, {
      token: agendaSubscriptionToken('00000000-0000-4000-8000-00000000a003'),
    });
    expect(theirs.status).not.toHaveBeenCalled();
  });

  it('a revoked link polled three times logs ONE line; forged tokens, however many, ONE line too', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { controller } = makeController();
      const token = agendaSubscriptionToken(SUB);
      for (let poll = 0; poll < 3; poll += 1) {
        const res = response();
        expect(await ics(controller, res, { token })).toBe('');
        expect(res.status).toHaveBeenCalledWith(403);
      }
      for (let n = 0; n < 3; n += 1) {
        const forged = agendaSubscriptionToken(`00000000-0000-4000-8000-00000000c00${n}`);
        await ics(controller, response(), {
          token: `${forged.slice(0, -1)}${forged.endsWith('A') ? 'B' : 'A'}`,
        });
      }
      const refused = warn.mock.calls
        .map((c) => String(c[0]))
        .filter((l) => l.startsWith('[AGENDA_SUBSCRIPTION_REFUSED]'));
      expect(refused).toHaveLength(2);
      expect(refused[0]).toMatch(/^\[AGENDA_SUBSCRIPTION_REFUSED\] id=[0-9a-f]{8} reason=unknown$/);
      // The 8 hex are a digest: the row id itself is never written.
      expect(refused[0]).not.toContain(SUB.slice(0, 8));
      expect(refused[1]).toContain('reason=signature');
    } finally {
      warn.mockRestore();
    }
  });

  it('POST calendar/subscription and DELETE calendar/subscriptions are behind the sign-in guard', () => {
    for (const route of ['subscribeCalendarFeed', 'revokeCalendarSubscriptions'] as const) {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        AssociationsController.prototype[route]
      ) as unknown[] | undefined;
      expect(guards).toContain(NginxAuthGuard);
    }
  });

  it('POST calendar/subscription parses the selection and refuses an empty one with a 400', async () => {
    const { controller, service } = makeController();
    await expect(
      controller.subscribeCalendarFeed('u1', { campus: 'gardanne', formation: 'ICM' })
    ).resolves.toEqual({ token: agendaSubscriptionToken(SUB) });
    expect(service.subscribeAgenda).toHaveBeenCalledWith(
      'u1',
      { campus: 'gardanne', formation: 'ICM' },
      null
    );
    await controller.subscribeCalendarFeed('u1', { associationId: ` ${ASSO} ` });
    expect(service.subscribeAgenda).toHaveBeenLastCalledWith(
      'u1',
      { campus: null, formation: null },
      ASSO
    );
    await expect(controller.subscribeCalendarFeed('u1', {})).rejects.toMatchObject({
      response: { code: 'AGENDA_SELECTION_REQUIRED' },
    });
    await expect(controller.subscribeCalendarFeed('u1', { campus: 'paris' })).rejects.toThrow(
      'Unknown campus: paris'
    );
  });

  it('logs each legacy LINK once per process and day, with its shape and an 8-hex name', async () => {
    const warn = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const { controller } = makeController();
      const assoc = signAgendaSelection({ campus: null, formation: null, associationId: ASSO });
      for (let poll = 0; poll < 3; poll += 1) {
        await ics(controller, response(), { associationId: ASSO, sig: assoc });
      }
      const legacy = warn.mock.calls
        .map((c) => String(c[0]))
        .filter((l) => l.includes('[AGENDA_LEGACY_LINK]'));
      expect(legacy).toHaveLength(1);
      expect(legacy[0]).toMatch(/^\[AGENDA_LEGACY_LINK\] shape=association link=[0-9a-f]{8}$/);
      expect(legacy[0]).not.toContain(assoc);
    } finally {
      warn.mockRestore();
    }
  });

  it('DailySightings: once per link per day, again the next day', () => {
    const seen = new DailySightings();
    expect(seen.firstToday('abcd1234|pair', '2026-11-14')).toBe(true);
    expect(seen.firstToday('abcd1234|pair', '2026-11-14')).toBe(false);
    expect(seen.firstToday('ffff0000|pair', '2026-11-14')).toBe(true);
    expect(seen.firstToday('abcd1234|pair', '2026-11-15')).toBe(true);
  });
});

describe('AssociationsController POST products/:productId/checkout - the free amount', () => {
  function makeController() {
    const productsService = {
      createCheckoutSession: jest.fn(() => Promise.resolve({ checkoutUrl: 'u' })),
    };
    const controller = new AssociationsController(
      {} as AssociationsService,
      productsService as unknown as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );
    const warn = jest.spyOn((controller as any).logger, 'warn').mockImplementation(() => undefined);
    return { controller, productsService, warn };
  }

  // 5000.5 passed every bound and was charged ROUNDED while recorded as sent; a string compared as
  // NaN and passed both bounds. Each is refused before the service is reached, typed and logged.
  it.each([
    ['a fraction of a cent', 5000.5],
    ['a numeric string', '5000'],
    ['NaN', NaN],
    ['a negative amount', -100],
    ['an amount past the safe integers', 1e20],
  ])('refuses %s with AMOUNT_INVALID and never calls the service', async (_name, amount) => {
    const { controller, productsService, warn } = makeController();
    const err = await Promise.resolve()
      .then(() => controller.checkout('asso1', 'prod1', 'user1', { customAmountCents: amount }))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({ code: 'AMOUNT_INVALID' });
    expect(productsService.createCheckoutSession).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('amount refused'));
  });

  it.each([
    ['a whole number of cents', 5000, 5000],
    ['no amount at all', undefined, undefined],
  ])('CONTROL: passes %s through unchanged, logging no refusal', async (_name, amount, passed) => {
    const { controller, productsService, warn } = makeController();
    await controller.checkout('asso1', 'prod1', 'user1', { customAmountCents: amount });
    expect(productsService.createCheckoutSession).toHaveBeenCalledWith(
      'asso1',
      'prod1',
      'user1',
      passed,
      { successUrl: undefined, cancelUrl: undefined },
      undefined
    );
    expect(warn).not.toHaveBeenCalled();
  });
});

/**
 * A ROSTER NEVER CROSSES THE REVIEW COHORT (review-cohort.ts, review-cohort-reach.ts): a review
 * account reads only the roster of an association it belongs to, and nobody but an admin reads a
 * review account on any roster.
 */
describe('AssociationsController.listMembers and the review cohort', () => {
  const saved = process.env.SERVICE_ACCOUNT_USER_ID;
  afterEach(() => {
    if (saved === undefined) delete process.env.SERVICE_ACCOUNT_USER_ID;
    else process.env.SERVICE_ACCOUNT_USER_ID = saved;
  });

  function makeController(reviewerMemberships: string[]) {
    const manager = {
      query: <T>() =>
        Promise.resolve(reviewerMemberships.map((associationId) => ({ associationId })) as T),
    };
    const service = {
      withPaymentsReady: jest.fn((rows: unknown[]) => Promise.resolve(rows)),
      assertReviewerMayReadRoster: (userId: string, id: string) =>
        assertReviewerReachesAssociation(manager, userId, id, 'member list'),
      mayAct: jest.fn(() => Promise.resolve(false)),
      listMembers: jest.fn(() => Promise.resolve([{ userId: 'member' }, { userId: 'reviewer' }])),
    };
    const controller = new AssociationsController(
      service as unknown as AssociationsService,
      {} as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );
    return { controller, service };
  }

  it("refuses a review account a real association's roster, typed, and reads nothing", async () => {
    process.env.SERVICE_ACCOUNT_USER_ID = 'reviewer';
    const { controller, service } = makeController([]);
    await expect(controller.listMembers('asso1', 'reviewer')).rejects.toMatchObject({
      response: { code: 'REVIEW_COHORT_BOUNDARY' },
    });
    expect(service.listMembers).not.toHaveBeenCalled();
  });

  it('gives a review account the whole roster of an association it belongs to', async () => {
    process.env.SERVICE_ACCOUNT_USER_ID = 'reviewer';
    const { controller } = makeController(['asso-demo']);
    expect(await controller.listMembers('asso-demo', 'reviewer')).toHaveLength(2);
  });

  it('never shows a review account on a roster to a member, and does to an admin', async () => {
    process.env.SERVICE_ACCOUNT_USER_ID = 'reviewer';
    const { controller } = makeController([]);
    expect(await controller.listMembers('asso1', 'member')).toEqual([{ userId: 'member' }]);
    expect(await controller.listMembers('asso1', 'admin', 'true')).toHaveLength(2);
  });

  it('marks the review account on the roster an admin reads, and no one else', async () => {
    process.env.SERVICE_ACCOUNT_USER_ID = 'reviewer';
    const { controller } = makeController([]);
    const rows = (await controller.listMembers('asso1', 'admin', 'true')) as {
      userId: string;
      reviewAccount?: boolean;
    }[];
    expect(rows.find((r) => r.userId === 'reviewer')?.reviewAccount).toBe(true);
    expect(rows.find((r) => r.userId === 'member')?.reviewAccount).toBeUndefined();
  });
});

describe('AssociationsController member writes read the BDE tier apart from the admin flag (2026-12-24)', () => {
  function makeController(bde: boolean) {
    const service = {
      holdsBdeFlagOver: jest.fn(() => Promise.resolve(bde)),
      updateMemberRole: jest.fn(() => Promise.resolve({})),
      removeMember: jest.fn(() => Promise.resolve({ ok: true })),
      leaveAssociation: jest.fn(() => Promise.resolve({ ok: true })),
    };
    const controller = new AssociationsController(
      service as unknown as AssociationsService,
      {} as ProductsService,
      {} as PartnershipsService,
      {} as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      {} as never
    );
    return { controller, service };
  }

  it('an admin who is also the parent BDE super-admin writes through the BDE tier (viaBde)', async () => {
    const { controller, service } = makeController(true);
    await controller.updateMemberRole('child', 'x', 'dual', 'true', { role: 'r' } as never);
    await controller.removeMember('child', 'x', 'dual', 'true');
    expect(service.holdsBdeFlagOver).toHaveBeenCalledTimes(2);
    expect(service.updateMemberRole).toHaveBeenCalledWith(
      'child',
      'x',
      'r',
      undefined,
      expect.objectContaining({ viaBde: true, bypassLastAdmin: true })
    );
    expect(service.removeMember).toHaveBeenCalledWith(
      'child',
      'x',
      expect.objectContaining({ viaBde: true })
    );
  });

  it('a plain admin is not the BDE tier', async () => {
    const { controller, service } = makeController(false);
    await controller.removeMember('child', 'x', 'admin', 'true');
    expect(service.removeMember).toHaveBeenCalledWith(
      'child',
      'x',
      expect.objectContaining({ viaBde: false, bypassLastAdmin: true })
    );
  });

  it('leaving carries the admin flag so the seat removal is journaled', async () => {
    const { controller, service } = makeController(false);
    await controller.leaveAssociation('child', ' admin ', 'true');
    expect(service.leaveAssociation).toHaveBeenCalledWith('child', 'admin', true);
  });
});
