/**
 * THE PENDING LIMIT OF AN ASSOCIATION REQUEST HOLDS UNDER PARALLEL FILING, AGAINST A REAL POSTGRESQL.
 *
 * `file()` counts the requester's pending requests then inserts. Unlocked, ten parallel POSTs with
 * distinct names all read a count under the limit and all insert. The count and the insert are ONE
 * transaction under `pg_advisory_xact_lock(hashtext(requesterId))`, so exactly
 * `ASSOCIATION_REQUEST_PENDING_LIMIT` of them land - the rest are refused with the typed 409 - and
 * another account's filing never waits on it. Migration 246 is replayed as written.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's `test-social-integration`
 * sets it. Locally, against a throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- association-creation-requests.integration
 *
 * Everything happens in a throwaway schema created BEFORE the DataSource initializes, dropped at the end.
 */
import * as crypto from 'crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { AssociationCreationRequestsService } from './association-creation-requests.service';
import { Association } from './entities/association.entity';
import {
  ASSOCIATION_REQUEST_PENDING_LIMIT,
  AssociationCreationRequest,
} from './entities/association-creation-request.entity';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe('association creation requests against PostgreSQL (migration 246)', () => {
  const schema = `asso_req_it_${Math.random().toString(36).slice(2, 10)}`;
  const bde = crypto.randomUUID();
  let admin: Client;
  let ds: DataSource;
  let service: AssociationCreationRequestsService;

  const codeOf = (e: unknown): unknown =>
    e instanceof HttpException ? (e.getResponse() as { code?: unknown }).code : e;
  const pendingOf = async (userId: string): Promise<number> =>
    (
      (await ds.query(
        `SELECT COUNT(*)::int AS n FROM association_creation_requests WHERE "requesterId" = $1 AND status = 'pending'`,
        [userId]
      )) as { n: number }[]
    )[0].n;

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
      // The request's two foreign keys name `Association`; its table below is a stand-in.
      entities: [Association, AssociationCreationRequest],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema},public`, max: 20 },
    });
    await ds.initialize();
    // The migration's id default is `uuid_generate_v4()`, as the entity's (production installs `uuid-ossp`).
    await ds.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp" SCHEMA public`);
    await ds.query(`CREATE TABLE associations (id uuid PRIMARY KEY, name varchar, slug varchar)`);
    await ds.query(
      `CREATE TABLE users (id varchar(255) PRIMARY KEY, "displayName" varchar, "firstName" varchar, "lastName" varchar)`
    );
    await ds.query(`INSERT INTO associations (id) VALUES ($1)`, [bde]);
    await ds.query(
      `CREATE TABLE association_members ("associationId" uuid NOT NULL, "userId" varchar(255) NOT NULL, permissions int NOT NULL DEFAULT 0)`
    );
    await ds.query(`INSERT INTO association_members VALUES ($1, 'mgr', 255)`, [bde]);
    await ds.query(
      readFileSync(
        join(__dirname, '..', 'migrations', '246_association_creation_requests.sql'),
        'utf8'
      )
    );
    service = new AssociationCreationRequestsService(
      ds.getRepository(AssociationCreationRequest),
      {} as never,
      { createNotifications: async () => 1 } as never,
      { changed: async () => undefined } as never
    );
    // The BDE lookup reads spaces and profiles, not what this spec is about.
    service.requestableBdes = async () => [{ id: bde, name: 'BDE', slug: 'bde' }];
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('ten parallel filings with distinct names land exactly the limit, the rest refused with the typed 409', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        service.file('racer', { name: `Club ${i}`, type: 'association' })
      )
    );
    const landed = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(landed).toHaveLength(ASSOCIATION_REQUEST_PENDING_LIMIT);
    expect(refused).toHaveLength(10 - ASSOCIATION_REQUEST_PENDING_LIMIT);
    for (const r of refused) expect(codeOf(r.reason)).toBe('ASSOCIATION_REQUEST_TOO_MANY_PENDING');
    expect(await pendingOf('racer')).toBe(ASSOCIATION_REQUEST_PENDING_LIMIT);
    takeLogged('warn', /^\[REQUEST\] refused: racer holds 3 pending$/, refused.length);
  });

  it('another account is not held back by the first one being at its limit', async () => {
    await expect(
      service.file('bystander', { name: 'Club Other', type: 'list' })
    ).resolves.toBeDefined();
    expect(await pendingOf('bystander')).toBe(1);
  });

  it('two identical parallel filings leave one pending twin', async () => {
    const results = await Promise.allSettled([
      service.file('twin', { name: 'Same', type: 'association' }),
      service.file('twin', { name: 'same', type: 'association' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(codeOf(lost?.reason)).toBe('ASSOCIATION_REQUEST_DUPLICATE_PENDING');
    expect(await pendingOf('twin')).toBe(1);
    takeLogged('warn', /^\[REQUEST\] refused: twin already asked for [Ss]ame$/);
  });
});
