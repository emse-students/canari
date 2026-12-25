import { Logger } from '@nestjs/common';
import { AssociationsService } from './associations.service';
import { AssociationPermissionFlag } from './entities/association-member.entity';

/**
 * The two judgements an ACCEPTED association request adds INSIDE the create transaction
 * (`createFromRequest`, owner 2026-12-24): who may decide, and the claim sealed with the entity.
 * They are private steps of `insertAssociationTx`, driven here through a fake transaction manager
 * that answers each SQL by its shape; the whole transaction against PostgreSQL is the CI
 * integration run.
 */
const BDE = '11111111-1111-4111-8111-111111111111';
const REQ = '33333333-3333-4333-8333-333333333333';

interface World {
  pending?: boolean;
  governs?: boolean;
  holders?: string[];
  requesterKnown?: boolean;
  claimed?: boolean;
}

function make(world: World = {}) {
  const manager = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FOR UPDATE')) return world.pending === false ? [] : [{ x: 1 }];
      if (sql.includes('a.type =')) return world.governs === false ? [] : [{ x: 1 }];
      if (sql.includes('FROM association_members'))
        return (world.holders ?? ['mgr']).map((userId) => ({ userId }));
      if (sql.includes('FROM users')) return world.requesterKnown === false ? [] : [{ x: 1 }];
      if (sql.includes('UPDATE association_creation_requests'))
        return world.claimed === false ? [] : [{ id: REQ }];
      throw new Error(`unexpected sql ${sql}`);
    }),
  };
  // None of the 13 repositories and clients is reached by the two steps under test.
  const none = undefined as never;
  const service = new AssociationsService(
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    { enabled: () => false, tell: async () => 0 } as never // lydiaNotifier
  );
  const insertMembership = jest
    .spyOn(service as never, 'insertMembership' as never)
    .mockResolvedValue({} as never);
  const priv = service as unknown as {
    assertAcceptance: (m: unknown, a: unknown) => Promise<{ granter: unknown; standing: unknown }>;
    sealAcceptance: (m: unknown, s: unknown, a: unknown, seat: unknown, r: string) => Promise<void>;
  };
  return { priv, manager, insertMembership };
}

const accept = (userId: string, isGlobalAdmin: boolean) => ({
  requestId: REQ,
  bdeId: BDE,
  decider: { userId, isGlobalAdmin },
  firstAdminPermissions: AssociationPermissionFlag.MANAGE_MEMBERS,
});

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return (err as { getResponse?: () => { code?: string } }).getResponse?.().code ?? 'NO_CODE';
  }
  return 'RESOLVED';
}

describe('AssociationsService.createFromRequest, inside the transaction', () => {
  beforeEach(() => {
    for (const level of ['log', 'debug', 'warn', 'error'] as const)
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('locks the request row first and refuses one no longer pending', async () => {
    const { priv, manager } = make({ pending: false });
    expect(await code(priv.assertAcceptance(manager, accept('mgr', false)))).toBe(
      'ASSOCIATION_REQUEST_ALREADY_DECIDED'
    );
    expect(String(manager.query.mock.calls[0][0])).toContain('FOR UPDATE');
  });

  it('refuses a BDE that no longer governs a space: no silent fallback to a label', async () => {
    const { priv, manager } = make({ governs: false });
    expect(await code(priv.assertAcceptance(manager, accept('mgr', false)))).toBe(
      'ASSOCIATION_REQUEST_BDE_GONE'
    );
  });

  it('seats through a MANAGE_ASSO holder of the BDE, who grants as an ordinary account', async () => {
    const { priv, manager } = make({ holders: ['mgr', 'other'] });
    const seat = await priv.assertAcceptance(manager, accept('mgr', false));
    expect(seat.granter).toEqual({ userId: 'mgr', isGlobalAdmin: false });
    expect(seat.standing).toEqual({
      isGlobalAdmin: false,
      isSuperAdminOf: true,
      ownPermissions: 0,
    });
  });

  it('refuses a platform admin who holds no seat where the BDE HAS a manager (elevation first)', async () => {
    const { priv, manager } = make({ holders: ['mgr'] });
    expect(await code(priv.assertAcceptance(manager, accept('admin', true)))).toBe(
      'ASSOCIATION_REQUEST_DECIDE_FORBIDDEN'
    );
  });

  it('lets a platform admin rescue a BDE with NO manager at all', async () => {
    const { priv, manager } = make({ holders: [] });
    const seat = await priv.assertAcceptance(manager, accept('admin', true));
    expect(seat.granter).toEqual({ userId: 'admin', isGlobalAdmin: true });
  });

  it('refuses an account that holds nothing, admin or not', async () => {
    const { priv, manager } = make({ holders: [] });
    expect(await code(priv.assertAcceptance(manager, accept('stranger', false)))).toBe(
      'ASSOCIATION_REQUEST_DECIDE_FORBIDDEN'
    );
  });

  it('seals: the requester is seated with the DECIDER as granter, then the request is claimed with the entity id', async () => {
    const { priv, manager, insertMembership } = make();
    const seat = await priv.assertAcceptance(manager, accept('mgr', false));
    await priv.sealAcceptance(manager, { id: 'new-asso' }, accept('mgr', false), seat, 'student');
    expect(insertMembership).toHaveBeenCalledWith(
      manager,
      { id: 'new-asso' },
      { userId: 'student', permissions: AssociationPermissionFlag.MANAGE_MEMBERS },
      0,
      { userId: 'mgr', isGlobalAdmin: false },
      'create.request',
      seat.standing
    );
    const claim = manager.query.mock.calls.find((c) =>
      String(c[0]).includes('UPDATE association_creation_requests')
    ) as unknown as [string, unknown[]];
    expect(claim[1]).toEqual([REQ, 'mgr', 'new-asso']);
  });

  it('refuses a requester whose account is gone, and a claim someone else took first', async () => {
    const gone = make({ requesterKnown: false });
    expect(
      await code(gone.priv.sealAcceptance(gone.manager, { id: 'a' }, accept('mgr', false), {}, 's'))
    ).toBe('ADMIN_ASSOCIATION_FIRST_ADMIN_UNKNOWN');
    expect(gone.insertMembership).not.toHaveBeenCalled();
    const lost = make({ claimed: false });
    expect(
      await code(lost.priv.sealAcceptance(lost.manager, { id: 'a' }, accept('mgr', false), {}, 's'))
    ).toBe('ASSOCIATION_REQUEST_ALREADY_DECIDED');
  });
});
