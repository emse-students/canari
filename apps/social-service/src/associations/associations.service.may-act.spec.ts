import { Logger } from '@nestjs/common';
import { AssociationsService } from './associations.service';
import {
  ASSOCIATIONS_UNDER_BDE_FLAG_SQL,
  HOLDS_BDE_FLAG_OVER_SQL,
  PLATFORM_ADMINS_SQL,
} from '../spaces/bde';
import { eventHasUnmanagedSliceQuery, eventSliceHoldersSql } from '../spaces/event-slices';
import {
  AssociationPermissionFlag,
  SUPER_ADMIN_EXCLUDED_FLAGS,
} from './entities/association-member.entity';

/**
 * `mayAct` is THE association permission predicate, so the three tiers it folds in are tested
 * against the real implementation rather than a mock: the platform administrator, the
 * cross-association super-admin, and the association's own bitmask.
 *
 * Every call site was measured on 2026-08-26 and there were four different spellings of this
 * question; two forgot the super-admin entirely. See `docs/wiki/permissions.md`.
 */
interface Row {
  userId: string;
  associationId: string;
  permissions: number;
  /**
   * When this row's association is the BDE of a space: the associations whose rules reach that
   * space, i.e. the ones it GOVERNS (WP6c step 2). The SQL that computes this from `spaces` and
   * `association_audiences` is proven against PostgreSQL in `bde.integration.spec.ts`; here it is
   * given, so these tests are about how `mayAct` folds the tiers.
   */
  governs?: string[];
}

function makeService(rows: Row[], kinds: Record<string, string> = {}) {
  /** The entity's kind, read only for a flag some kind excludes (`TYPE_EXCLUDED_FLAGS`). */
  const kindOf = (id: string) => ({ id, type: kinds[id] ?? 'association' });
  const assoRepo = {
    findOne: jest.fn(({ where: { id } }: { where: { id: string } }) => Promise.resolve(kindOf(id))),
    find: jest.fn(({ where: { id } }: { where: { id: { value: string[] } } }) =>
      Promise.resolve(id.value.map(kindOf))
    ),
  };
  /** The two scoped BDE queries `mayAct` / `mayActOnAny` reach, answered from the seeded rows. */
  const query = jest.fn((sql: string, params: unknown[]) => {
    if (sql === HOLDS_BDE_FLAG_OVER_SQL) {
      const [userId, associationId, flag] = params as [string, string, number];
      const holds = rows.some(
        (r) =>
          r.userId === userId &&
          (r.governs ?? []).includes(associationId) &&
          (r.permissions & flag) !== 0
      );
      return Promise.resolve([{ holds }]);
    }
    if (sql === ASSOCIATIONS_UNDER_BDE_FLAG_SQL) {
      const [userId, flag] = params as [string, number];
      const ids = new Set(
        rows
          .filter((r) => r.userId === userId && (r.permissions & flag) !== 0)
          .flatMap((r) => r.governs ?? [])
      );
      return Promise.resolve([...ids].map((id) => ({ id })));
    }
    return Promise.reject(new Error(`unexpected query: ${sql}`));
  });
  const createQueryBuilder = jest.fn();

  const memberRepo = {
    findOne: jest.fn(({ where }: { where: { associationId: string; userId: string } }) =>
      Promise.resolve(
        rows.find((r) => r.userId === where.userId && r.associationId === where.associationId) ??
          null
      )
    ),
    /**
     * `mayActOnAny`'s batch read. TypeORM hands the ids over as an `In(...)` operator, so the
     * seeded rows are filtered against its `value`, exactly as the driver would.
     */
    find: jest.fn(({ where }: { where: { userId: string; associationId: { value: string[] } } }) =>
      Promise.resolve(
        rows.filter(
          (r) => r.userId === where.userId && where.associationId.value.includes(r.associationId)
        )
      )
    ),
    createQueryBuilder,
    query,
  };

  // POSITIONAL, AND FOURTEEN LONG - so a constructor change silently shifts every argument after
  // the one it touched. The comments are the guard: keep them aligned with the parameter list in
  // `associations.service.ts`, and change them in the same commit that changes it.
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
  return { service, memberRepo, assoRepo };
}

const {
  MANAGE_MEMBERS,
  MANAGE_ASSO,
  MANAGE_FORMS,
  MANAGE_PAYOUT_ACCOUNT,
  MANAGE_PRODUCTS,
  POST_AS_ASSO,
} = AssociationPermissionFlag;

describe('AssociationsService.mayAct', () => {
  // OWNER, 2026-12-24: the platform administrator does not act inside an association without being
  // one of its members. `isGlobalAdmin` alone grants nothing; only a PLATFORM ACT passes it.
  it('REFUSES a platform administrator a right they hold in no association (elevation required)', async () => {
    const { service } = makeService([]);
    await expect(
      service.mayAct('admin', 'asso1', MANAGE_MEMBERS, { isGlobalAdmin: true })
    ).resolves.toBe(false);
  });

  it('allows the same administrator once seated with the flag, and not with another flag', async () => {
    const { service } = makeService([
      { userId: 'admin', associationId: 'asso1', permissions: MANAGE_MEMBERS },
    ]);
    await expect(
      service.mayAct('admin', 'asso1', MANAGE_MEMBERS, { isGlobalAdmin: true })
    ).resolves.toBe(true);
    await expect(
      service.mayAct('admin', 'asso1', MANAGE_PRODUCTS, { isGlobalAdmin: true })
    ).resolves.toBe(false);
  });

  it('grants a platform administrator a PLATFORM ACT without a seat (what they keep)', async () => {
    const { service } = makeService([]);
    await expect(
      service.mayAct('admin', 'asso1', MANAGE_MEMBERS, { isGlobalAdmin: true, platformAct: true })
    ).resolves.toBe(true);
  });

  it('a platformAct from a caller who is not a platform administrator grants nothing', async () => {
    const { service } = makeService([]);
    await expect(
      service.mayAct('u1', 'asso1', MANAGE_MEMBERS, { platformAct: true })
    ).resolves.toBe(false);
  });

  it('does not consult the member table for a platform act', async () => {
    const { service, memberRepo } = makeService([]);
    await service.mayAct('admin', 'asso1', MANAGE_MEMBERS, {
      isGlobalAdmin: true,
      platformAct: true,
    });
    expect(memberRepo.findOne).not.toHaveBeenCalled();
    expect(memberRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(memberRepo.query).not.toHaveBeenCalled();
  });

  it('refuses a stranger to the association', async () => {
    const { service } = makeService([]);
    await expect(service.mayAct('nobody', 'asso1', MANAGE_MEMBERS)).resolves.toBe(false);
  });

  it('grants a member holding the flag', async () => {
    const { service } = makeService([
      { userId: 'u1', associationId: 'asso1', permissions: MANAGE_MEMBERS },
    ]);
    await expect(service.mayAct('u1', 'asso1', MANAGE_MEMBERS)).resolves.toBe(true);
  });

  it('refuses a member holding a different flag', async () => {
    const { service } = makeService([
      { userId: 'u1', associationId: 'asso1', permissions: MANAGE_FORMS },
    ]);
    await expect(service.mayAct('u1', 'asso1', MANAGE_MEMBERS)).resolves.toBe(false);
  });

  it('grants a BDE super-admin on an association they are not a member of', async () => {
    const { service } = makeService([
      {
        userId: 'bde',
        associationId: 'bde-asso',
        permissions: MANAGE_ASSO,
        governs: ['asso1', 'a', 'b'],
      },
    ]);
    await expect(service.mayAct('bde', 'asso1', MANAGE_MEMBERS)).resolves.toBe(true);
  });

  // EDIT_PROFILE (2026-11-02) is administration like the MANAGE_MEMBERS it was split from, so the
  // super-admin tier keeps editing the profiles of the associations it governs.
  it('grants a BDE super-admin EDIT_PROFILE on an association it governs', async () => {
    const { service } = makeService([
      { userId: 'bde', associationId: 'bde-asso', permissions: MANAGE_ASSO, governs: ['asso1'] },
    ]);
    await expect(
      service.mayAct('bde', 'asso1', AssociationPermissionFlag.EDIT_PROFILE)
    ).resolves.toBe(true);
  });

  // WP6c step 2: MANAGE_ASSO reaches the associations the BDE's space governs, and no others.
  it('refuses a BDE super-admin of ANOTHER space', async () => {
    const { service } = makeService([
      { userId: 'bde', associationId: 'bde-gardanne', permissions: MANAGE_ASSO, governs: ['ga1'] },
    ]);
    await expect(service.mayAct('bde', 'asso1', MANAGE_MEMBERS)).resolves.toBe(false);
    await expect(service.mayAct('bde', 'ga1', MANAGE_MEMBERS)).resolves.toBe(true);
  });

  it('does not grant MANAGE_ASSO outside a BDE association', async () => {
    const { service } = makeService([
      { userId: 'u1', associationId: 'club', permissions: MANAGE_ASSO },
    ]);
    await expect(service.mayAct('u1', 'asso1', MANAGE_MEMBERS)).resolves.toBe(false);
  });

  // The exclusion set is DATA with a reason, not an omission at a call site: a super-admin
  // administers an association, and neither its bank account nor its voice is administration.
  it.each([
    ['MANAGE_PAYOUT_ACCOUNT', MANAGE_PAYOUT_ACCOUNT],
    ['POST_AS_ASSO', POST_AS_ASSO],
  ])('withholds %s from a BDE super-admin', async (_name, flag) => {
    const { service } = makeService([
      {
        userId: 'bde',
        associationId: 'bde-asso',
        permissions: MANAGE_ASSO,
        governs: ['asso1', 'a', 'b'],
      },
    ]);
    await expect(service.mayAct('bde', 'asso1', flag)).resolves.toBe(false);
  });

  it('still grants an excluded flag to the association own member holding it', async () => {
    const { service } = makeService([
      { userId: 'u1', associationId: 'asso1', permissions: MANAGE_PAYOUT_ACCOUNT },
    ]);
    await expect(service.mayAct('u1', 'asso1', MANAGE_PAYOUT_ACCOUNT)).resolves.toBe(true);
  });

  it('grants an excluded flag to the platform administrator only as a platform act (Lydia)', async () => {
    const { service } = makeService([]);
    await expect(
      service.mayAct('admin', 'asso1', MANAGE_PAYOUT_ACCOUNT, { isGlobalAdmin: true })
    ).resolves.toBe(false);
    await expect(
      service.mayAct('admin', 'asso1', MANAGE_PAYOUT_ACCOUNT, {
        isGlobalAdmin: true,
        platformAct: true,
      })
    ).resolves.toBe(true);
  });

  // Owner, 2026-11-02: the KIND sits above every tier. A list collects only through a delegate, so
  // nobody - its own member, a BDE, the platform administrator - holds its payout account; it keeps
  // its shop. An institution collects nothing: neither.
  it('holds a list payout account for NOBODY, the platform administrator included', async () => {
    const { service } = makeService(
      [
        {
          userId: 'u1',
          associationId: 'list1',
          permissions: MANAGE_PAYOUT_ACCOUNT | MANAGE_PRODUCTS,
        },
      ],
      { list1: 'list' }
    );
    await expect(service.mayAct('u1', 'list1', MANAGE_PAYOUT_ACCOUNT)).resolves.toBe(false);
    await expect(
      service.mayAct('admin', 'list1', MANAGE_PAYOUT_ACCOUNT, {
        isGlobalAdmin: true,
        platformAct: true,
      })
    ).resolves.toBe(false);
    await expect(service.mayAct('u1', 'list1', MANAGE_PRODUCTS)).resolves.toBe(true);
  });

  it('holds an institution shop for nobody', async () => {
    const { service } = makeService([], { inst1: 'institution' });
    await expect(
      service.mayAct('admin', 'inst1', MANAGE_PRODUCTS, { isGlobalAdmin: true, platformAct: true })
    ).resolves.toBe(false);
  });

  it('withoutGoverningBde drops the BDE tier and keeps the own member', async () => {
    const { service } = makeService([
      { userId: 'bde', associationId: 'bde-asso', permissions: MANAGE_ASSO, governs: ['asso1'] },
      { userId: 'u1', associationId: 'asso1', permissions: MANAGE_PRODUCTS },
    ]);
    await expect(service.mayAct('bde', 'asso1', MANAGE_PRODUCTS)).resolves.toBe(true);
    await expect(
      service.mayAct('bde', 'asso1', MANAGE_PRODUCTS, { withoutGoverningBde: true })
    ).resolves.toBe(false);
    await expect(
      service.mayAct('u1', 'asso1', MANAGE_PRODUCTS, { withoutGoverningBde: true })
    ).resolves.toBe(true);
  });

  it('keeps the exclusion set to the two flags that are not administration', () => {
    expect(SUPER_ADMIN_EXCLUDED_FLAGS).toBe(MANAGE_PAYOUT_ACCOUNT | POST_AS_ASSO);
  });
});

/**
 * The batch form. It must answer exactly what `mayAct` answers, one association at a time - the
 * feed asks it for a page of a dozen associations and draws an edit control from the result, so a
 * divergence here is a control shown where the write is refused.
 */
describe('AssociationsService.mayActOnAny', () => {
  it('returns every id for a PLATFORM ACT of a platform administrator, with no query at all', async () => {
    const { service, memberRepo } = makeService([]);
    await expect(
      service.mayActOnAny('admin', ['a', 'b'], POST_AS_ASSO, {
        isGlobalAdmin: true,
        platformAct: true,
      })
    ).resolves.toEqual(new Set(['a', 'b']));
    expect(memberRepo.find).not.toHaveBeenCalled();
  });

  it('returns only the seats of a platform administrator otherwise (owner, 2026-12-24)', async () => {
    const { service } = makeService([
      { userId: 'admin', associationId: 'a', permissions: POST_AS_ASSO },
    ]);
    await expect(
      service.mayActOnAny('admin', ['a', 'b'], POST_AS_ASSO, { isGlobalAdmin: true })
    ).resolves.toEqual(new Set(['a']));
  });

  it('returns only the associations where the member holds the flag', async () => {
    const { service } = makeService([
      { userId: 'u1', associationId: 'a', permissions: POST_AS_ASSO },
      { userId: 'u1', associationId: 'b', permissions: MANAGE_FORMS },
    ]);
    await expect(service.mayActOnAny('u1', ['a', 'b', 'c'], POST_AS_ASSO)).resolves.toEqual(
      new Set(['a'])
    );
  });

  it('grants nothing to an anonymous reader', async () => {
    const { service, memberRepo } = makeService([
      { userId: 'u1', associationId: 'a', permissions: POST_AS_ASSO },
    ]);
    await expect(service.mayActOnAny(undefined, ['a'], POST_AS_ASSO)).resolves.toEqual(new Set());
    expect(memberRepo.find).not.toHaveBeenCalled();
  });

  it('drops the associations whose KIND excludes the flag, for the platform administrator too', async () => {
    const { service } = makeService([], { list1: 'list', inst1: 'institution' });
    await expect(
      service.mayActOnAny('admin', ['a', 'list1', 'inst1'], MANAGE_PAYOUT_ACCOUNT, {
        isGlobalAdmin: true,
        platformAct: true,
      })
    ).resolves.toEqual(new Set(['a']));
    await expect(
      service.mayActOnAny('admin', ['a', 'list1', 'inst1'], MANAGE_PRODUCTS, {
        isGlobalAdmin: true,
        platformAct: true,
      })
    ).resolves.toEqual(new Set(['a', 'list1']));
  });

  it('queries nothing when there is no association to judge', async () => {
    const { service, memberRepo } = makeService([]);
    await expect(service.mayActOnAny('u1', [], POST_AS_ASSO)).resolves.toEqual(new Set());
    expect(memberRepo.find).not.toHaveBeenCalled();
  });

  it('grants every id to a BDE super-admin for a flag they inherit', async () => {
    const { service } = makeService([
      {
        userId: 'bde',
        associationId: 'bde-asso',
        permissions: MANAGE_ASSO,
        governs: ['asso1', 'a', 'b'],
      },
    ]);
    await expect(service.mayActOnAny('bde', ['a', 'b'], MANAGE_MEMBERS)).resolves.toEqual(
      new Set(['a', 'b'])
    );
  });

  it('grants a BDE super-admin only the ids its space governs, plus its own memberships', async () => {
    const { service } = makeService([
      { userId: 'bde', associationId: 'bde-asso', permissions: MANAGE_ASSO, governs: ['a'] },
      { userId: 'bde', associationId: 'c', permissions: MANAGE_MEMBERS },
    ]);
    await expect(service.mayActOnAny('bde', ['a', 'b', 'c'], MANAGE_MEMBERS)).resolves.toEqual(
      new Set(['a', 'c'])
    );
  });

  // The half that matters for posts: speaking in an association's name is not administration, so
  // the BDE tier is judged on its own bitmask here like anybody else.
  it('withholds POST_AS_ASSO from a BDE super-admin, as `mayAct` does', async () => {
    const { service } = makeService([
      {
        userId: 'bde',
        associationId: 'bde-asso',
        permissions: MANAGE_ASSO,
        governs: ['asso1', 'a', 'b'],
      },
    ]);
    await expect(service.mayActOnAny('bde', ['a', 'b'], POST_AS_ASSO)).resolves.toEqual(new Set());
  });

  it('agrees with `mayAct` on each id it was given', async () => {
    const rows = [
      { userId: 'u1', associationId: 'a', permissions: POST_AS_ASSO },
      { userId: 'u1', associationId: 'b', permissions: MANAGE_FORMS },
    ];
    const ids = ['a', 'b', 'c'];
    const { service } = makeService(rows);
    const batch = await service.mayActOnAny('u1', ids, POST_AS_ASSO);
    for (const id of ids) {
      expect(batch.has(id)).toBe(await service.mayAct('u1', id, POST_AS_ASSO));
    }
  });
});

/**
 * WP6c step 2: the event verdict and the proposal notification read the BDE governing the EVENT'S
 * association. Which BDE that is, is SQL proven in `spaces/bde.integration.spec.ts`; these pin that
 * the service asks it about the right association and hands its answer through untouched.
 */
describe('AssociationsService scoped event governance', () => {
  function makeGovernanceService(opts: {
    holds?: boolean;
    holders?: string[];
    /** Whether an active event manager holds the proposing association's events. */
    managed?: boolean;
    admins?: string[];
  }) {
    // WP-E: the right and the holders are read from the event's own slices, by the event id.
    const query = jest.fn((sql: string, params?: unknown[]) =>
      Promise.resolve(
        sql.includes('FROM association_calendar_events mv_ev')
          ? params?.[1] === 'missing'
            ? []
            : [{ holds: opts.holds ?? false }]
          : sql === eventHasUnmanagedSliceQuery(true)
            ? [{ unmanaged: !(opts.managed ?? true) }]
            : sql === PLATFORM_ADMINS_SQL
              ? (opts.admins ?? []).map((userId) => ({ userId }))
              : (opts.holders ?? []).map((userId) => ({ userId }))
      )
    );
    const calendarRepo = {
      findOne: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(where.id === 'ev1' ? { id: 'ev1', associationId: 'owner-asso' } : null)
      ),
    };
    const notifications = { createNotifications: jest.fn(() => Promise.resolve(1)) };
    const service = new AssociationsService(
      undefined as never, // assoRepo
      { query } as never, // memberRepo
      calendarRepo as never, // calendarRepo
      undefined as never, // coOwnerRepo
      undefined as never, // docRepo
      undefined as never, // reviewerGrantRepo
      undefined as never, // postRepo
      undefined as never, // formRepo
      undefined as never, // productRepo
      undefined as never, // redis
      undefined as never, // httpService
      notifications as never, // notifications
      undefined as never, // userTagService
      { enabled: () => false, tell: async () => 0 } as never // lydiaNotifier
    );
    return { service, query, notifications };
  }

  it("judges an event on its OWN association's BDE, read from the row", async () => {
    const { service, query } = makeGovernanceService({ holds: true });
    await expect(service.mayValidateEvent('bde1', 'ev1')).resolves.toBe(true);
    // The AGENDA predicate (owner, 2026-11-03) over the event's own slices (WP-E), by its id.
    expect(query).toHaveBeenCalledWith(expect.stringContaining('mv_ev.id = $2::uuid'), [
      'bde1',
      'ev1',
    ]);
  });

  it('refuses when the BDE does not govern the event association', async () => {
    const { service } = makeGovernanceService({ holds: false });
    await expect(service.mayValidateEvent('bde2', 'ev1')).resolves.toBe(false);
  });

  it('refuses an unknown event: no row, no slice, no right', async () => {
    const { service } = makeGovernanceService({ holds: true });
    await expect(service.mayValidateEvent('bde1', 'missing')).resolves.toBe(false);
  });

  it('lets a global admin validate any event, even of an association reaching no space', async () => {
    const { service, query } = makeGovernanceService({ holds: false });
    await expect(service.mayValidateEvent('admin', 'ev1', { isGlobalAdmin: true })).resolves.toBe(
      true
    );
    await expect(
      service.mayValidateEventsOf('admin', 'no-space-asso', { isGlobalAdmin: true })
    ).resolves.toBe(true);
    expect(query).not.toHaveBeenCalled();
  });

  it('tells exactly the VALIDATE_EVENTS holders of the BDE(s) governing the proposing association', async () => {
    const { service, query, notifications } = makeGovernanceService({
      holders: ['se1', 'ga1'],
      managed: true,
      admins: ['admin1'],
    });
    const notify = (
      service as unknown as {
        notifyEventValidatorsOfProposal: (
          e: { id: string; associationId: string },
          actor: string,
          t: string
        ) => Promise<void>;
      }
    ).notifyEventValidatorsOfProposal.bind(service);
    await notify({ id: 'ev1', associationId: 'club' }, 'author', 'Gala');
    expect(query).toHaveBeenCalledWith(eventSliceHoldersSql(true), ['ev1']);
    expect(notifications.createNotifications).toHaveBeenCalledWith(
      expect.objectContaining({ recipientIds: ['se1', 'ga1'], type: 'event_proposed' })
    );
    // A manager holds the event: the platform admins are not told, nor even asked about.
    expect(query).not.toHaveBeenCalledWith(PLATFORM_ADMINS_SQL);
    expect(notifications.createNotifications).toHaveBeenCalledTimes(1);
  });

  it('tells the platform admins too when NO event manager holds the event (owner, 2026-12-16)', async () => {
    const { service, notifications } = makeGovernanceService({
      holders: ['se1'],
      managed: false,
      admins: ['admin1', 'se1'],
    });
    const notify = (
      service as unknown as {
        notifyEventValidatorsOfProposal: (
          e: { id: string; associationId: string },
          actor: string,
          t: string
        ) => Promise<string[]>;
      }
    ).notifyEventValidatorsOfProposal.bind(service);
    const told = await notify({ id: 'ev2', associationId: 'school' }, 'author', 'Forum');
    expect(notifications.createNotifications).toHaveBeenCalledWith(
      expect.objectContaining({ recipientIds: ['se1', 'admin1'], type: 'event_proposed' })
    );
    // The ids returned are the caller's dedupe set (`announceEventReopened`): the admins are in it,
    // so an admin who is also a party of a reopened event is told once, not twice.
    expect(told).toEqual(['se1', 'admin1']);
  });

  it('tells the agenda badges when a membership gains, loses or changes VALIDATE_EVENTS, and only then (owner, 2026-12-16)', async () => {
    const { service } = makeGovernanceService({});
    const changed = jest.fn(async () => undefined);
    (service as unknown as { adminQueueSignal: unknown }).adminQueueSignal = { changed };
    const tell = (
      service as unknown as {
        tellAgendaManagerChange: (u: string, before: number, after: number) => Promise<void>;
      }
    ).tellAgendaManagerChange.bind(service);
    const V = AssociationPermissionFlag.VALIDATE_EVENTS;
    await tell('u1', 0, V); // a manager appears
    await tell('u1', V, 0); // a manager leaves
    await tell('u1', V | 1, 1); // a manager loses the flag among others
    expect(changed).toHaveBeenCalledTimes(3);
    expect(changed).toHaveBeenCalledWith({ queue: 'agenda-managers', userId: 'u1' });
    changed.mockClear();
    await tell('u1', 0, 1); // another flag only
    await tell('u1', V, V | 1); // the flag stays
    expect(changed).not.toHaveBeenCalled();
  });

  it('warns only when nobody at all could be told', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, notifications } = makeGovernanceService({ managed: false, admins: [] });
    notifications.createNotifications.mockResolvedValueOnce(0);
    const notify = (
      service as unknown as {
        notifyEventValidatorsOfProposal: (
          e: { id: string; associationId: string },
          actor: string,
          t: string
        ) => Promise<void>;
      }
    ).notifyEventValidatorsOfProposal.bind(service);
    await notify({ id: 'ev3', associationId: 'orphan' }, 'author', 'Soiree');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('nobody who may validate it'));
    warn.mockRestore();
  });

  it('names the event on the proposers notice of a validation or an update, never of a refusal or a deletion', async () => {
    const { service, notifications } = makeGovernanceService({ managed: true });
    Object.assign((service as unknown as { memberRepo: object }).memberRepo, {
      find: jest.fn(() => Promise.resolve([{ userId: 'p1', permissions: -1 }])),
    });
    const notify = (
      service as unknown as {
        notifyAssocAdminsOfEventAction: (
          a: string,
          actor: string,
          t: string,
          action: string,
          reason: string | undefined,
          eventId: string
        ) => Promise<void>;
      }
    ).notifyAssocAdminsOfEventAction.bind(service);
    for (const action of ['validated', 'updated']) {
      await notify('asso', 'actor', 'Maraude', action, undefined, 'ev1');
      expect(notifications.createNotifications).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: `event_${action}`,
          meta: { eventId: 'ev1' },
          pushData: { associationId: 'asso', action, eventId: 'ev1' },
        })
      );
    }
    for (const action of ['rejected', 'deleted']) {
      await notify('asso', 'actor', 'Maraude', action, undefined, 'ev1');
      const sent = (
        notifications.createNotifications.mock.calls[
          notifications.createNotifications.mock.calls.length - 1
        ] as unknown[]
      )[0] as {
        meta?: unknown;
        pushData: Record<string, string>;
      };
      expect(sent.meta).toBeUndefined();
      expect(sent.pushData.eventId).toBeUndefined();
    }
  });

  it('reads one event through the agenda feed itself, at its own instant, never past it', async () => {
    const { service } = makeGovernanceService({ managed: true });
    const startsAt = new Date('2026-12-20T18:00:00.000Z');
    Object.assign((service as unknown as { calendarRepo: object }).calendarRepo, {
      findOne: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(where.id === 'ev1' ? { id: 'ev1', startsAt } : null)
      ),
    });
    const feed = jest
      .spyOn(service, 'listAggregatedCalendarFeed')
      .mockResolvedValue([{ id: 'ev1' }] as never);
    const opts = { includePending: true, viewer: { userId: 'u1', isGlobalAdmin: false } };
    await expect(service.findCalendarEventForViewer('ev1', opts)).resolves.toEqual({ id: 'ev1' });
    expect(feed).toHaveBeenCalledWith(
      new Date(startsAt.getTime() - 1).toISOString(),
      new Date(startsAt.getTime() + 1).toISOString(),
      undefined,
      {
        ...opts,
        eventId: 'ev1',
      }
    );
    // Gone: no feed read at all. Not shown by the feed: the same null.
    feed.mockClear();
    await expect(service.findCalendarEventForViewer('nope', opts)).resolves.toBeNull();
    expect(feed).not.toHaveBeenCalled();
    feed.mockResolvedValueOnce([]);
    await expect(service.findCalendarEventForViewer('ev1', opts)).resolves.toBeNull();
  });

  it("never rejects the proposers' notice: a failure is logged at WARN with the association and its stack", async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service } = makeGovernanceService({ managed: true, admins: [] });
    Object.assign((service as unknown as { memberRepo: object }).memberRepo, {
      find: jest.fn(() => Promise.reject(new Error('db down'))),
    });
    try {
      const notify = (
        service as unknown as {
          notifyAssocAdminsOfEventAction: (
            a: string,
            actor: string,
            t: string,
            action: 'validated'
          ) => Promise<void>;
        }
      ).notifyAssocAdminsOfEventAction.bind(service);
      await expect(notify('asso-y', 'author', 'Soiree', 'validated')).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('asso-y'),
        expect.stringContaining('db down')
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe('AssociationsService.commentStandings (owner, 2026-11-15, decision 4)', () => {
  const { MODERATE } = AssociationPermissionFlag;

  it('costs an ordinary reader the one membership read, and no institution query', async () => {
    const { service, memberRepo, assoRepo } = makeService(
      [{ userId: 'u1', associationId: 'club', permissions: POST_AS_ASSO }],
      { inst: 'institution' }
    );
    await expect(service.commentStandings('u1', ['club', 'inst'])).resolves.toEqual({
      postAs: new Set(['club']),
      moderatedInstitutions: new Set(),
    });
    expect(memberRepo.find).toHaveBeenCalledTimes(1);
    expect(assoRepo.find).not.toHaveBeenCalled();
    expect(memberRepo.query).not.toHaveBeenCalled();
  });

  it("names the institutions whose MODERATE the reader holds, never a club's", async () => {
    const { service } = makeService(
      [
        { userId: 'u1', associationId: 'inst', permissions: MODERATE },
        { userId: 'u1', associationId: 'club', permissions: MODERATE | POST_AS_ASSO },
      ],
      { inst: 'institution' }
    );
    await expect(service.commentStandings('u1', ['club', 'inst'])).resolves.toEqual({
      postAs: new Set(['club']),
      moderatedInstitutions: new Set(['inst']),
    });
  });

  it('asks nothing of an anonymous reader', async () => {
    const { service, memberRepo } = makeService([], { inst: 'institution' });
    await expect(service.commentStandings(undefined, ['inst'])).resolves.toEqual({
      postAs: new Set(),
      moderatedInstitutions: new Set(),
    });
    expect(memberRepo.find).not.toHaveBeenCalled();
  });
});
