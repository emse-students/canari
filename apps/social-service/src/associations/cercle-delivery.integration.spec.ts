/**
 * The Cercle delivery sweep and its CONDITIONAL status writes against a REAL PostgreSQL: the unit
 * spec's fake repository answers `update` as told, so only a database proves the sweep's `where`
 * (failed on their ladder, parked on their slow step or with none), its `NULLS FIRST` order, and
 * that a write expecting `parked` matches nothing once the row is `delivered`.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- cercle-delivery.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { createHash } from 'node:crypto';
import { AxiosError } from 'axios';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource, Repository } from 'typeorm';
import { WebhookDelivery } from './entities/webhook-delivery.entity';
import { ProductsService } from './products.service';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import {
  ACCOUNT_ERASED_SQL,
  ACCOUNT_SUCCESSOR_SQL,
  withLockSetRestart,
  DIGEST_SQL,
  ERASURE_ACCOUNT_LOCK_SQL,
  ERASURE_ROW_STATEMENTS,
  MOVE_OWED_CERCLE_DELIVERIES_SQL,
  eraseSocialRows,
  erasureParams,
  type ErasureDb,
} from '../internal/account-erasure';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const PRODUCT = '00000000-0000-4000-8000-00000000c001';
const HOUR = 3_600_000;

maybe('Cercle deliveries against PostgreSQL', () => {
  const schema = `cercle_delivery_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let repo: Repository<WebhookDelivery>;
  /** What the fake Cercle answers, by payment intent. */
  let answers: Record<string, number | Error>;
  /** Who each request the fake Cercle received named, by payment intent. */
  let sentFor: Record<string, string>;

  function service(): ProductsService {
    const product = {
      id: PRODUCT,
      webhookUrl: 'https://cercle.test/api/canari/topup',
      webhookSecret: 's',
    };
    const httpService = {
      post: jest.fn((_url: string, payload: string) => {
        const { paymentIntentId, userId } = JSON.parse(payload);
        sentFor[paymentIntentId] = userId;
        const answer = answers[paymentIntentId];
        if (answer instanceof Error) throw answer;
        return of({ status: answer, data: {} });
      }),
    };
    return new ProductsService(
      { findOne: jest.fn(async () => product) } as never,
      repo,
      {} as never,
      httpService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
  }

  async function insert(row: Partial<WebhookDelivery>): Promise<string> {
    const saved = await repo.save(
      repo.create({
        productId: PRODUCT,
        userId: 'user-1',
        amountCents: 500,
        attemptCount: 1,
        autoRetryCount: 0,
        ...row,
      })
    );
    return saved.id;
  }

  const statusOf = async (id: string) => (await repo.findOneByOrFail({ id })).status;

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [WebhookDelivery],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    await ds.query(`CREATE TABLE webhook_deliveries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "productId" uuid NOT NULL,
      "userId" varchar NOT NULL,
      "amountCents" int NOT NULL,
      "paymentIntentId" varchar NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'pending',
      "attemptCount" int NOT NULL DEFAULT 0,
      "lastAttemptAt" timestamptz,
      "lastError" text,
      "nextAttemptAt" timestamptz,
      "autoRetryCount" int NOT NULL DEFAULT 0,
      "erasedAt" timestamptz,
      "createdAt" timestamp NOT NULL DEFAULT now()
    )`);
    // The two tables of core's side that the erasure fact reads (the shared database holds both).
    await ds.query(`CREATE TABLE account_erasure_jobs (
      id serial PRIMARY KEY,
      "subjectId" varchar NOT NULL,
      service varchar NOT NULL DEFAULT 'social',
      "requestedAt" timestamptz NOT NULL DEFAULT now(),
      "completedAt" timestamptz,
      "successorId" varchar
    )`);
    await ds.query(
      `CREATE TABLE users (id varchar PRIMARY KEY, "createdAt" timestamp NOT NULL DEFAULT now())`
    );
    repo = ds.getRepository(WebhookDelivery);
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  beforeEach(async () => {
    await ds.query('DELETE FROM account_erasure_jobs');
    await ds.query('DELETE FROM users');
    await ds.query('DELETE FROM webhook_deliveries');
    answers = {};
    sentFor = {};
  });

  it('one sweep settles each due row by its own answer, and leaves the rows not due alone', async () => {
    const past = new Date(Date.now() - HOUR);
    const later = new Date(Date.now() + HOUR);
    const credited = await insert({
      paymentIntentId: 'pi_1',
      status: 'parked',
      nextAttemptAt: past,
    });
    // Parked before the re-send existed: no step at all, due all the same.
    const legacy = await insert({ paymentIntentId: 'pi_2', status: 'parked', nextAttemptAt: null });
    const failing = await insert({
      paymentIntentId: 'pi_3',
      status: 'failed',
      nextAttemptAt: past,
    });
    const notDue = await insert({
      paymentIntentId: 'pi_4',
      status: 'parked',
      nextAttemptAt: later,
    });
    const exhausted = await insert({
      paymentIntentId: 'pi_5',
      status: 'failed',
      nextAttemptAt: null,
    });
    // Parked, and the Cercle now ANSWERS with an error (the account was deleted there).
    const refused = await insert({
      paymentIntentId: 'pi_6',
      status: 'parked',
      nextAttemptAt: past,
    });
    answers = {
      pi_1: 200,
      pi_2: 202,
      pi_3: new Error('Request failed with status code 503'),
      pi_6: new AxiosError(
        'Request failed with status code 410',
        'ERR_BAD_REQUEST',
        undefined,
        undefined,
        {
          status: 410,
        } as never
      ),
    };

    expect(await service().retryDueWebhookDeliveries()).toEqual({
      delivered: 1,
      parked: 1,
      failed: 2,
      attempted: 4,
    });

    expect(await statusOf(credited)).toBe('delivered');
    const stillParked = await repo.findOneByOrFail({ id: legacy });
    expect(stillParked.status).toBe('parked');
    expect(stillParked.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 5 * HOUR);
    const failed = await repo.findOneByOrFail({ id: failing });
    expect(failed).toMatchObject({ status: 'failed', autoRetryCount: 1 });
    expect(await statusOf(notDue)).toBe('parked');
    expect(await statusOf(exhausted)).toBe('failed');
    const answered = await repo.findOneByOrFail({ id: refused });
    expect(answered.status).toBe('failed');
    expect(answered.nextAttemptAt).not.toBeNull();
    takeLogged(
      'warn',
      /^\[CERCLE\] webhook attempt 2 failed: Request failed with status code 410$/
    );
    takeLogged(
      'error',
      /^\[CERCLE\] parked delivery intent=pi_6 was answered HTTP 410 on its re-send - moved to failed: next automatic attempt at .*$/
    );
    // The one failing row says so, as the ladder does.
    takeLogged(
      'warn',
      /^\[CERCLE\] webhook attempt 2 failed: Request failed with status code 503$/
    );
    takeLogged(
      'error',
      /^\[CERCLE\] delivery failed for intent=pi_3: next automatic attempt at .*$/
    );
  });

  it('an attempt that lost the race to a delivery leaves the row delivered', async () => {
    const id = await insert({
      paymentIntentId: 'pi_race',
      status: 'parked',
      nextAttemptAt: new Date(Date.now() - HOUR),
    });
    // The sweep read the parked row; another attempt delivered it before the sweep's write.
    const staleCopy = await repo.findOneByOrFail({ id });
    await ds.query(`UPDATE webhook_deliveries SET status = 'delivered' WHERE id = $1`, [id]);
    const svc = service();
    const written = await (
      svc as unknown as {
        settleDelivery: (
          d: WebhookDelivery,
          expected: WebhookDelivery['status'],
          c: Pick<WebhookDelivery, 'status' | 'lastError' | 'nextAttemptAt'>
        ) => Promise<boolean>;
      }
    ).settleDelivery(staleCopy, 'parked', {
      status: 'parked',
      lastError: 'socket hang up',
      nextAttemptAt: new Date(Date.now() + 6 * HOUR),
    });

    expect(written).toBe(false);
    takeLogged(
      'warn',
      /^\[CERCLE\] delivery .* intent=pi_race…: not set parked - it is delivered now, not parked .*$/
    );
    expect(await statusOf(id)).toBe('delivered');
    // The stale copy is left as read: nothing claims the write happened.
    expect(staleCopy.status).toBe('parked');
  });

  it('a credit landing on a row deleted meanwhile is an ERROR, not the race WARN', async () => {
    const id = await insert({
      paymentIntentId: 'pi_3Gone0000000000',
      status: 'parked',
      nextAttemptAt: new Date(Date.now() - HOUR),
    });
    const staleCopy = await repo.findOneByOrFail({ id });
    await ds.query(`DELETE FROM webhook_deliveries WHERE id = $1`, [id]);
    const written = await (
      service() as unknown as {
        settleDelivery: (
          d: WebhookDelivery,
          expected: WebhookDelivery['status'],
          c: Pick<WebhookDelivery, 'status' | 'lastError' | 'nextAttemptAt'>
        ) => Promise<boolean>;
      }
    ).settleDelivery(staleCopy, 'parked', {
      status: 'delivered',
      lastError: null,
      nextAttemptAt: null,
    });

    expect(written).toBe(false);
    takeLogged(
      'error',
      /^\[CERCLE\] delivery .* intent=pi_3Gone0000…: the Cercle CREDITED it, but its row was deleted meanwhile - a credit landed with no record here$/
    );
  });
  it("the Alumni merge: the duplicate's erasure moves its owed top-ups to the target, then anonymises", async () => {
    const past = new Date(Date.now() - HOUR);
    // Never reached Le Cercle (refused there, on its ladder): the money the defect lost.
    const neverSent = await insert({
      userId: 'dup-account',
      paymentIntentId: 'pi_owed',
      status: 'failed',
      nextAttemptAt: past,
    });
    const parked = await insert({
      userId: 'dup-account',
      paymentIntentId: 'pi_parked',
      status: 'parked',
      nextAttemptAt: new Date(Date.now() + HOUR),
    });
    // Created by a checkout that settled AFTER the merge closed, before the erasure ran: covered too,
    // since the move runs inside the erasure's own transaction.
    const late = await insert({
      userId: 'dup-account',
      paymentIntentId: 'pi_late',
      status: 'pending',
    });
    const credited = await insert({
      userId: 'dup-account',
      paymentIntentId: 'pi_credited',
      status: 'delivered',
    });
    const someoneElse = await insert({
      userId: 'other-account',
      paymentIntentId: 'pi_other',
      status: 'failed',
      nextAttemptAt: new Date(Date.now() + HOUR),
    });
    const [anonymise] = ERASURE_ROW_STATEMENTS.filter((st) => st.label === 'webhook_deliveries');
    /** The two statements in the order `eraseSocialRows` runs them, in one transaction. */
    const erase = () =>
      ds.transaction(async (m) => {
        const [, moved] = (await m.query(MOVE_OWED_CERCLE_DELIVERIES_SQL, [
          'dup-account',
          'target-account',
        ])) as [unknown, number];
        await m.query(anonymise.sql, erasureParams(anonymise, 'dup-account'));
        return moved;
      });

    expect(await erase()).toBe(3);
    const userOf = async (id: string) => (await repo.findOneByOrFail({ id })).userId;
    expect(await userOf(neverSent)).toBe('target-account');
    expect(await userOf(parked)).toBe('target-account');
    expect(await userOf(late)).toBe('target-account');
    expect(await userOf(credited)).toBe('[deleted]');
    expect(await userOf(someoneElse)).toBe('other-account');
    // Only the recipient moved: the parked row keeps its own slow step.
    expect((await repo.findOneByOrFail({ id: parked })).nextAttemptAt!.getTime()).toBeGreaterThan(
      Date.now()
    );
    expect(
      await ds.query(
        `SELECT count(*)::int AS n FROM webhook_deliveries WHERE "userId" = '[deleted]' AND status <> 'delivered'`
      )
    ).toEqual([{ n: 0 }]);

    // The final pass (or a replay) finds nothing owed under the duplicate.
    expect(await erase()).toBe(0);

    // The next sweep sends the top-up the duplicate paid for the TARGET, and Le Cercle credits it.
    answers = { pi_owed: 200 };
    // The `late` row is still PENDING: the sweep now sends it too (nobody holds its claim).
    expect(await service().retryDueWebhookDeliveries()).toMatchObject({
      delivered: 2,
      attempted: 2,
    });
    takeLogged(
      'warn',
      /^\[CERCLE\] sweep sent a queued delivery nobody was sending: .* intent=pi_late -> delivered$/
    );
    expect(sentFor).toEqual({ pi_owed: 'target-account', pi_late: 'target-account' });
    expect(await statusOf(neverSent)).toBe('delivered');
  });

  it("DELIVER FIRST, THEN ERASE: an erased account's owed top-up is sent before its id goes, and one that cannot be sent keeps it", async () => {
    const queued = await insert({
      userId: 'erased-account',
      paymentIntentId: 'pi_queued',
      status: 'pending',
    });
    const refused = await insert({
      userId: 'erased-account',
      paymentIntentId: 'pi_refused',
      status: 'failed',
      nextAttemptAt: new Date(Date.now() + HOUR),
    });
    const credited = await insert({
      userId: 'erased-account',
      paymentIntentId: 'pi_credited',
      status: 'delivered',
    });
    answers = { pi_queued: 200, pi_refused: new Error('Request failed with status code 503') };

    // The route's order: the delivery step, then the statement of the erasure transaction.
    await expect(service().deliverOwedTopUpsBeforeErasure('erased-account')).resolves.toEqual({
      delivered: 1,
      stillOwed: 1,
    });
    takeLogged(
      'warn',
      /^\[CERCLE\] webhook attempt 2 failed: Request failed with status code 503$/
    );
    takeLogged(
      'error',
      /^\[CERCLE\] delivery failed for intent=pi_refused: next automatic attempt at .*$/
    );
    const [anonymise] = ERASURE_ROW_STATEMENTS.filter((st) => st.label === 'webhook_deliveries');
    await ds.query(anonymise.sql, erasureParams(anonymise, 'erased-account'));

    // Sent under the REAL id (the Cercle could credit it), and only then anonymised.
    expect(sentFor.pi_queued).toBe('erased-account');
    expect(await statusOf(queued)).toBe('delivered');
    const userOf = async (id: string) => (await repo.findOneByOrFail({ id })).userId;
    expect(await userOf(queued)).toBe('[deleted]');
    expect(await userOf(credited)).toBe('[deleted]');
    // What could not be sent is NOT dropped nor anonymised: it stays owed under its payer.
    expect(await userOf(refused)).toBe('erased-account');
    expect(await statusOf(refused)).not.toBe('delivered');
    const erasedAtOf = async (id: string) => (await repo.findOneByOrFail({ id })).erasedAt;
    expect(await erasedAtOf(refused)).not.toBeNull();
    // No later pass: the send that settles the erased row anonymises it itself.
    answers.pi_refused = 200;
    await service().deliverOwedTopUpsBeforeErasure('erased-account');
    expect(await statusOf(refused)).toBe('delivered');
    expect(await userOf(refused)).toBe('[deleted]');
  });

  it('a PENDING row is sent by the sweep, and one whose claim another connection holds is not', async () => {
    const orphan = await insert({
      paymentIntentId: 'pi_orphan',
      status: 'pending',
      attemptCount: 0,
    });
    const live = await insert({ paymentIntentId: 'pi_live', status: 'pending', attemptCount: 0 });
    answers = { pi_orphan: 200, pi_live: 200 };

    // A live sender: a session-level advisory lock on another connection, as `withDeliveryClaim` takes.
    const holder = new Client({ connectionString: URL });
    await holder.connect();
    await holder.query('SELECT pg_advisory_lock($1, hashtext($2))', [1_128_546_883, live]);
    try {
      const counts = await service().retryDueWebhookDeliveries();
      expect(counts).toEqual({ delivered: 1, parked: 0, failed: 0, attempted: 2 });
      expect(await statusOf(orphan)).toBe('delivered');
      expect(await statusOf(live)).toBe('pending');
      expect(sentFor).toEqual({ pi_orphan: 'user-1' });
    } finally {
      // The holder's death releases the claim with no clock: closing its connection is the proof.
      await holder.end();
    }
    const counts = await service().retryDueWebhookDeliveries();
    expect(counts.delivered).toBe(1);
    expect(await statusOf(live)).toBe('delivered');
    // Each send of a queued row by the sweep is accused: the primary path (the checkout) did not send it.
    takeLogged(
      'warn',
      /^\[CERCLE\] sweep sent a queued delivery nobody was sending: .* intent=pi_orphan -> delivered$/
    );
    takeLogged(
      'warn',
      /^\[CERCLE\] sweep sent a queued delivery nobody was sending: .* intent=pi_live -> delivered$/
    );
  });
  describe('the Alumni merge into an account whose erasure races the move (one transaction, one lock)', () => {
    const sha = (subject: string) => `sha256:${createHash('sha256').update(subject).digest('hex')}`;
    /** Social's erasure against the real tables the move touches; the rest of its statements are no-ops here. */
    const portOn = (m: { query: (sql: string, p?: unknown[]) => Promise<unknown> }): ErasureDb => {
      const [anonymise] = ERASURE_ROW_STATEMENTS.filter((st) => st.label === 'webhook_deliveries');
      const live = new Set([
        ERASURE_ACCOUNT_LOCK_SQL,
        ACCOUNT_ERASED_SQL,
        ACCOUNT_SUCCESSOR_SQL,
        MOVE_OWED_CERCLE_DELIVERIES_SQL,
        anonymise.sql,
      ]);
      return {
        read: async <T>(sql: string, params: unknown[]) =>
          live.has(sql) ? ((await m.query(sql, params)) as T[]) : [],
        write: async (sql: string, params: unknown[]) => {
          if (!live.has(sql)) return 0;
          const res = (await m.query(sql, params)) as unknown;
          return Array.isArray(res) ? (res[1] as number) : 0;
        },
      };
    };
    const eraseOn = (account: string, successor: string | null = null) =>
      ds.transaction((m) => eraseSocialRows(portOn(m), account, successor));
    const requestErasureOf = (
      subject: string,
      over: { completed?: boolean; successor?: string } = {}
    ) =>
      ds.query(
        `INSERT INTO account_erasure_jobs ("subjectId", "requestedAt", "completedAt", "successorId")
         VALUES ($1, now() - interval '1 hour', $2, $3)`,
        [
          over.completed ? sha(subject) : subject,
          over.completed ? new Date() : null,
          over.successor ?? null,
        ]
      );
    const owedRows = async () => ({
      pending: await insert({ userId: 'dup', paymentIntentId: 'pi_x_owed', status: 'pending' }),
      parked: await insert({
        userId: 'dup',
        paymentIntentId: 'pi_x_parked',
        status: 'parked',
        nextAttemptAt: new Date(Date.now() + HOUR),
      }),
    });
    const row = (id: string) => repo.findOneByOrFail({ id });

    it("the digest the fact reads equals core's (the contract vector)", async () => {
      const [{ d }] = await ds.query(`SELECT ${DIGEST_SQL.replace('$1', "'abc'")} AS d`);
      expect(d).toBe('sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    });

    it('T erased BEFORE the move (a pending job): what moves is closed in the same transaction', async () => {
      await requestErasureOf('target');
      const { pending, parked } = await owedRows();
      await eraseOn('dup', 'target');
      expect((await row(parked)).userId).toBe('[deleted]');
      expect((await row(parked)).status).toBe('failed');
      // Still owed: stamped, waits for the send that settles it, as the target\'s own would.
      expect((await row(pending)).userId).toBe('target');
      expect((await row(pending)).erasedAt).not.toBeNull();
    });

    it('T erased and COMPLETED, no account since: closed too', async () => {
      await requestErasureOf('target', { completed: true });
      const { parked } = await owedRows();
      await eraseOn('dup', 'target');
      expect((await row(parked)).userId).toBe('[deleted]');
    });

    it('a person who RE-CREATED the account after its erasure is live: nothing is closed', async () => {
      await requestErasureOf('target', { completed: true });
      await ds.query(`INSERT INTO users (id) VALUES ('target')`);
      const { pending, parked } = await owedRows();
      await eraseOn('dup', 'target');
      expect((await row(parked)).userId).toBe('target');
      expect((await row(parked)).status).toBe('parked');
      expect((await row(pending)).erasedAt).toBeNull();
    });

    it('a target with no account row that never asked for erasure (never signed in) is live', async () => {
      const { parked } = await owedRows();
      await eraseOn('dup', 'target');
      expect((await row(parked)).userId).toBe('target');
      expect((await row(parked)).status).toBe('parked');
    });

    it("a subject that is not its account's id (D54 broken), live: untouched", async () => {
      await ds.query(`INSERT INTO users (id) VALUES ('canari-id')`);
      const { parked } = await owedRows();
      await eraseOn('dup', 'subject-x');
      expect((await row(parked)).userId).toBe('subject-x');
      expect((await row(parked)).status).toBe('parked');
    });

    it("an erased target that was itself merged into S: dup's AND the target's own parked rows end under S, unstamped", async () => {
      await requestErasureOf('target', { successor: 'succ' });
      const { parked } = await owedRows();
      const own = await insert({
        userId: 'target',
        paymentIntentId: 'pi_x_own',
        status: 'parked',
        nextAttemptAt: new Date(Date.now() + HOUR),
      });
      await withLockSetRestart(() => eraseOn('dup', 'target'));
      for (const id of [parked, own]) {
        const r = await row(id);
        expect(r.userId).toBe('succ');
        expect(r.status).toBe('parked');
        expect(r.erasedAt).toBeNull();
      }
      // The target's own pass, later, finds nothing left to move or anonymise.
      await withLockSetRestart(() => eraseOn('target', 'succ'));
      expect((await row(own)).userId).toBe('succ');
    });

    it("the target's successor S is itself ERASED (completed): rows are closed under the target, never moved onto a dead S", async () => {
      await requestErasureOf('target', { successor: 'succ' });
      await requestErasureOf('succ', { completed: true });
      const { parked } = await owedRows();
      const own = await insert({
        userId: 'target',
        paymentIntentId: 'pi_x_own2',
        status: 'parked',
        nextAttemptAt: new Date(Date.now() + HOUR),
      });
      await withLockSetRestart(() => eraseOn('dup', 'target'));
      for (const id of [parked, own]) {
        const r = await row(id);
        expect(r.userId).toBe('[deleted]');
        expect(r.status).toBe('failed');
      }
      expect(
        await ds.query(`SELECT 1 FROM webhook_deliveries WHERE "userId" = 'succ'`)
      ).toHaveLength(0);
    });

    it("the target's erasure committing BETWEEN the successor read and the locks restarts once and still lands the rows under S", async () => {
      const { parked } = await owedRows();
      let reads = 0;
      let runs = 0;
      const run = () =>
        ds.transaction(async (m) => {
          runs++;
          const inner = portOn(m);
          const port: ErasureDb = {
            write: inner.write,
            read: async <T>(sql: string, params: unknown[]) => {
              const out = await inner.read<T>(sql, params);
              if (sql === ACCOUNT_SUCCESSOR_SQL && reads++ === 0) {
                // The target's erasure request commits right after the lock set was chosen.
                await ds.query(
                  `INSERT INTO account_erasure_jobs ("subjectId", "successorId") VALUES ('target', 'succ')`
                );
              }
              return out;
            },
          };
          return eraseSocialRows(port, 'dup', 'target');
        });
      await withLockSetRestart(run);
      expect(runs).toBe(2);
      const r = await row(parked);
      expect(r.userId).toBe('succ');
      expect(r.status).toBe('parked');
    });

    it("the move FIRST, the target's own pass waiting on its lock: the pass closes the moved rows", async () => {
      const { pending, parked } = await owedRows();
      let release!: () => void;
      let moved!: () => void;
      const hasMoved = new Promise<void>((r) => (moved = r));
      const gate = new Promise<void>((r) => (release = r));
      const move = ds.transaction(async (m) => {
        await eraseSocialRows(portOn(m), 'dup', 'target');
        moved();
        await gate;
      });
      await hasMoved;
      // T's erasure is requested while the move is uncommitted, then its pass starts and must WAIT.
      await requestErasureOf('target');
      const pass = eraseOn('target');
      let waiting = 0;
      for (let i = 0; i < 2000 && waiting === 0; i++) {
        [{ waiting }] = await ds.query(
          `SELECT count(*)::int AS waiting FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
             AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`
        );
        if (waiting === 0) await new Promise((r) => setImmediate(r));
      }
      expect(waiting).toBeGreaterThan(0);
      release();
      await Promise.all([move, pass]);
      expect((await row(parked)).userId).toBe('[deleted]');
      expect((await row(pending)).erasedAt).not.toBeNull();
    });

    it("the target's pass FIRST, the move waiting on its lock: the move reads T as erased and closes its own rows", async () => {
      await requestErasureOf('target');
      const { pending, parked } = await owedRows();
      let release!: () => void;
      let passed!: () => void;
      const hasPassed = new Promise<void>((r) => (passed = r));
      const gate = new Promise<void>((r) => (release = r));
      const pass = ds.transaction(async (m) => {
        await eraseSocialRows(portOn(m), 'target');
        passed();
        await gate;
      });
      await hasPassed;
      const move = eraseOn('dup', 'target');
      let waiting = 0;
      for (let i = 0; i < 2000 && waiting === 0; i++) {
        [{ waiting }] = await ds.query(
          `SELECT count(*)::int AS waiting FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
             AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`
        );
        if (waiting === 0) await new Promise((r) => setImmediate(r));
      }
      expect(waiting).toBeGreaterThan(0);
      release();
      await Promise.all([pass, move]);
      expect((await row(parked)).userId).toBe('[deleted]');
      expect((await row(pending)).erasedAt).not.toBeNull();
    });
  });
});
