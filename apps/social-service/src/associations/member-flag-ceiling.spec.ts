import { HttpException, Logger } from '@nestjs/common';
import { AssociationsController } from './associations.controller';
import { AssociationsService } from './associations.service';
import { HOLDS_BDE_FLAG_OVER_SQL } from '../spaces/bde';
import {
  ALL_PERMISSION_FLAGS,
  AssociationPermissionFlag,
  SUPER_ADMIN_EXCLUDED_FLAGS,
} from './entities/association-member.entity';
import {
  INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY,
  LAST_MEMBER_MANAGER,
  MEMBER_FLAGS_BEYOND_GRANTER,
  flagNames,
  flagsBeyondCeiling,
  grantCeiling,
} from './member-flag-ceiling';
import { LYDIA_RESPONSABLE_MUST_HAND_OVER } from './lydia-responsable-handover';
import { testGridService } from '../grid/grid.fixture';

/**
 * THE GRANT CEILING: an ordinary member changes only the flags it holds itself, on add and on
 * update; the platform admin and a BDE super-admin are uncapped, the latter audited when it writes
 * an excluded flag; an institution's members are managed by its own managers under the same rule. The pure rule is tested
 * first, then the service, so a write path that forgot to ask it fails here.
 */
const {
  POST_AS_ASSO,
  PROPOSE_EVENT,
  MANAGE_MEMBERS,
  MANAGE_FORMS,
  MANAGE_DOCUMENTS,
  MANAGE_PAYOUT_ACCOUNT,
  MANAGE_PRODUCTS,
  MANAGE_ASSO,
} = AssociationPermissionFlag;

describe('grantCeiling', () => {
  it('gives the platform administrator every flag', () => {
    expect(grantCeiling({ isGlobalAdmin: true, isSuperAdminOf: false, ownPermissions: 0 })).toBe(
      ALL_PERMISSION_FLAGS
    );
  });

  it('caps an ordinary member at its own row', () => {
    const own = MANAGE_MEMBERS | MANAGE_FORMS;
    expect(grantCeiling({ isGlobalAdmin: false, isSuperAdminOf: false, ownPermissions: own })).toBe(
      own
    );
  });

  it('leaves a super-admin uncapped, the excluded flags included (owner, 2026-11-02)', () => {
    const ceiling = grantCeiling({ isGlobalAdmin: false, isSuperAdminOf: true, ownPermissions: 0 });
    expect(ceiling).toBe(ALL_PERMISSION_FLAGS);
    expect(ceiling & SUPER_ADMIN_EXCLUDED_FLAGS).toBe(SUPER_ADMIN_EXCLUDED_FLAGS);
  });
});

describe('flagNames', () => {
  it('names the bits of a mask', () => {
    expect(flagNames(POST_AS_ASSO | MANAGE_PAYOUT_ACCOUNT)).toEqual([
      'POST_AS_ASSO',
      'MANAGE_PAYOUT_ACCOUNT',
    ]);
  });
});

describe('flagsBeyondCeiling', () => {
  it('counts a granted bit and a revoked bit alike, and an untouched bit not at all', () => {
    const ceiling = MANAGE_MEMBERS;
    expect(flagsBeyondCeiling(ceiling, 0, POST_AS_ASSO)).toBe(POST_AS_ASSO);
    expect(flagsBeyondCeiling(ceiling, POST_AS_ASSO, 0)).toBe(POST_AS_ASSO);
    expect(flagsBeyondCeiling(ceiling, POST_AS_ASSO, POST_AS_ASSO | MANAGE_MEMBERS)).toBe(0);
  });
});

interface Row {
  userId: string;
  associationId: string;
  permissions: number;
  /** The associations this row's BDE governs (its spaces reach them), as in the may-act spec. */
  governs?: string[];
}

const ASSO = '11111111-1111-4111-8111-111111111111';
const SCHOOL = '22222222-2222-4222-8222-222222222222';
const BDE = '33333333-3333-4333-8333-333333333333';

function makeService(rows: Row[], opts: { departures?: boolean } = {}) {
  const kinds: Record<string, string> = { [ASSO]: 'association', [SCHOOL]: 'institution' };
  kinds[BDE] = 'association';
  const assoRepo = {
    findOne: jest.fn(({ where }: { where: { id: string } }) =>
      Promise.resolve(kinds[where.id] ? { id: where.id, type: kinds[where.id] } : null)
    ),
  };
  const update = jest.fn(() => Promise.resolve({ affected: 1 }));
  const remove = jest.fn(() => Promise.resolve({ affected: 1 }));
  const memberRepo = {
    findOne: jest.fn(({ where }: { where: { associationId: string; userId: string } }) =>
      Promise.resolve(
        rows.find((r) => r.userId === where.userId && r.associationId === where.associationId) ??
          null
      )
    ),
    count: jest.fn(() => Promise.resolve(rows.length)),
    query: jest.fn((sql: string, params: unknown[]) => {
      if (sql !== HOLDS_BDE_FLAG_OVER_SQL) return Promise.reject(new Error('unexpected query'));
      const [userId, associationId, flag] = params as [string, string, number];
      const holds = rows.some(
        (r) =>
          r.userId === userId &&
          (r.governs ?? []).includes(associationId) &&
          (r.permissions & flag) !== 0
      );
      return Promise.resolve([{ holds }]);
    }),
    // The last-admin guard counts the association's MANAGE_MEMBERS holders, from the rows. An add
    // reads the roster's last sort order before `insertMembership` judges the granter.
    createQueryBuilder: jest.fn(() => {
      let associationId = '';
      const qb = {
        select: () => qb,
        where: (_sql: string, params?: { associationId?: string }) => {
          associationId = params?.associationId ?? associationId;
          return qb;
        },
        andWhere: () => qb,
        getCount: () =>
          Promise.resolve(
            rows.filter(
              (r) => r.associationId === associationId && (r.permissions & MANAGE_MEMBERS) !== 0
            ).length
          ),
        getRawOne: () => Promise.resolve({ max: 0 }),
      };
      return qb;
    }),
    update,
    delete: remove,
    // The guard and its write run under the association's lock, in a transaction whose repository
    // is this one: the race itself is proven on PostgreSQL (`member-last-manager.integration`).
    manager: {
      transaction: (run: (m: unknown) => Promise<unknown>) =>
        run({ query: () => Promise.resolve([]), getRepository: () => memberRepo }),
    },
  };

  // POSITIONAL, AND FOURTEEN LONG - keep aligned with the constructor in `associations.service.ts`.
  const service = new AssociationsService(
    assoRepo as never, // assoRepo
    memberRepo as never, // memberRepo
    undefined as never, // calendarRepo
    undefined as never, // coOwnerRepo
    undefined as never, // docRepo
    undefined as never, // reviewerGrantRepo
    undefined as never, // postRepo
    undefined as never, // formRepo
    undefined as never, // productRepo
    undefined as never, // redis
    undefined as never, // httpService
    undefined as never, // notifications
    undefined as never, // userTagService
    { enabled: () => false, tell: async () => 0 } as never // lydiaNotifier
  );
  // A removal sweeps the feed caches; that sweep is not this spec's subject.
  jest
    .spyOn(
      service as unknown as { invalidatePostListCaches: () => Promise<void> },
      'invalidatePostListCaches'
    )
    .mockResolvedValue(undefined);
  // The Lydia cashiers' departure debt, registered at boot by `LydiaCashiersService`.
  const departures = { settleDepartures: jest.fn(() => Promise.resolve()) };
  if (opts.departures !== false) service.registerCashierDepartures(departures);
  return { service, update, remove, departures, memberRepo };
}

/** A refusal's typed code, or the outcome itself when the call did not throw a typed one. */
const codeOf = (e: unknown): unknown =>
  (e instanceof HttpException ? (e.getResponse() as { code?: unknown }).code : undefined) ?? e;

const settle = (p: Promise<unknown>) =>
  p.then(
    () => 'written',
    (e: unknown) => codeOf(e)
  );

/**
 * A BDE member holding MANAGE_ASSO whose BDE governs ASSO, and a member of neither ASSO nor SCHOOL.
 * It governs no institution: `holdsBdeFlagOverSql` never holds over one (proven against PostgreSQL
 * in `spaces/audience-takeover.integration.spec.ts`), so the mock does not pretend it does.
 */
const superAdmin: Row = {
  userId: 'bde-admin',
  associationId: BDE,
  permissions: MANAGE_ASSO | MANAGE_MEMBERS,
  governs: [ASSO],
};
const SUPER = { userId: 'bde-admin', isGlobalAdmin: false };
const PLATFORM = { userId: 'platform-admin', isGlobalAdmin: true };

let logSpy: jest.SpyInstance;
beforeAll(() => {
  for (const level of ['warn', 'debug'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
  logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
beforeEach(() => logSpy.mockClear());
afterAll(() => jest.restoreAllMocks());

/** The audit lines written so far, as strings. */
const auditLines = () =>
  logSpy.mock.calls
    .map((c: unknown[]) => String(c[0]))
    .filter((line: string) => line.includes('a BDE super-admin granted'));

describe('AssociationsService - the grant ceiling on a member write', () => {
  it.each([
    ['POST_AS_ASSO', POST_AS_ASSO],
    ['MANAGE_PAYOUT_ACCOUNT', MANAGE_PAYOUT_ACCOUNT],
    // Not excluded from inheritance, but an explicit row of it makes its holder one of the
    // association's own managers - the standing that accepts a list's payment delegation.
    ['MANAGE_PRODUCTS', MANAGE_PRODUCTS],
  ])('lets a super-admin grant itself %s, and audits it with no user id', async (name, flag) => {
    const { service, update } = makeService([
      superAdmin,
      { userId: 'bde-admin', associationId: ASSO, permissions: 0 },
    ]);
    expect(
      await settle(service.updateMemberRole(ASSO, 'bde-admin', undefined, flag, { granter: SUPER }))
    ).toBe('written');
    expect(update).toHaveBeenCalledTimes(1);
    const lines = auditLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(name);
    expect(lines[0]).toContain(ASSO);
    expect(lines[0]).not.toContain('bde-admin');
  });

  it('audits a super-admin ADDING itself with every right', async () => {
    const { service } = makeService([superAdmin]);
    const created = jest.fn((row: unknown) => row);
    Object.assign((service as unknown as { memberRepo: object }).memberRepo, {
      manager: {
        query: jest.fn(() => Promise.resolve([])),
        create: (_entity: unknown, row: unknown) => created(row),
        save: jest.fn((row: unknown) => Promise.resolve(row)),
      },
    });
    // The add's own plumbing (cohort, sort order, feed sweep) is not this spec's subject.
    jest
      .spyOn(
        service as unknown as { invalidatePostListCaches: () => Promise<void> },
        'invalidatePostListCaches'
      )
      .mockResolvedValue(undefined);
    const qb = { select: () => qb, where: () => qb, getRawOne: () => Promise.resolve({ max: 0 }) };
    Object.assign((service as unknown as { memberRepo: object }).memberRepo, {
      createQueryBuilder: () => qb,
    });
    const outcome = await settle(
      service.addMember(
        {
          associationId: ASSO,
          userId: 'bde-admin',
          role: 'Presidente',
          permissions: ALL_PERMISSION_FLAGS,
        },
        SUPER
      )
    );
    expect(outcome).toBe('written');
    expect(created).toHaveBeenCalledWith(
      expect.objectContaining({ permissions: ALL_PERMISSION_FLAGS })
    );
    expect(auditLines()).toEqual([
      expect.stringContaining('POST_AS_ASSO|MANAGE_PRODUCTS|MANAGE_PAYOUT_ACCOUNT'),
    ]);
  });

  it('writes no audit line for a super-admin granting an administration flag', async () => {
    const { service, update } = makeService([
      superAdmin,
      { userId: 'target', associationId: ASSO, permissions: 0 },
    ]);
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'target', undefined, MANAGE_MEMBERS | MANAGE_FORMS, {
          granter: SUPER,
        })
      )
    ).toBe('written');
    expect(update).toHaveBeenCalledTimes(1);
    expect(auditLines()).toEqual([]);
  });

  it('refuses a member granting a flag it lacks', async () => {
    const { service, update } = makeService([
      { userId: 'sec', associationId: ASSO, permissions: MANAGE_MEMBERS | MANAGE_FORMS },
      { userId: 'target', associationId: ASSO, permissions: 0 },
    ]);
    const granter = { userId: 'sec', isGlobalAdmin: false };
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'target', undefined, MANAGE_FORMS | POST_AS_ASSO, {
          granter,
        })
      )
    ).toBe(MEMBER_FLAGS_BEYOND_GRANTER);
    expect(
      await settle(
        service.addMember(
          { associationId: ASSO, userId: 'new', role: 'x', permissions: MANAGE_DOCUMENTS },
          granter
        )
      )
    ).toBe(MEMBER_FLAGS_BEYOND_GRANTER);
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses a member revoking a flag it lacks, and keeps it untouched otherwise', async () => {
    const treasurer = MANAGE_PAYOUT_ACCOUNT | PROPOSE_EVENT;
    const { service, update } = makeService([
      { userId: 'sec', associationId: ASSO, permissions: MANAGE_MEMBERS | PROPOSE_EVENT },
      { userId: 'treasurer', associationId: ASSO, permissions: treasurer },
    ]);
    const granter = { userId: 'sec', isGlobalAdmin: false };
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'treasurer', undefined, PROPOSE_EVENT, { granter })
      )
    ).toBe(MEMBER_FLAGS_BEYOND_GRANTER);
    // The same granter may still change the bit it holds, the payout right riding along unchanged.
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'treasurer', undefined, MANAGE_PAYOUT_ACCOUNT, { granter })
      )
    ).toBe('written');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('lets a member pass on a flag it holds', async () => {
    const { service } = makeService([
      { userId: 'sec', associationId: ASSO, permissions: MANAGE_MEMBERS | MANAGE_FORMS },
      // Already a member: the add passes the ceiling and stops at the next check, by design.
      { userId: 'new', associationId: ASSO, permissions: 0 },
    ]);
    const outcome = await settle(
      service.addMember(
        { associationId: ASSO, userId: 'new', role: 'x', permissions: MANAGE_FORMS },
        { userId: 'sec', isGlobalAdmin: false }
      )
    );
    expect(outcome).toBe('MEMBER_ALREADY');
  });

  it('leaves the platform administrator unrestricted', async () => {
    const { service, update } = makeService([
      { userId: 'target', associationId: ASSO, permissions: 0 },
    ]);
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'target', undefined, ALL_PERMISSION_FLAGS, {
          granter: PLATFORM,
        })
      )
    ).toBe('written');
    expect(update).toHaveBeenCalledTimes(1);
  });
});

/**
 * AN INSTITUTION MANAGES ITS OWN MEMBERS, AS AN ASSOCIATION DOES (owner, 2026-12-02): the same
 * writers, the same ceiling, the same last-manager guard. What it never gains is a tier above its
 * own rows - no BDE governs it - so nobody but the platform admin can hand it a right none of its
 * members holds, `MODERATE` and `VALIDATE_EVENTS` included.
 */
describe('AssociationsService - an institution manages its own members', () => {
  const { MODERATE, VALIDATE_EVENTS } = AssociationPermissionFlag;
  const DIRECTOR = { userId: 'director', isGlobalAdmin: false };
  const DIRECTOR_OPTS = { granter: DIRECTOR };
  const rows = (): Row[] => [
    superAdmin,
    { userId: 'director', associationId: SCHOOL, permissions: MANAGE_MEMBERS | POST_AS_ASSO },
    { userId: 'target', associationId: SCHOOL, permissions: 0 },
  ];

  /** The add's own plumbing (cohort, sort order, feed sweep) is not this spec's subject. */
  const withInsert = (service: AssociationsService) => {
    const created = jest.fn((row: unknown) => row);
    const qb = { select: () => qb, where: () => qb, getRawOne: () => Promise.resolve({ max: 0 }) };
    Object.assign((service as unknown as { memberRepo: object }).memberRepo, {
      createQueryBuilder: () => qb,
      manager: {
        query: jest.fn(() => Promise.resolve([])),
        create: (_entity: unknown, row: unknown) => created(row),
        save: jest.fn((row: unknown) => Promise.resolve(row)),
      },
    });
    return created;
  };

  it('lets its member manager add, update and remove within its own rights', async () => {
    const { service, update, remove } = makeService(rows());
    expect(
      await settle(
        service.updateMemberRole(SCHOOL, 'target', undefined, POST_AS_ASSO, DIRECTOR_OPTS)
      )
    ).toBe('written');
    expect(await settle(service.removeMember(SCHOOL, 'target', DIRECTOR_OPTS))).toBe('written');
    expect(update).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    const created = withInsert(service);
    expect(
      await settle(
        service.addMember(
          { associationId: SCHOOL, userId: 'new', role: 'Direction', permissions: POST_AS_ASSO },
          DIRECTOR
        )
      )
    ).toBe('written');
    expect(created).toHaveBeenCalledWith(expect.objectContaining({ permissions: POST_AS_ASSO }));
  });

  it('lets it hand MANAGE_MEMBERS on: the passation needs no platform admin', async () => {
    const { service } = makeService(rows());
    expect(
      await settle(
        service.updateMemberRole(SCHOOL, 'target', undefined, MANAGE_MEMBERS, DIRECTOR_OPTS)
      )
    ).toBe('written');
  });

  it.each([
    ['MODERATE', MODERATE, INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY],
    ['VALIDATE_EVENTS', VALIDATE_EVENTS, INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY],
    ['MANAGE_ASSO', MANAGE_ASSO, INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY],
    ['MANAGE_DOCUMENTS', MANAGE_DOCUMENTS, MEMBER_FLAGS_BEYOND_GRANTER],
  ])(
    'refuses its manager granting %s, to another or to itself, when it lacks it',
    async (_n, flag, code) => {
      const { service, update } = makeService(rows());
      expect(
        await settle(service.updateMemberRole(SCHOOL, 'target', undefined, flag, DIRECTOR_OPTS))
      ).toBe(code);
      expect(
        await settle(
          service.updateMemberRole(
            SCHOOL,
            'director',
            undefined,
            MANAGE_MEMBERS | POST_AS_ASSO | flag,
            DIRECTOR_OPTS
          )
        )
      ).toBe(code);
      expect(
        await settle(
          service.addMember(
            { associationId: SCHOOL, userId: 'new', role: 'x', permissions: flag },
            DIRECTOR
          )
        )
      ).toBe(code);
      expect(update).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['MODERATE', MODERATE],
    ['VALIDATE_EVENTS', VALIDATE_EVENTS],
    ['MANAGE_ASSO', MANAGE_ASSO],
  ])(
    'keeps %s to the platform admin even when the manager holds it: grant, revoke, remove (lead, 2026-12-02)',
    async (_n, flag) => {
      const holder = {
        userId: 'director',
        associationId: SCHOOL,
        permissions: MANAGE_MEMBERS | flag,
      };
      const held = { userId: 'held', associationId: SCHOOL, permissions: flag };
      // The platform admin is SEATED with MANAGE_MEMBERS: it manages a roster as its member manager
      // (owner, 2026-12-24), which is what keeps these writes open to it.
      const { service, update, remove } = makeService([
        superAdmin,
        holder,
        held,
        { userId: 'target', associationId: SCHOOL, permissions: 0 },
        { userId: 'platform-admin', associationId: SCHOOL, permissions: MANAGE_MEMBERS },
      ]);
      expect(
        await settle(service.updateMemberRole(SCHOOL, 'target', undefined, flag, DIRECTOR_OPTS))
      ).toBe(INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY);
      expect(
        await settle(service.updateMemberRole(SCHOOL, 'held', undefined, 0, DIRECTOR_OPTS))
      ).toBe(INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY);
      expect(await settle(service.removeMember(SCHOOL, 'held', DIRECTOR_OPTS))).toBe(
        INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY
      );
      expect(update).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      // The platform admin does all three.
      expect(
        await settle(
          service.updateMemberRole(SCHOOL, 'target', undefined, flag, { granter: PLATFORM })
        )
      ).toBe('written');
      expect(await settle(service.removeMember(SCHOOL, 'held', { granter: PLATFORM }))).toBe(
        'written'
      );
    }
  );

  it('traces a non-admin write on an institution at INFO, naming the flags and no user', async () => {
    const { service } = makeService(rows());
    await settle(
      service.updateMemberRole(SCHOOL, 'target', undefined, POST_AS_ASSO, DIRECTOR_OPTS)
    );
    const lines = logSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((l: string) => l.includes('on institution'));
    expect(lines).toEqual([
      `[MEMBER-CEILING] updateMemberRole on institution ${SCHOOL}: added=POST_AS_ASSO removed=-`,
    ]);
  });

  it('refuses its manager removing a member holding a BDE-only flag', async () => {
    const { service, remove } = makeService([
      ...rows(),
      { userId: 'moderator', associationId: SCHOOL, permissions: MODERATE },
    ]);
    expect(await settle(service.removeMember(SCHOOL, 'moderator', DIRECTOR_OPTS))).toBe(
      INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY
    );
    expect(remove).not.toHaveBeenCalled();
  });

  it('refuses its last member manager leaving, or dropping the right, until it hands it on', async () => {
    const { service, update, remove } = makeService(rows());
    expect(await settle(service.leaveAssociation(SCHOOL, 'director'))).toBe(LAST_MEMBER_MANAGER);
    expect(
      await settle(
        service.updateMemberRole(SCHOOL, 'director', undefined, POST_AS_ASSO, DIRECTOR_OPTS)
      )
    ).toBe(LAST_MEMBER_MANAGER);
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('gives a BDE no hand on it: a BDE officer who is not its member grants nothing', async () => {
    const { service, update } = makeService(rows());
    expect(
      await settle(
        service.updateMemberRole(SCHOOL, 'target', undefined, POST_AS_ASSO, { granter: SUPER })
      )
    ).toBe(MEMBER_FLAGS_BEYOND_GRANTER);
    expect(update).not.toHaveBeenCalled();
  });

  it('leaves a SEATED platform administrator unrestricted, MANAGE_MEMBERS included', async () => {
    const { service } = makeService([
      ...rows(),
      { userId: 'platform-admin', associationId: SCHOOL, permissions: MANAGE_MEMBERS },
    ]);
    expect(
      await settle(
        service.updateMemberRole(SCHOOL, 'target', undefined, MANAGE_MEMBERS | MODERATE, {
          granter: PLATFORM,
        })
      )
    ).toBe('written');
  });

  it('lets a member of it leave: leaving writes no right onto anyone', async () => {
    const { service, remove } = makeService(rows());
    expect(
      await settle(
        service.removeMember(SCHOOL, 'target', {
          granter: { userId: 'target', isGlobalAdmin: false },
        })
      )
    ).toBe('written');
    expect(remove).toHaveBeenCalledTimes(1);
  });
});

describe('AssociationsService - removing a member is a revocation of everything it holds', () => {
  const treasurer = MANAGE_PAYOUT_ACCOUNT | POST_AS_ASSO;
  const rows = (): Row[] => [
    // The platform admin is SEATED as a member manager (owner, 2026-12-24): it manages this roster.
    { associationId: ASSO, userId: 'platform-admin', permissions: MANAGE_MEMBERS },
    superAdmin,
    { userId: 'sec', associationId: ASSO, permissions: MANAGE_MEMBERS },
    { userId: 'treasurer', associationId: ASSO, permissions: treasurer },
  ];

  it('refuses a member removing someone holding a flag it lacks', async () => {
    const { service, remove } = makeService(rows());
    expect(
      await settle(
        service.removeMember(ASSO, 'treasurer', {
          granter: { userId: 'sec', isGlobalAdmin: false },
        })
      )
    ).toBe(MEMBER_FLAGS_BEYOND_GRANTER);
    expect(remove).not.toHaveBeenCalled();
  });

  it('lets a super-admin remove them', async () => {
    const { service, remove } = makeService(rows());
    expect(await settle(service.removeMember(ASSO, 'treasurer', { granter: SUPER }))).toBe(
      'written'
    );
    expect(remove).toHaveBeenCalledWith({ id: undefined, permissions: treasurer });
  });

  it('lets the platform administrator remove them', async () => {
    const { service, remove } = makeService(rows());
    expect(await settle(service.removeMember(ASSO, 'treasurer', { granter: PLATFORM }))).toBe(
      'written'
    );
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('lets a member leave whatever it holds', async () => {
    const { service, remove } = makeService(rows());
    expect(
      await settle(
        service.removeMember(ASSO, 'treasurer', {
          granter: { userId: 'treasurer', isGlobalAdmin: false },
        })
      )
    ).toBe('written');
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('lets a member remove someone within its own flags', async () => {
    const { service } = makeService([
      ...rows(),
      { userId: 'plain', associationId: ASSO, permissions: 0 },
    ]);
    expect(
      await settle(
        service.removeMember(ASSO, 'plain', { granter: { userId: 'sec', isGlobalAdmin: false } })
      )
    ).toBe('written');
  });
});

describe('AssociationsService.leaveAssociation - the "Quitter" button (owner, 2026-11-03)', () => {
  it('lets an ordinary member leave, without asking anyone', async () => {
    const { service, remove } = makeService([
      { userId: 'pres', associationId: ASSO, permissions: MANAGE_MEMBERS },
      { userId: 'plain', associationId: ASSO, permissions: PROPOSE_EVENT },
    ]);
    expect(await settle(service.leaveAssociation(ASSO, 'plain'))).toBe('written');
    expect(remove).toHaveBeenCalledWith({ id: undefined, permissions: PROPOSE_EVENT });
  });

  it('lets a member of an institution leave, without asking its managers', async () => {
    const { service, remove } = makeService([
      { userId: 'staff', associationId: SCHOOL, permissions: POST_AS_ASSO },
    ]);
    expect(await settle(service.leaveAssociation(SCHOOL, 'staff'))).toBe('written');
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('refuses the last holder of MANAGE_MEMBERS, typed', async () => {
    const { service, remove } = makeService([
      { userId: 'pres', associationId: ASSO, permissions: MANAGE_MEMBERS | PROPOSE_EVENT },
      { userId: 'plain', associationId: ASSO, permissions: 0 },
    ]);
    expect(await settle(service.leaveAssociation(ASSO, 'pres'))).toBe(LAST_MEMBER_MANAGER);
    expect(remove).not.toHaveBeenCalled();
  });

  it('refuses the last holder even when it is also the BDE super-admin of the association', async () => {
    const { service, remove } = makeService([
      superAdmin,
      { userId: 'bde-admin', associationId: ASSO, permissions: MANAGE_MEMBERS },
    ]);
    expect(await settle(service.leaveAssociation(ASSO, 'bde-admin'))).toBe(LAST_MEMBER_MANAGER);
    expect(remove).not.toHaveBeenCalled();
  });

  it('acts on the caller only: a non-member leaving touches nobody', async () => {
    const { service, remove } = makeService([
      { userId: 'pres', associationId: ASSO, permissions: MANAGE_MEMBERS },
    ]);
    const outcome = await settle(service.leaveAssociation(ASSO, 'stranger'));
    expect(outcome).toBe('MEMBER_NOT_FOUND');
    expect(remove).not.toHaveBeenCalled();
  });
});

/**
 * PEER DEPOSITION AND THE PASSATION (owner, 2026-11-03): "Tout ce qui concerne une passation doit
 * pouvoir se faire sans admin plateforme. Si le secretaire veut ajouter et mettre les permissions au
 * nouveau secretaire (respectivement president, tresorier...) puis se retirer, il faut que ce soit
 * faisable." No platform admin and no BDE appear below.
 */
describe('AssociationsService - a passation needs no platform admin (owner, 2026-11-03)', () => {
  const SECRETARY = MANAGE_MEMBERS | MANAGE_FORMS | PROPOSE_EVENT;

  it('the secretary adds the new secretary with its own flags, then leaves', async () => {
    const rows: Row[] = [
      { userId: 'old-sec', associationId: ASSO, permissions: SECRETARY },
      { userId: 'pres', associationId: ASSO, permissions: PROPOSE_EVENT },
    ];
    const { service, remove } = makeService(rows);
    const memberRepo = (service as unknown as { memberRepo: object }).memberRepo;
    Object.assign(memberRepo, {
      manager: {
        transaction: (run: (m: unknown) => Promise<unknown>) =>
          run({ query: () => Promise.resolve([]), getRepository: () => memberRepo }),
        query: jest.fn(() => Promise.resolve([])),
        create: (_entity: unknown, row: unknown) => row,
        // The added row is on the roster from here on, so the leave counts it as a manager.
        save: jest.fn((row: Row) => {
          rows.push(row);
          return Promise.resolve(row);
        }),
      },
    });
    const granter = { userId: 'old-sec', isGlobalAdmin: false };
    expect(
      await settle(
        service.addMember(
          { associationId: ASSO, userId: 'new-sec', role: 'Secretaire', permissions: SECRETARY },
          granter
        )
      )
    ).toBe('written');
    expect(rows.find((r) => r.userId === 'new-sec')?.permissions).toBe(SECRETARY);
    expect(await settle(service.leaveAssociation(ASSO, 'old-sec'))).toBe('written');
    expect(remove).toHaveBeenCalledWith({ id: undefined, permissions: SECRETARY });
  });

  it('a member manager removes MANAGE_MEMBERS from the president, who is not the last holder', async () => {
    const { service, update } = makeService([
      { userId: 'sec', associationId: ASSO, permissions: MANAGE_MEMBERS | PROPOSE_EVENT },
      { userId: 'pres', associationId: ASSO, permissions: MANAGE_MEMBERS | PROPOSE_EVENT },
    ]);
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'pres', undefined, PROPOSE_EVENT, {
          granter: { userId: 'sec', isGlobalAdmin: false },
        })
      )
    ).toBe('written');
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe('the last member manager is typed on every path, and a leaver never bypasses it', () => {
  it('refuses demoting the last holder of MANAGE_MEMBERS with the same typed code', async () => {
    const { service, update } = makeService([
      { userId: 'pres', associationId: ASSO, permissions: MANAGE_MEMBERS | PROPOSE_EVENT },
    ]);
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'pres', undefined, PROPOSE_EVENT, {
          granter: { userId: 'pres', isGlobalAdmin: false },
        })
      )
    ).toBe(LAST_MEMBER_MANAGER);
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses a BDE-validating last manager leaving through DELETE :id/members/<own id>', async () => {
    const { service, remove } = makeService([
      { userId: 'pres', associationId: ASSO, permissions: MANAGE_MEMBERS },
    ]);
    // The route's BDE test answers yes: the caller validates this association's events as a BDE.
    jest.spyOn(service, 'holdsBdeFlagOver').mockResolvedValue(true);
    const controller = new AssociationsController(
      service,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      testGridService()
    );
    expect(await settle(controller.removeMember(ASSO, 'pres', 'pres', undefined))).toBe(
      LAST_MEMBER_MANAGER
    );
    expect(remove).not.toHaveBeenCalled();
  });

  it('still lets that BDE remove SOMEONE ELSE who is the last manager', async () => {
    const { service, remove } = makeService([
      { userId: 'pres', associationId: ASSO, permissions: MANAGE_MEMBERS },
      { ...superAdmin },
    ]);
    expect(
      await settle(service.removeMember(ASSO, 'pres', { granter: SUPER, bypassLastAdmin: true }))
    ).toBe('written');
    expect(remove).toHaveBeenCalledTimes(1);
  });
});

describe('the passation, with the rights that matter most (owner, 2026-11-03)', () => {
  const PRESIDENT =
    MANAGE_MEMBERS | POST_AS_ASSO | MANAGE_PAYOUT_ACCOUNT | MANAGE_PRODUCTS | PROPOSE_EVENT;

  it('a president hands its whole mask - payout, products, speaking as the association - then leaves', async () => {
    const rows: Row[] = [{ userId: 'old-pres', associationId: ASSO, permissions: PRESIDENT }];
    const { service, remove } = makeService(rows);
    const memberRepo = (service as unknown as { memberRepo: object }).memberRepo;
    Object.assign(memberRepo, {
      manager: {
        transaction: (run: (m: unknown) => Promise<unknown>) =>
          run({ query: () => Promise.resolve([]), getRepository: () => memberRepo }),
        query: jest.fn(() => Promise.resolve([])),
        create: (_entity: unknown, row: unknown) => row,
        save: jest.fn((row: Row) => {
          rows.push(row);
          return Promise.resolve(row);
        }),
      },
    });
    expect(
      await settle(
        service.addMember(
          { associationId: ASSO, userId: 'new-pres', role: 'President', permissions: PRESIDENT },
          { userId: 'old-pres', isGlobalAdmin: false }
        )
      )
    ).toBe('written');
    expect(await settle(service.leaveAssociation(ASSO, 'old-pres'))).toBe('written');
    expect(remove).toHaveBeenCalledWith({ id: undefined, permissions: PRESIDENT });
  });

  it('a successor already a member is promoted through the roster editor, then the old one leaves', async () => {
    const rows: Row[] = [
      { userId: 'old-pres', associationId: ASSO, permissions: PRESIDENT },
      { userId: 'member', associationId: ASSO, permissions: PROPOSE_EVENT },
    ];
    const { service, update } = makeService(rows);
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'member', 'President', PRESIDENT, {
          granter: { userId: 'old-pres', isGlobalAdmin: false },
        })
      )
    ).toBe('written');
    expect(update).toHaveBeenCalledWith(
      { id: undefined, permissions: PROPOSE_EVENT },
      { role: 'President', permissions: PRESIDENT }
    );
    // The mock does not apply the update; the roster now holds two managers, as it would.
    rows[1].permissions = PRESIDENT;
    expect(await settle(service.leaveAssociation(ASSO, 'old-pres'))).toBe('written');
  });
});

/**
 * EDIT_PROFILE (bit 12, #2964) takes part in the ceiling like every other flag: a member manager
 * grants or revokes it only when it holds it - a MANAGE_MEMBERS holder cannot hand itself the
 * profile.
 */
describe('the ceiling covers EDIT_PROFILE', () => {
  const EDIT_PROFILE = AssociationPermissionFlag.EDIT_PROFILE;
  const standing = (ownPermissions: number) => ({
    isGlobalAdmin: false,
    isSuperAdminOf: false,
    ownPermissions,
  });

  it('refuses granting or revoking it to a manager who does not hold it', () => {
    const ceiling = grantCeiling(standing(MANAGE_MEMBERS));
    expect(flagsBeyondCeiling(ceiling, MANAGE_MEMBERS, MANAGE_MEMBERS | EDIT_PROFILE)).toBe(
      EDIT_PROFILE
    );
    expect(flagsBeyondCeiling(ceiling, EDIT_PROFILE, 0)).toBe(EDIT_PROFILE);
  });

  it('lets a manager who holds it grant it', () => {
    const ceiling = grantCeiling(standing(MANAGE_MEMBERS | EDIT_PROFILE));
    expect(flagsBeyondCeiling(ceiling, 0, EDIT_PROFILE)).toBe(0);
    expect(ALL_PERMISSION_FLAGS & EDIT_PROFILE).toBe(EDIT_PROFILE);
  });
});

describe('removeMember - a membership that ended asks the Lydia cashiers to settle their debt', () => {
  const rows = (): Row[] => [
    // The platform admin is SEATED as a member manager (owner, 2026-12-24): it manages this roster.
    { associationId: ASSO, userId: 'platform-admin', permissions: MANAGE_MEMBERS },
    { associationId: ASSO, userId: 'pres', permissions: MANAGE_MEMBERS },
    { associationId: ASSO, userId: 'sec', permissions: MANAGE_MEMBERS },
    { associationId: ASSO, userId: 'plain', permissions: 0 },
  ];

  it('a member who leaves, or is removed: the departure is asked once the delete committed', async () => {
    const { service, departures } = makeService(rows());
    await service.leaveAssociation(ASSO, 'plain');
    expect(departures.settleDepartures).toHaveBeenCalledWith(ASSO, 'departure', 'plain');
    departures.settleDepartures.mockClear();
    await service.removeMember(ASSO, 'sec', { granter: PLATFORM });
    expect(departures.settleDepartures).toHaveBeenCalledWith(ASSO, 'departure', 'sec');
  });

  it('a released cashier claim asks again (claim-released): a departure that met it busy is owed now', () => {
    const { service, departures } = makeService(rows());
    service.afterCashierClaimReleased(ASSO);
    expect(departures.settleDepartures).toHaveBeenCalledWith(ASSO, 'claim-released', undefined);
  });

  it('a refused removal asks nothing: the membership still stands', async () => {
    const { service, departures } = makeService(rows());
    await expect(
      service.removeMember(ASSO, 'nobody', { granter: PLATFORM })
    ).rejects.toBeInstanceOf(HttpException);
    expect(departures.settleDepartures).not.toHaveBeenCalled();
  });

  it('the Lydia side failing never fails the removal: the membership is gone, the debt stays in the rows', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, remove, departures } = makeService(rows());
    departures.settleDepartures.mockRejectedValue(new Error('lost'));
    await expect(service.leaveAssociation(ASSO, 'plain')).resolves.toEqual({ ok: true });
    expect(remove).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(String(error.mock.calls)).toContain('the debt stays owed');
    error.mockRestore();
  });

  it('an unregistered port is a wiring defect said at ERROR, never a refused removal', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service } = makeService(rows(), { departures: false });
    await expect(service.leaveAssociation(ASSO, 'plain')).resolves.toEqual({ ok: true });
    expect(String(error.mock.calls)).toContain('departure removals are not registered');
    error.mockRestore();
  });
});

describe('removeMember - a Lydia Responsable hands the role over before leaving (owner, 2026-11-19)', () => {
  const rows = (): Row[] => [
    // The platform admin is SEATED as a member manager (owner, 2026-12-24): it manages this roster.
    { associationId: ASSO, userId: 'platform-admin', permissions: MANAGE_MEMBERS },
    { associationId: ASSO, userId: 'pres', permissions: MANAGE_MEMBERS },
    { associationId: ASSO, userId: 'sec', permissions: MANAGE_MEMBERS },
    { associationId: ASSO, userId: 'plain', permissions: 0 },
  ];
  /** The service with the hand-over gate `on`, and `pres` holding the live Responsable row. */
  function withResponsable(on: boolean) {
    const made = makeService(rows());
    const query = jest.fn((sql: string, params: unknown[]) =>
      Promise.resolve(
        sql.includes('lydia_cashiers') && (params as string[])[1] === 'pres'
          ? [{ '?column?': 1 }]
          : []
      )
    );
    Object.assign(made.memberRepo.manager, { query });
    jest.spyOn(made.service, 'responsableHandoverEnabled').mockReturnValue(on);
    return { ...made, query };
  }

  it('gate on: the Responsable leaving is the typed 409, the membership kept and no debt asked', async () => {
    const { service, remove, departures } = withResponsable(true);
    expect(await settle(service.leaveAssociation(ASSO, 'pres'))).toBe(
      LYDIA_RESPONSABLE_MUST_HAND_OVER
    );
    expect(remove).not.toHaveBeenCalled();
    expect(departures.settleDepartures).not.toHaveBeenCalled();
  });

  it('gate on: removed by another manager, or by the platform admin without the typed confirmation - refused', async () => {
    const { service, remove } = withResponsable(true);
    expect(
      await settle(
        service.removeMember(ASSO, 'pres', { granter: { userId: 'sec', isGlobalAdmin: false } })
      )
    ).toBe(LYDIA_RESPONSABLE_MUST_HAND_OVER);
    expect(await settle(service.removeMember(ASSO, 'pres', { granter: PLATFORM }))).toBe(
      LYDIA_RESPONSABLE_MUST_HAND_OVER
    );
    expect(remove).not.toHaveBeenCalled();
  });

  it("gate on: the predicate is the hand-over's - a CONFIRMED row of the MANAGED Business only", async () => {
    const { service, query } = withResponsable(true);
    await settle(service.leaveAssociation(ASSO, 'pres'));
    const sql = String(query.mock.calls[0]?.[0]);
    expect(sql).toContain('"confirmedAt" IS NOT NULL');
    expect(sql).toContain('"enrolledVendorToken"');
    expect(sql).toContain('"lydiaAccountId"');
  });

  it('gate on: a platform admin who confirmed by typing removes the Responsable, said at ERROR (owner, 2026-11-20)', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, remove, departures } = withResponsable(true);
    expect(
      await settle(
        service.removeMember(ASSO, 'pres', {
          granter: PLATFORM,
          lydiaResponsableAcknowledged: true,
        })
      )
    ).toBe('written');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls)).toContain('keeps every right at Lydia');
    // The departure still settles what it owes (the other number), and says the current one stays.
    expect(departures.settleDepartures).toHaveBeenCalledWith(ASSO, 'departure', 'pres');
    error.mockRestore();
  });

  it('gate on: the acknowledgement counts for a platform admin only - a manager sending it is refused', async () => {
    const { service, remove } = withResponsable(true);
    expect(
      await settle(
        service.removeMember(ASSO, 'pres', {
          granter: { userId: 'sec', isGlobalAdmin: false },
          lydiaResponsableAcknowledged: true,
        })
      )
    ).toBe(LYDIA_RESPONSABLE_MUST_HAND_OVER);
    expect(remove).not.toHaveBeenCalled();
  });

  it('gate on: a member who is not the Responsable leaves freely', async () => {
    const { service, remove } = withResponsable(true);
    expect(await settle(service.leaveAssociation(ASSO, 'plain'))).toBe('written');
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('gate off (shipped): the earlier behaviour - the Responsable may leave, nothing read', async () => {
    const { service, remove, query } = withResponsable(false);
    expect(await settle(service.leaveAssociation(ASSO, 'pres'))).toBe('written');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(query).not.toHaveBeenCalled();
  });
});

/**
 * OWNER, 2026-12-24: a platform admin does not manage an association's roster without being one of
 * its members. Without a seat it may SEAT ITSELF (add or raise its own row) and RECOVER an
 * association with no member manager; anything else asks it to seat itself with MANAGE_MEMBERS
 * first. Every platform admin member write leaves one audit line.
 */
describe('AssociationsService - a platform admin and the roster (2026-12-24)', () => {
  const ELEVATION = 'PLATFORM_ADMIN_ELEVATION_REQUIRED';
  const managed: Row[] = [
    { userId: 'sec', associationId: ASSO, permissions: MANAGE_MEMBERS },
    { userId: 'target', associationId: ASSO, permissions: 0 },
  ];
  const memberAudit = () =>
    logSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((l: string) => l.includes('[MEMBER-AUDIT]'));

  it('refuses an unseated admin changing ANOTHER member of a managed association, and removing one', async () => {
    const { service, update, remove } = makeService(managed);
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'target', undefined, POST_AS_ASSO, { granter: PLATFORM })
      )
    ).toBe(ELEVATION);
    expect(await settle(service.removeMember(ASSO, 'target', { granter: PLATFORM }))).toBe(
      ELEVATION
    );
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('an admin who is ALSO the parent BDE super-admin (viaBde) manages the child like a plain BDE super-admin', async () => {
    const { service, update, remove } = makeService(managed);
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'target', undefined, POST_AS_ASSO, {
          granter: PLATFORM,
          viaBde: true,
        })
      )
    ).toBe('written');
    expect(
      await settle(service.removeMember(ASSO, 'target', { granter: PLATFORM, viaBde: true }))
    ).toBe('written');
    expect(update).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('journals the admin LEAVING its own seat like any platform-admin member write', async () => {
    const { service } = makeService([
      ...managed,
      { userId: 'platform-admin', associationId: ASSO, permissions: MANAGE_FORMS },
    ]);
    expect(await settle(service.leaveAssociation(ASSO, 'platform-admin', true))).toBe('written');
    const lines = memberAudit();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('platform admin leaveAssociation');
    expect(lines[0]).toContain('self=true');
    expect(lines[0]).toContain('removed=MANAGE_FORMS');
  });

  it('allows the admin once seated as a member manager (elevation), and journals it', async () => {
    const { service, update } = makeService([
      ...managed,
      { userId: 'platform-admin', associationId: ASSO, permissions: MANAGE_MEMBERS },
    ]);
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'target', undefined, POST_AS_ASSO, { granter: PLATFORM })
      )
    ).toBe('written');
    expect(update).toHaveBeenCalledTimes(1);
    expect(memberAudit()).toEqual([expect.stringContaining('target=target')]);
  });

  it('lets an unseated admin raise ITS OWN row (self-seat) and journals it as self', async () => {
    const { service, update } = makeService([
      ...managed,
      { userId: 'platform-admin', associationId: ASSO, permissions: 0 },
    ]);
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'platform-admin', undefined, MANAGE_FORMS, {
          granter: PLATFORM,
        })
      )
    ).toBe('written');
    expect(update).toHaveBeenCalledTimes(1);
    const lines = memberAudit();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('self=true');
    expect(lines[0]).toContain('added=MANAGE_FORMS');
    expect(lines[0]).toContain(ASSO);
  });

  it('reads the zero-holder count INSIDE the member lock, never before it', async () => {
    const { service, memberRepo } = makeService([
      { userId: 'target', associationId: ASSO, permissions: 0 },
    ]);
    const repo = memberRepo as unknown as {
      manager: { transaction: (run: (m: unknown) => Promise<unknown>) => Promise<unknown> };
      createQueryBuilder: (...a: unknown[]) => unknown;
    };
    let inLock = false;
    const countedInLock: boolean[] = [];
    const transaction = repo.manager.transaction.bind(repo.manager);
    repo.manager.transaction = (run) =>
      transaction(async (m) => {
        inLock = true;
        try {
          return await run(m);
        } finally {
          inLock = false;
        }
      });
    const createQueryBuilder = repo.createQueryBuilder.bind(repo);
    repo.createQueryBuilder = (...a: unknown[]) => {
      countedInLock.push(inLock);
      return createQueryBuilder(...a);
    };
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'target', undefined, MANAGE_MEMBERS, { granter: PLATFORM })
      )
    ).toBe('written');
    // At least one count was made, and every one of them ran inside the lock's callback.
    expect(countedInLock.length).toBeGreaterThan(0);
    expect(countedInLock.every(Boolean)).toBe(true);
  });

  it('lets an unseated admin recover an association with NO member manager', async () => {
    const { service, update } = makeService([
      { userId: 'target', associationId: ASSO, permissions: 0 },
    ]);
    expect(
      await settle(
        service.updateMemberRole(ASSO, 'target', undefined, MANAGE_MEMBERS, { granter: PLATFORM })
      )
    ).toBe('written');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('journals the admin SEATING ITSELF through addMember (self=true, flags named)', async () => {
    const { service } = makeService(managed);
    const created = jest.fn((row: unknown) => row);
    Object.assign((service as unknown as { memberRepo: object }).memberRepo, {
      manager: {
        query: jest.fn(() => Promise.resolve([])),
        create: (_entity: unknown, row: unknown) => created(row),
        save: jest.fn((row: unknown) => Promise.resolve(row)),
      },
    });
    const qb = { select: () => qb, where: () => qb, getRawOne: () => Promise.resolve({ max: 0 }) };
    Object.assign((service as unknown as { memberRepo: object }).memberRepo, {
      createQueryBuilder: () => qb,
    });
    const outcome = await settle(
      service.addMember(
        {
          associationId: ASSO,
          userId: 'platform-admin',
          role: 'Membre',
          permissions: POST_AS_ASSO | MANAGE_FORMS,
        },
        PLATFORM
      )
    );
    expect(outcome).toBe('written');
    const lines = memberAudit();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('platform admin addMember');
    expect(lines[0]).toContain('self=true');
    expect(lines[0]).toContain('added=POST_AS_ASSO|MANAGE_FORMS');
  });

  it('writes no member audit line for anyone who is not a platform admin', async () => {
    const { service } = makeService([
      { userId: 'sec', associationId: ASSO, permissions: MANAGE_MEMBERS | MANAGE_FORMS },
      { userId: 'target', associationId: ASSO, permissions: 0 },
    ]);
    await settle(
      service.updateMemberRole(ASSO, 'target', undefined, MANAGE_FORMS, {
        granter: { userId: 'sec', isGlobalAdmin: false },
      })
    );
    expect(memberAudit()).toEqual([]);
  });
});
