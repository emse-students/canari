import { ConflictException } from '@nestjs/common';
import { GroupsController } from '../controllers/groups.controller';
import { Group } from '../entities/group.entity';
import { directPairLockKey, parseDirectKey } from './direct-pair';

/**
 * ONE LIVE 1:1 PER (CREATOR, PEER): the check and the insert sit in one critical section.
 *
 * The fake database models exactly the two PostgreSQL facts the design leans on: a transaction-scoped
 * advisory lock (`pg_advisory_xact_lock`) that a second transaction on the same key waits for until
 * the first COMMITS, and a read that sees only committed rows. A creation that read before taking the
 * lock would interleave here as it did on the phone (2026-12-09, two groups for one person).
 */
function fakeDatabase(opts: { seatOnCommit?: boolean } = {}) {
  const rows: Array<Record<string, unknown>> = [];
  /** `dm_group_members`: `groupId:userId` for every seat held. */
  const seats = new Set<string>();
  const lockQueues = new Map<string, Promise<void>>();
  let reads = 0;
  const manager = {
    async transaction<T>(run: (tx: unknown) => Promise<T>): Promise<T> {
      const held: Array<() => void> = [];
      const pending: Array<Record<string, unknown>> = [];
      const tx = {
        async query(sql: string, params: string[]) {
          expect(sql).toContain('pg_advisory_xact_lock');
          const key = params[0];
          const previous = lockQueues.get(key) ?? Promise.resolve();
          let release!: () => void;
          lockQueues.set(key, new Promise<void>((resolve) => (release = resolve)));
          held.push(release);
          await previous;
        },
        getRepository: (entity: unknown) =>
          entity === Group
            ? {
                async find({ where }: { where: Array<Record<string, unknown>> }) {
                  reads++;
                  // A yield between the lock and the read: any interleaving window a missing lock leaves.
                  await new Promise((r) => setImmediate(r));
                  // `ILike` is a FindOperator whose `value` is the pattern.
                  const wanted = (w: Record<string, unknown>) =>
                    String((w.name as { value: string }).value).toLowerCase();
                  return rows.filter((row) =>
                    where.some(
                      (w) =>
                        wanted(w) === String(row.name).toLowerCase() &&
                        w.createdBy === row.createdBy &&
                        row.deletedAt === null
                    )
                  );
                },
                create: (v: Record<string, unknown>) => ({ deletedAt: null, ...v }),
                async save(v: Record<string, unknown>) {
                  await new Promise((r) => setImmediate(r));
                  pending.push(v);
                  return v;
                },
              }
            : {
                async find({ where }: { where: { groupId: { value: string[] }; userId: string } }) {
                  return where.groupId.value
                    .filter((id) => seats.has(`${id}:${where.userId}`))
                    .map((groupId) => ({ groupId }));
                },
              },
      };
      try {
        const out = await run(tx);
        rows.push(...pending); // COMMIT, then release the lock
        // The creator's seat (`registerMember`) lands before the next creation asks, as it does
        // after a normal create: the lock is what makes the racing one wait to see it.
        if (opts.seatOnCommit)
          pending.forEach((r) => seats.add(`${String(r.id)}:${String(r.createdBy)}`));
        return out;
      } finally {
        held.forEach((r) => r());
      }
    },
  };
  return { rows, seats, manager, reads: () => reads };
}

function controller(manager: unknown) {
  const groupRepo = { manager, create: jest.fn((v: unknown) => v), save: jest.fn() };
  const messaging = {
    deviceAddressability: jest.fn(async () => ({ ok: true })),
    activateDeviceMembership: jest.fn(async () => ({ ok: true })),
  };
  const c = new GroupsController(
    groupRepo as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    messaging as never
  );
  jest.spyOn(c['logger'], 'warn').mockImplementation(() => undefined);
  jest.spyOn(c['logger'], 'log').mockImplementation(() => undefined);
  return c;
}

describe('one live direct conversation per (creator, peer)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('a racing second create answers the existing group, and exactly one row lands', async () => {
    const db = fakeDatabase({ seatOnCommit: true });
    const c = controller(db.manager);
    const create = () =>
      c.createGroup({ name: 'alice::bob', createdBy: 'alice', isGroup: false }, 'alice');

    const [a, b] = await Promise.allSettled([create(), create()]);

    expect(db.rows).toHaveLength(1);
    const ok = [a, b].filter((r) => r.status === 'fulfilled');
    const refused = [a, b].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0].reason).toBeInstanceOf(ConflictException);
    expect((refused[0].reason as ConflictException).getResponse()).toMatchObject({
      code: 'DIRECT_CONVERSATION_EXISTS',
      groupId: db.rows[0].id,
    });
  });

  it('the pair is unordered: the peer-side spelling of the key hits the same lock', async () => {
    expect(directPairLockKey('Alice', 'bob')).toBe(directPairLockKey('bob', 'ALICE'));
    expect(parseDirectKey('alice::bob')).toEqual({ first: 'alice', second: 'bob' });
    expect(parseDirectKey('a::b::c')).toBeNull();
    expect(parseDirectKey(undefined)).toBeNull();
  });

  it('a different peer, a tombstoned group and a group chat are not blocked', async () => {
    const db = fakeDatabase({ seatOnCommit: true });
    const c = controller(db.manager);
    await c.createGroup({ name: 'alice::bob', createdBy: 'alice', isGroup: false }, 'alice');
    await c.createGroup({ name: 'alice::carol', createdBy: 'alice', isGroup: false }, 'alice');
    db.rows[0].deletedAt = new Date();
    await c.createGroup({ name: 'alice::bob', createdBy: 'alice', isGroup: false }, 'alice');

    expect(db.rows).toHaveLength(3);
  });

  it('a live row the caller created but never seated in does not count: the create succeeds', async () => {
    const db = fakeDatabase();
    const c = controller(db.manager);
    const first = await c.createGroup(
      { name: 'alice::bob', createdBy: 'alice', isGroup: false },
      'alice'
    );
    // The app was killed before registerMember: no seat for the creator (the peer may hold one).
    db.seats.add(`${first.groupId}:bob`);

    const second = await c.createGroup(
      { name: 'alice::bob', createdBy: 'alice', isGroup: false },
      'alice'
    );

    expect(second.groupId).not.toBe(first.groupId);
    expect(db.rows).toHaveLength(2);
  });

  it('the key spelled with other capitals still meets the seated row', async () => {
    const db = fakeDatabase({ seatOnCommit: true });
    const c = controller(db.manager);
    await c.createGroup({ name: 'Alice::Bob', createdBy: 'alice', isGroup: false }, 'alice');

    await expect(
      c.createGroup({ name: 'alice::bob', createdBy: 'alice', isGroup: false }, 'alice')
    ).rejects.toBeInstanceOf(ConflictException);
    expect(parseDirectKey('Alice::BOB')).toEqual({ first: 'alice', second: 'bob' });
  });
});
