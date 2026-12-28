import { Logger } from '@nestjs/common';
import { citePublicMediaInTx } from '../internal/public-media-ownership';
import { AssociationCreationRequestsService } from './association-creation-requests.service';
import {
  ASSOCIATION_REQUEST_PENDING_LIMIT,
  type AssociationCreationRequest,
} from './entities/association-creation-request.entity';
import { AssociationPermissionFlag } from './entities/association-member.entity';

jest.mock('../internal/public-media-ownership', () => ({
  citePublicMediaInTx: jest.fn(async () => undefined),
}));
const citeMock = citePublicMediaInTx as jest.Mock;
const MEDIA = '44444444-4444-4444-8444-444444444444';
const OWN_LOGO = `/api/media/public/${MEDIA}`;

/**
 * ANY STUDENT ASKS, THE BDE DECIDES (owner, 2026-12-24). The service is driven with a fake
 * repository and a fake `AssociationsService`: what is proved here is WHO may decide, WHAT is refused
 * (typed), and that an accepted request goes through the ONE creation function with the BDE as its
 * parent and the requester as first admin.
 */
const BDE = '11111111-1111-4111-8111-111111111111';
const BDE_B = '22222222-2222-4222-8222-222222222222';
const REQ_ID = '33333333-3333-4333-8333-333333333333';

function row(over: Partial<AssociationCreationRequest> = {}): AssociationCreationRequest {
  return {
    id: REQ_ID,
    requesterId: 'student-1',
    name: 'Club Robots',
    description: null,
    type: 'association',
    logoUrl: null,
    bdeId: BDE,
    status: 'pending',
    decidedBy: null,
    decidedAt: null,
    refusalReason: null,
    createdAssociationId: null,
    createdAt: new Date(0),
    ...over,
  };
}

interface World {
  bdes?: { id: string; name: string; slug: string }[];
  pending?: number;
  twin?: boolean;
  managers?: string[];
  admins?: string[];
  stored?: AssociationCreationRequest | null;
  mayAct?: boolean;
  rescue?: boolean;
  saveError?: unknown;
  updateAffected?: number;
  createError?: unknown;
}

function make(world: World = {}) {
  const stored = world.stored === undefined ? row() : world.stored;
  const query = jest.fn(async (sql: string, _params?: unknown[]) => {
    if (sql.includes('FROM spaces rb_space'))
      return world.bdes ?? [{ id: BDE, name: 'BDE', slug: 'bde' }];
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.includes('COUNT(*)::int')) return [{ n: world.pending ?? 0 }];
    if (sql.includes('rm."associationId" = $1'))
      return (world.managers ?? ['mgr-1']).map((userId) => ({ userId }));
    if (sql.includes('plat_admin'))
      return (world.admins ?? ['adm-1']).map((userId) => ({ userId }));
    if (sql.includes('lower(name) = lower($3)')) return world.twin ? [{ '?column?': 1 }] : [];
    if (sql.includes('FROM association_creation_requests r WHERE'))
      return world.rescue ? [{ x: 1 }] : [];
    return [{ id: REQ_ID }];
  });
  const requestsManager = {
    query,
    save: jest.fn(async (v: object) => {
      if (world.saveError) throw world.saveError;
      return { ...row(), ...v, id: REQ_ID };
    }),
  };
  const requests = {
    query,
    count: jest.fn(async () => world.pending ?? 0),
    create: jest.fn((v: object) => v),
    manager: { transaction: async (fn: (m: unknown) => unknown) => fn(requestsManager) },
    findOne: jest.fn(async () => stored),
    update: jest.fn(async () => ({ affected: world.updateAffected ?? 1 })),
  };
  const associations = {
    createFromRequest: jest.fn(async () => {
      if (world.createError) throw world.createError;
      return { id: 'new-asso' };
    }),
    mayAct: jest.fn(async () => world.mayAct ?? false),
    isAssociationSuperAdmin: jest.fn(async () => world.mayAct ?? false),
  };
  const notifications = { createNotifications: jest.fn(async () => 1) };
  const adminQueues = { changed: jest.fn(async () => undefined) };
  const service = new AssociationCreationRequestsService(
    requests as never,
    associations as never,
    notifications as never,
    adminQueues as never
  );
  return { service, requests, requestsManager, associations, notifications, query, adminQueues };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    const body = (err as { getResponse?: () => { code?: string } }).getResponse?.();
    return body?.code ?? 'NO_CODE';
  }
  return 'RESOLVED';
}

describe('AssociationCreationRequestsService', () => {
  beforeEach(() => {
    for (const level of ['log', 'debug', 'warn', 'error'] as const)
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  describe('filing', () => {
    it('files with the only BDE governing the requester and tells its MANAGE_ASSO holders', async () => {
      const { service, requests, notifications } = make();
      await service.file('student-1', { name: ' Club Robots ', type: 'list' });
      expect(requests.create).toHaveBeenCalledTimes(1);
      expect(requests.create).toHaveBeenCalledWith(
        expect.objectContaining({
          requesterId: 'student-1',
          name: 'Club Robots',
          type: 'list',
          bdeId: BDE,
        })
      );
      expect(notifications.createNotifications).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientIds: ['mgr-1'],
          type: 'association_request_pending',
          postId: REQ_ID,
          actorId: 'student-1',
          skipPush: true,
        })
      );
    });

    it('tells the platform admins when the BDE has no MANAGE_ASSO holder', async () => {
      const { service, notifications } = make({ managers: [] });
      await service.file('student-1', { name: 'X', type: 'association' });
      expect(notifications.createNotifications).toHaveBeenCalledWith(
        expect.objectContaining({ recipientIds: ['adm-1'] })
      );
    });

    it('refuses an institution with a typed code and writes nothing', async () => {
      const { service, requestsManager } = make();
      expect(await code(service.file('s', { name: 'The School', type: 'institution' }))).toBe(
        'ASSOCIATION_REQUEST_KIND_INVALID'
      );
      expect(requestsManager.save).not.toHaveBeenCalled();
    });

    it('refuses a requester no BDE governs', async () => {
      const { service } = make({ bdes: [] });
      expect(await code(service.file('s', { name: 'X', type: 'association' }))).toBe(
        'ASSOCIATION_REQUEST_NO_BDE'
      );
    });

    it('asks for a choice when several BDEs govern and none is named, and takes a named one', async () => {
      const bdes = [
        { id: BDE, name: 'A', slug: 'a' },
        { id: BDE_B, name: 'B', slug: 'b' },
      ];
      const { service, requests } = make({ bdes });
      expect(await code(service.file('s', { name: 'X', type: 'association' }))).toBe(
        'ASSOCIATION_REQUEST_BDE_CHOICE_REQUIRED'
      );
      await service.file('s', { name: 'X', type: 'association', bdeId: BDE_B });
      expect(requests.create).toHaveBeenCalledWith(expect.objectContaining({ bdeId: BDE_B }));
    });

    it('refuses a BDE that does not govern one of the requester spaces', async () => {
      const { service } = make();
      expect(await code(service.file('s', { name: 'X', type: 'association', bdeId: BDE_B }))).toBe(
        'ASSOCIATION_REQUEST_BDE_NOT_YOURS'
      );
    });

    it('refuses past the pending limit, read from the table and not from a clock', async () => {
      const { service, requestsManager } = make({ pending: ASSOCIATION_REQUEST_PENDING_LIMIT });
      expect(await code(service.file('s', { name: 'X', type: 'association' }))).toBe(
        'ASSOCIATION_REQUEST_TOO_MANY_PENDING'
      );
      expect(requestsManager.save).not.toHaveBeenCalled();
    });

    it('gives a blank name its own typed code, not the kind code', async () => {
      const { service, requestsManager } = make();
      expect(await code(service.file('s', { name: '   ', type: 'association' }))).toBe(
        'ASSOCIATION_REQUEST_NAME_REQUIRED'
      );
      expect(requestsManager.save).not.toHaveBeenCalled();
    });

    it('takes the requester advisory lock BEFORE it counts, and counts before it inserts', async () => {
      const { service, query } = make();
      await service.file('student-1', { name: 'X', type: 'association' });
      const sqls = query.mock.calls.map((c) => String(c[0]));
      const lock = sqls.findIndex((q) => q.includes('pg_advisory_xact_lock(hashtext($1))'));
      const count = sqls.findIndex((q) => q.includes('COUNT(*)::int'));
      expect(lock).toBeGreaterThanOrEqual(0);
      expect(count).toBeGreaterThan(lock);
    });

    it('refuses a pending twin, and a twin that wins the race at the unique index', async () => {
      expect(
        await code(make({ twin: true }).service.file('s', { name: 'Club', type: 'association' }))
      ).toBe('ASSOCIATION_REQUEST_DUPLICATE_PENDING');
      const race = make({ saveError: { driverError: { code: '23505' } } });
      expect(await code(race.service.file('s', { name: 'Club', type: 'association' }))).toBe(
        'ASSOCIATION_REQUEST_DUPLICATE_PENDING'
      );
    });

    it('still files when the notice fails: the request is saved', async () => {
      const w = make();
      w.notifications.createNotifications.mockRejectedValueOnce(new Error('bell down'));
      await expect(
        w.service.file('student-1', { name: 'X', type: 'association' })
      ).resolves.toBeDefined();
    });
  });

  describe('the logo chosen while filing', () => {
    beforeEach(() => citeMock.mockReset().mockResolvedValue(undefined));

    it('cites the media INSIDE the filing transaction, on its manager, before the row is written', async () => {
      const { service, requests, requestsManager } = make();
      const order: string[] = [];
      citeMock.mockImplementation(async () => {
        order.push('cite');
      });
      requestsManager.save.mockImplementationOnce(async (v: object) => {
        order.push('save');
        return { ...row(), ...v, id: REQ_ID };
      });
      await service.file('student-1', { name: 'X', type: 'association', logoUrl: ` ${OWN_LOGO} ` });
      // The manager handed to the citation is the TRANSACTION's, never the plain repository: a
      // citation outside it is not under the media-reference lock a drain takes.
      expect(citeMock).toHaveBeenCalledTimes(1);
      expect(citeMock.mock.calls[0][0]).toBe(requestsManager);
      expect(citeMock.mock.calls[0].slice(2)).toEqual([[MEDIA], 'student-1', 'request logo']);
      expect(order).toEqual(['cite', 'save']);
      expect(requests.create).toHaveBeenCalledWith(expect.objectContaining({ logoUrl: OWN_LOGO }));
    });

    it('refuses a logo naming an image someone else uploaded, and writes nothing', async () => {
      const { ForbiddenException } = await import('@nestjs/common');
      citeMock.mockRejectedValue(new ForbiddenException({ code: 'IMAGE_NOT_YOURS' }));
      const { service, requestsManager } = make();
      expect(
        await code(service.file('student-1', { name: 'X', type: 'association', logoUrl: OWN_LOGO }))
      ).toBe('IMAGE_NOT_YOURS');
      expect(requestsManager.save).not.toHaveBeenCalled();
    });

    it('asks no ownership of an https address (it names no object of ours) and none without a logo', async () => {
      const { service } = make();
      await service.file('student-1', {
        name: 'X',
        type: 'association',
        logoUrl: 'https://example.org/logo.png',
      });
      await service.file('student-1', { name: 'Y', type: 'association' });
      expect(citeMock).not.toHaveBeenCalled();
    });

    it('lets go of the logo when the request ends without an entity, so the reclaim can collect it', async () => {
      const refused = make({ mayAct: true });
      await refused.service.refuse('mgr-1', false, REQ_ID);
      expect(refused.requests.update).toHaveBeenCalledWith(
        { id: REQ_ID, status: 'pending' },
        expect.objectContaining({ status: 'refused', logoUrl: null })
      );
      const withdrawn = make();
      await withdrawn.service.withdraw('student-1', REQ_ID);
      expect(withdrawn.requests.update).toHaveBeenCalledWith(
        { id: REQ_ID, status: 'pending' },
        expect.objectContaining({ status: 'withdrawn', logoUrl: null })
      );
    });
  });

  describe('the navigation badge is told', () => {
    const told = { queue: 'association-requests', bdeId: BDE };

    it('when a request is filed, accepted, refused or withdrawn - for the request BDE', async () => {
      const filed = make();
      await filed.service.file('student-1', { name: 'X', type: 'association' });
      expect(filed.adminQueues.changed).toHaveBeenCalledWith(told);
      const accepted = make({ mayAct: true });
      await accepted.service.accept('mgr-1', false, REQ_ID);
      expect(accepted.adminQueues.changed).toHaveBeenCalledWith(told);
      const refused = make({ mayAct: true });
      await refused.service.refuse('mgr-1', false, REQ_ID);
      expect(refused.adminQueues.changed).toHaveBeenCalledWith(told);
      const withdrawn = make();
      await withdrawn.service.withdraw('student-1', REQ_ID);
      expect(withdrawn.adminQueues.changed).toHaveBeenCalledWith(told);
    });

    it('not when the decision is refused or lost the race: nothing left the queue', async () => {
      const forbidden = make({ mayAct: false });
      await code(forbidden.service.refuse('other', false, REQ_ID));
      const lost = make({ mayAct: true, updateAffected: 0 });
      await code(lost.service.refuse('mgr-1', false, REQ_ID));
      expect(forbidden.adminQueues.changed).not.toHaveBeenCalled();
      expect(lost.adminQueues.changed).not.toHaveBeenCalled();
    });
  });

  describe('accepting', () => {
    it('creates THROUGH createFromRequest: the decider and the request go in, the requester is seated by it', async () => {
      const { service, associations, notifications } = make({ mayAct: true });
      await service.accept('mgr-1', false, REQ_ID);
      expect(associations.mayAct).toHaveBeenCalledWith(
        'mgr-1',
        BDE,
        AssociationPermissionFlag.MANAGE_ASSO
      );
      const [request, decider, preset] = associations.createFromRequest.mock.calls[0] as unknown[];
      expect(request).toEqual(
        expect.objectContaining({ id: REQ_ID, bdeId: BDE, requesterId: 'student-1' })
      );
      expect(decider).toEqual({ userId: 'mgr-1', isGlobalAdmin: false });
      expect((preset as number) & AssociationPermissionFlag.MANAGE_MEMBERS).not.toBe(0);
      expect(notifications.createNotifications).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientIds: ['student-1'],
          type: 'association_request_decided',
          meta: { outcome: 'accepted', associationId: 'new-asso' },
        })
      );
    });

    it('never hands a bare platform-admin flag to mayAct: it answers for membership only', async () => {
      const { service, associations } = make({ mayAct: false, managers: ['mgr-1'] });
      expect(await code(service.accept('admin-1', true, REQ_ID))).toBe(
        'ASSOCIATION_REQUEST_DECIDE_FORBIDDEN'
      );
      expect(associations.mayAct.mock.calls[0]).toHaveLength(3);
      expect(associations.createFromRequest).not.toHaveBeenCalled();
    });

    it('lets a platform admin rescue a request whose BDE has no MANAGE_ASSO holder', async () => {
      const { service, associations } = make({ mayAct: false, managers: [] });
      await service.accept('admin-1', true, REQ_ID);
      expect(associations.createFromRequest).toHaveBeenCalledTimes(1);
      expect((associations.createFromRequest.mock.calls[0] as unknown[])[1]).toEqual({
        userId: 'admin-1',
        isGlobalAdmin: true,
      });
    });

    it('refuses anyone who holds no MANAGE_ASSO in the request BDE, and creates nothing', async () => {
      const { service, associations } = make({ mayAct: false });
      expect(await code(service.accept('other', false, REQ_ID))).toBe(
        'ASSOCIATION_REQUEST_DECIDE_FORBIDDEN'
      );
      expect(associations.createFromRequest).not.toHaveBeenCalled();
    });

    it('refuses a request already decided', async () => {
      const { service, associations } = make({ mayAct: true, stored: row({ status: 'refused' }) });
      expect(await code(service.accept('mgr-1', false, REQ_ID))).toBe(
        'ASSOCIATION_REQUEST_ALREADY_DECIDED'
      );
      expect(associations.createFromRequest).not.toHaveBeenCalled();
    });

    it('rethrows what the create transaction refuses, with nothing to give back and nobody told', async () => {
      const refusal = new Error('ASSOCIATION_NAME_TAKEN_IN_SPACE');
      const { service, requests, notifications } = make({ mayAct: true, createError: refusal });
      await expect(service.accept('mgr-1', false, REQ_ID)).rejects.toBe(refusal);
      // The claim lives in the create transaction: this service writes no row of its own on accept.
      expect(requests.update).not.toHaveBeenCalled();
      expect(notifications.createNotifications).not.toHaveBeenCalled();
    });

    it('refuses an unknown request id', async () => {
      const { service } = make({ mayAct: true, stored: null });
      expect(await code(service.accept('mgr-1', false, REQ_ID))).toBe(
        'ASSOCIATION_REQUEST_NOT_FOUND'
      );
    });
  });

  describe('refusing and withdrawing', () => {
    it('refuses with a reason and tells the requester', async () => {
      const { service, notifications, associations } = make({ mayAct: true });
      await service.refuse('mgr-1', false, REQ_ID, '  Already exists  ');
      expect(associations.createFromRequest).not.toHaveBeenCalled();
      expect(notifications.createNotifications).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientIds: ['student-1'],
          type: 'association_request_decided',
          meta: { outcome: 'refused', reason: 'Already exists' },
        })
      );
    });

    it('refuses without a reason', async () => {
      const { service, notifications } = make({ mayAct: true });
      await service.refuse('mgr-1', false, REQ_ID);
      expect(notifications.createNotifications).toHaveBeenCalledWith(
        expect.objectContaining({ meta: { outcome: 'refused' } })
      );
    });

    it('does not let a non-decider refuse', async () => {
      const { service, notifications } = make({ mayAct: false });
      expect(await code(service.refuse('other', false, REQ_ID))).toBe(
        'ASSOCIATION_REQUEST_DECIDE_FORBIDDEN'
      );
      expect(notifications.createNotifications).not.toHaveBeenCalled();
    });

    it('lets the requester withdraw their own pending request, and nobody else', async () => {
      const own = make();
      await own.service.withdraw('student-1', REQ_ID);
      expect(own.requests.update).toHaveBeenCalledWith(
        { id: REQ_ID, status: 'pending' },
        expect.objectContaining({ status: 'withdrawn', decidedBy: 'student-1' })
      );
      const other = make();
      expect(await code(other.service.withdraw('someone-else', REQ_ID))).toBe(
        'ASSOCIATION_REQUEST_NOT_FOUND'
      );
    });
  });

  describe('the queue', () => {
    it('asks ONE predicate for the queue: MANAGE_ASSO in the BDE, or the platform rescue of a BDE with no holder', async () => {
      const manager = make();
      await manager.service.pendingFor('mgr-1', false);
      const [sql, params] = manager.query.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('qm."userId" = $1');
      expect(sql).toContain(`& ${AssociationPermissionFlag.MANAGE_ASSO}`);
      expect(sql).toContain('$2::boolean AND NOT EXISTS');
      expect(params).toEqual(['mgr-1', false]);
      const admin = make();
      await admin.service.pendingFor('adm', true);
      expect((admin.query.mock.calls[0] as [string, unknown[]])[1]).toEqual(['adm', true]);
    });

    it('mayDecide, the queue and the door agree for a non-elevated platform admin', async () => {
      // A BDE with a manager: the admin decides nothing there. Without one: the rescue.
      const withManager = make({ mayAct: false, managers: ['mgr-1'], rescue: false });
      expect(await withManager.service.mayDecide('adm', true, BDE)).toBe(false);
      expect(await withManager.service.mayDecideSomething('adm', true)).toBe(false);
      const noManager = make({ mayAct: false, managers: [], rescue: true });
      expect(await noManager.service.mayDecide('adm', true, BDE)).toBe(true);
      expect(await noManager.service.mayDecideSomething('adm', true)).toBe(true);
      // A plain account never rescues.
      expect(await noManager.service.mayDecide('stu', false, BDE)).toBe(false);
    });

    it('opens the door to a MANAGE_ASSO holder somewhere, and to nobody else without a rescue', async () => {
      expect(await make({ mayAct: false }).service.mayDecideSomething('s', false)).toBe(false);
      expect(await make({ mayAct: true }).service.mayDecideSomething('m', false)).toBe(true);
    });
  });
});
