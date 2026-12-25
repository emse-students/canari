/**
 * AN ASSOCIATION MEMBER'S ROLE WRITE NEVER INSERTS A ROW, AGAINST A REAL POSTGRESQL.
 *
 * `updateMemberRole` reads the membership, judges it, then writes the columns it changes, keyed by
 * the row it read - 0 rows updated is "the membership is gone". A TypeORM `save` of the entity read
 * would insert the row again when it is missing. The removal runs from inside the service's own read,
 * so it commits between the read and the write deterministically (never a sleep).
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's
 * `test-social-integration` sets it. Locally, against a throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- association-member-write-gone.integration
 *
 * Everything happens in a throwaway schema created BEFORE the DataSource initializes (see
 * `channel-unread-clear.integration.spec.ts` for why that order), dropped at the end.
 */
import * as crypto from 'crypto';
import { HttpException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource, Repository } from 'typeorm';
import { AssociationsService } from './associations.service';
import { ALL_PERMISSION_FLAGS, AssociationMember } from './entities/association-member.entity';
import { MEMBER_CHANGED_MEANWHILE } from '../channels/permissions';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
/**
 * The platform admin writes here, SEATED with every flag (owner, 2026-12-24: an unseated admin only
 * seats themselves or recovers an association): the grant ceiling has its own spec
 * (`member-flag-ceiling.spec.ts`).
 */
const ADMIN = { userId: 'platform-admin', isGlobalAdmin: true };
const maybe = URL ? describe : describe.skip;

maybe('an association member write against PostgreSQL', () => {
  const schema = `asso_member_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: AssociationsService;
  let members: Repository<AssociationMember>;

  const seat = async (associationId: string, userId: string, permissions: number) =>
    members.save(members.create({ associationId, userId, role: 'Membre', permissions }));
  const rowOf = (associationId: string, userId: string) =>
    members.findOne({ where: { associationId, userId } });

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [AssociationMember],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.synchronize();
    // A member write takes its association FOR UPDATE first (`underMemberLock`); no row is needed.
    await ds.query(`CREATE TABLE associations (id uuid PRIMARY KEY)`);
    members = ds.getRepository(AssociationMember);
    // Only the membership repository is read or written by the two calls under test; the feed-cache
    // sweep a removal makes is best-effort, and lands on this double of the two calls it makes.
    const redis = { incr: async () => 1, deleteByPattern: async () => 0 } as never;
    const unused = {} as never;
    // `updateMemberRole` also reads the association's KIND (a list takes no shop right).
    const assoRepo = { findOne: async () => ({ id: 'a', type: 'association' }) } as never;
    service = new AssociationsService(
      assoRepo,
      members,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      redis,
      unused,
      unused,
      unused,
      { enabled: () => false, tell: async () => 0 } as never // lydiaNotifier
    );
    // The Lydia cashiers' departure debt (registered at boot by `LydiaCashiersService`): not this
    // spec's subject, so a removal asks nothing of it.
    service.registerCashierDepartures({ settleDepartures: () => Promise.resolve() });
    // No budget here: every integration spec has one, `jest-integration-budget.cjs`.
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  /** Runs `hook` right after the service's next membership read answers; says whether it ran. */
  const afterNextRead = (hook: () => Promise<unknown>): (() => boolean) => {
    const original = members.findOne.bind(members);
    let ran = false;
    const spy = jest.spyOn(members, 'findOne').mockImplementation((async (
      o: Parameters<typeof original>[0]
    ) => {
      const answer = await original(o);
      spy.mockRestore();
      ran = true;
      await hook();
      return answer;
    }) as never);
    return () => ran;
  };
  /** A refusal's typed code; the exception itself when it carries none. */
  const codeOf = (e: unknown): unknown =>
    (e instanceof HttpException ? (e.getResponse() as { code?: unknown }).code : undefined) ?? e;

  it('a role change across a removal leaves no membership row', async () => {
    const asso = crypto.randomUUID();
    await seat(asso, ADMIN.userId, ALL_PERMISSION_FLAGS);
    await seat(asso, 'target', 0);
    const ran = afterNextRead(() => service.removeMember(asso, 'target', { granter: ADMIN }));

    const outcome = await service
      .updateMemberRole(asso, 'target', 'Tresorier', 1, { granter: ADMIN })
      .then(
        () => 'set',
        (e: unknown) => e
      );
    expect(ran()).toBe(true);
    expect(codeOf(outcome)).toBe(MEMBER_CHANGED_MEANWHILE);
    expect(await rowOf(asso, 'target')).toBeNull();

    takeLogged(
      'warn',
      /^updateMemberRole: membership changed or gone since its read association=[0-9a-f-]{36} target=target affected=0$/
    );
  });

  it('a role change judged against permissions changed since its read writes nothing', async () => {
    // Read without MANAGE_MEMBERS, so the last-manager guard was not asked; the member is made a
    // manager before the write, which would otherwise strip it unchecked.
    const asso = crypto.randomUUID();
    await seat(asso, ADMIN.userId, ALL_PERMISSION_FLAGS);
    await seat(asso, 'target', 0);
    const ran = afterNextRead(() =>
      members.update({ associationId: asso, userId: 'target' }, { permissions: 4 })
    );

    const outcome = await service
      .updateMemberRole(asso, 'target', 'Membre', 0, { granter: ADMIN })
      .then(
        () => 'set',
        (e: unknown) => e
      );
    expect(ran()).toBe(true);
    expect(codeOf(outcome)).toBe(MEMBER_CHANGED_MEANWHILE);
    expect(await rowOf(asso, 'target')).toMatchObject({ permissions: 4 });

    takeLogged(
      'warn',
      /^updateMemberRole: membership changed or gone since its read association=[0-9a-f-]{36} target=target affected=0$/
    );
  });

  it('a role change with no removal writes only what it names', async () => {
    const asso = crypto.randomUUID();
    // A platform admin acts inside an association as one of its members (owner, 2026-12-24).
    await seat(asso, ADMIN.userId, ALL_PERMISSION_FLAGS);
    await seat(asso, 'target', 4);
    const answer = await service.updateMemberRole(asso, 'target', 'Tresorier', undefined, {
      granter: ADMIN,
    });
    expect(answer).toMatchObject({ role: 'Tresorier', permissions: 4 });
    expect(await rowOf(asso, 'target')).toMatchObject({ role: 'Tresorier', permissions: 4 });
  });
});
