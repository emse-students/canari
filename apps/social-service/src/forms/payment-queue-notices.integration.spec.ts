/**
 * THE THREE PAYMENT-QUEUE NOTICES, against a REAL PostgreSQL - migration 191 (owner, 2026-12-01).
 *
 * - who can refund a payment over capacity (`refundersOfBusiness`, the Business that TOOK it, both
 *   rights) and the refund row's gate, which clears once nothing is owed;
 * - a payment delegation request: told once to the receiver's shop managers, the requests made before
 *   their notice existed backfilled ONCE however often the sweep runs, and the row gone the moment the
 *   request is no longer the pending one it names;
 * - the cash answers waiting: at most one notice per form per Paris day, none when nothing new
 *   arrived, one row at a time, gone when the queue is empty.
 *
 * `forms` and `submissions` are built by `synchronize`; `associations` is built by hand with the
 * columns these read; migration 191 is applied over both, twice (idempotent for CD), and the bridge
 * table comes from migration 167, the file every estate ran. Every instant is passed to the sweep,
 * never read from the wall clock.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's
 * `test-social-integration` sets it. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- payment-queue-notices.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  AssociationMember,
  AssociationPermissionFlag,
} from '../associations/entities/association-member.entity';
import {
  stampDelegationRequest,
  tellDelegationRequest,
} from '../associations/delegation-request-notice';
import { PostNotification } from '../posts/entities/post-notification.entity';
import { BELL_ROW_GATE, type BellRowRefs } from '../posts/bell-row-gates';
import { Form } from './entities/form.entity';
import { Submission } from './entities/submission.entity';
import { FormSeatHold } from './entities/form-seat-hold.entity';
import { refundersOfBusiness, REFUNDER_FLAGS } from './organiser-alert.service';
import { PaymentQueueNoticeScheduler } from './payment-queue-notice.scheduler';
import { createNotificationPreferenceTable } from '../posts/post-notifications.it-schema';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (file: string) => readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');

const id = (n: number) => `00000000-0000-4000-8000-00000091a0${String(n).padStart(2, '0')}`;
const ASSO = id(1);
const RECEIVER = id(2);
const LIST = id(3);
const OTHER_LIST = id(4);
const FORM = id(10);
const PERSONAL_FORM = id(11);

const { MANAGE_FORMS, MANAGE_PRODUCTS, MANAGE_PAYOUT_ACCOUNT, POST_AS_ASSO } =
  AssociationPermissionFlag;

/** 09:30 in Paris on 2026-12-01 (UTC+1), the sweep's hour, and a day. */
const MORNING = new Date('2026-12-01T08:30:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

maybe('the payment-queue notices against PostgreSQL (migration 191)', () => {
  const schema = `payment_queues_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let scheduler: PaymentQueueNoticeScheduler;
  /** Dates travel as UTC text and the session is pinned to UTC (see stale-open-forms' spec). */
  const q = (sql: string, params: unknown[] = []) =>
    ds.query(
      sql,
      params.map((p) => (p instanceof Date ? p.toISOString() : p))
    );

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Form, Submission, FormSeatHold, PostNotification, AssociationMember],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public -c timezone=UTC` },
    });
    await ds.initialize();
    await ds.synchronize();
    // The tables as production has them before this pull request, then the migration itself.
    await q(`ALTER TABLE forms DROP COLUMN "cashPendingToldAt", DROP COLUMN "cashPendingToldIds"`);
    await q(`CREATE TABLE associations (id uuid PRIMARY KEY, name varchar NOT NULL,
      archived boolean NOT NULL DEFAULT false,
      "lydiaAccountId" varchar, "lydiaBusinessKeyCiphertext" text,
      "lydiaOnboardingComplete" boolean NOT NULL DEFAULT false,
      "paymentParentAssociationId" uuid, "paymentDelegationStatus" varchar(20))`);
    await q(migration('191_payment_queue_notices.sql'));
    await q(migration('191_payment_queue_notices.sql'));
    await q(migration('167_lydia_account_bridge.sql'));
    await createNotificationPreferenceTable((sql) => q(sql));
    scheduler = new PaymentQueueNoticeScheduler(ds.getRepository(Form));
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  beforeEach(async () => {
    await q(`TRUNCATE submissions, forms, post_notifications, association_members,
      lydia_account_bridges, associations`);
    for (const [asso, name] of [
      [ASSO, 'Asso'],
      [RECEIVER, 'Receiver'],
      [LIST, 'List'],
      [OTHER_LIST, 'Other list'],
    ]) {
      await q(`INSERT INTO associations (id, name) VALUES ($1, $2)`, [asso, name]);
    }
  });

  const member = (associationId: string, userId: string, permissions: number) =>
    q(
      `INSERT INTO association_members ("associationId", "userId", role, permissions)
       VALUES ($1, $2, 'member', $3)`,
      [associationId, userId, permissions]
    );

  /** The bell rows of `type`, as `[postId, recipientId, meta]`. */
  const rowsFor = async (type: string) =>
    (
      (await q(
        `SELECT "postId", "recipientId", meta FROM post_notifications
          WHERE type = $1 ORDER BY "postId", "recipientId", "createdAt"`,
        [type]
      )) as { postId: string; recipientId: string; meta: Record<string, unknown> }[]
    ).map((r) => [r.postId, r.recipientId, r.meta] as const);

  /** Whether `type`'s bell gate admits `reader` to the row naming `meta` on `target`. */
  const shown = async (
    type: keyof typeof BELL_ROW_GATE,
    target: string,
    reader: string,
    meta: unknown
  ) => {
    const gate = BELL_ROW_GATE[type] as (row: BellRowRefs) => string;
    return (
      (await q(`SELECT ${gate({ reader: '$2', target: '$1::uuid', meta: '$3::jsonb' })} AS ok`, [
        target,
        reader,
        JSON.stringify(meta),
      ])) as { ok: boolean }[]
    )[0].ok;
  };

  it('migration 191 adds three nullable columns', async () => {
    const cols = await q(
      `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = $1
          AND column_name IN ('paymentDelegationRequestedAt', 'cashPendingToldAt', 'cashPendingToldIds')
        ORDER BY table_name, column_name`,
      [schema]
    );
    expect(cols).toEqual([
      {
        table_name: 'associations',
        column_name: 'paymentDelegationRequestedAt',
        data_type: 'timestamp with time zone',
        is_nullable: 'YES',
      },
      {
        table_name: 'forms',
        column_name: 'cashPendingToldAt',
        data_type: 'timestamp with time zone',
        is_nullable: 'YES',
      },
      {
        table_name: 'forms',
        column_name: 'cashPendingToldIds',
        data_type: 'ARRAY',
        is_nullable: 'YES',
      },
    ]);
  });

  describe('who can refund a payment over capacity', () => {
    it('reads the association holding the Business, and its members holding BOTH rights', async () => {
      await q(`UPDATE associations SET "lydiaAccountId" = 'vendor-r' WHERE id = $1`, [RECEIVER]);
      await member(RECEIVER, 'treasurer', REFUNDER_FLAGS | POST_AS_ASSO);
      await member(RECEIVER, 'payout-only', MANAGE_PAYOUT_ACCOUNT);
      await member(RECEIVER, 'shop-only', MANAGE_PRODUCTS);
      await member(LIST, 'list-treasurer', REFUNDER_FLAGS);
      expect(await refundersOfBusiness(ds.manager, ' vendor-r ')).toEqual([
        { associationId: RECEIVER, userIds: ['treasurer'] },
      ]);
    });

    it('a historical Business a bridge keeps still names its holder, with nobody when none holds both', async () => {
      await q(`UPDATE associations SET "lydiaAccountId" = 'vendor-new' WHERE id = $1`, [ASSO]);
      await q(
        `INSERT INTO lydia_account_bridges ("associationId", "historicalVendorToken", "enrolledVendorToken", state)
         VALUES ($1, 'vendor-old', 'vendor-new', 'switched')`,
        [ASSO]
      );
      expect(await refundersOfBusiness(ds.manager, 'vendor-old')).toEqual([
        { associationId: ASSO, userIds: [] },
      ]);
      expect(await refundersOfBusiness(ds.manager, 'vendor-nobody')).toEqual([]);
    });

    it('the refund row is shown to who holds both rights while the answer is still owed a refund', async () => {
      await q(`UPDATE associations SET "lydiaAccountId" = 'vendor-a' WHERE id = $1`, [ASSO]);
      await member(ASSO, 'treasurer', REFUNDER_FLAGS);
      await member(ASSO, 'payout-only', MANAGE_PAYOUT_ACCOUNT);
      await q(
        `INSERT INTO forms (id, title, "ownerId", "associationId", items) VALUES ($1, 'Gala', 'owner', $2, '[]')`,
        [FORM, ASSO]
      );
      const sub = id(50);
      await q(
        `INSERT INTO submissions (id, "formId", "userId", answers, "paymentStatus", "lydiaVendorToken")
         VALUES ($1, $2, 'payer', '{}', 'paid_over_capacity', ' vendor-a')`,
        [sub, FORM]
      );
      const meta = { formId: FORM, submissionId: sub, delegated: false };
      expect(await shown('form_paid_over_capacity_refund', ASSO, 'treasurer', meta)).toBe(true);
      expect(await shown('form_paid_over_capacity_refund', ASSO, 'payout-only', meta)).toBe(false);
      expect(await shown('form_paid_over_capacity_refund', RECEIVER, 'treasurer', meta)).toBe(
        false
      );
      // The Business handed to another association: its refunds went with it, the row leaves.
      await q(`UPDATE associations SET "lydiaAccountId" = 'vendor-other' WHERE id = $1`, [ASSO]);
      expect(await shown('form_paid_over_capacity_refund', ASSO, 'treasurer', meta)).toBe(false);
      await q(`UPDATE associations SET "lydiaAccountId" = 'vendor-a' WHERE id = $1`, [ASSO]);
      expect(await shown('form_paid_over_capacity_refund', ASSO, 'treasurer', meta)).toBe(true);
      await q(`UPDATE submissions SET "paymentStatus" = 'refunded' WHERE id = $1`, [sub]);
      expect(await shown('form_paid_over_capacity_refund', ASSO, 'treasurer', meta)).toBe(false);
    });
  });

  describe('a payment delegation request', () => {
    /** Sets `child` pending to `receiver` the way `requestPaymentDelegation` does, told or not. */
    async function request(child: string, receiver: string, { told }: { told: boolean }) {
      await q(
        `UPDATE associations SET "paymentParentAssociationId" = $2, "paymentDelegationStatus" = 'pending',
                "paymentDelegationRequestedAt" = NULL
          WHERE id = $1`,
        [child, receiver]
      );
      if (!told) return null;
      return ds.manager.transaction(async (m) => {
        const requestedAt = await stampDelegationRequest(m, child);
        await tellDelegationRequest(m, {
          childId: child,
          childName: 'List',
          receiverId: receiver,
          requestedAt,
        });
        return requestedAt;
      });
    }

    beforeEach(async () => {
      await member(RECEIVER, 'shop', MANAGE_PRODUCTS);
      await member(RECEIVER, 'poster', POST_AS_ASSO);
      await member(LIST, 'list-shop', MANAGE_PRODUCTS);
    });

    it("tells the receiver's MANAGE_PRODUCTS holders, naming the request", async () => {
      const at = await request(LIST, RECEIVER, { told: true });
      expect(await rowsFor('delegation_requested')).toEqual([
        [RECEIVER, 'shop', { childId: LIST, requestedAt: at!.toISOString() }],
      ]);
    });

    it('the row is shown while THAT request is pending, and gone once it is answered, cancelled or replaced', async () => {
      const at = await request(LIST, RECEIVER, { told: true });
      const meta = { childId: LIST, requestedAt: at!.toISOString() };
      expect(await shown('delegation_requested', RECEIVER, 'shop', meta)).toBe(true);
      expect(await shown('delegation_requested', RECEIVER, 'poster', meta)).toBe(false);
      // Accepted.
      await q(`UPDATE associations SET "paymentDelegationStatus" = 'approved' WHERE id = $1`, [
        LIST,
      ]);
      expect(await shown('delegation_requested', RECEIVER, 'shop', meta)).toBe(false);
      // Asked again: a new request, a new stamp - the first row stays hidden.
      const again = await request(LIST, RECEIVER, { told: true });
      expect(await shown('delegation_requested', RECEIVER, 'shop', meta)).toBe(false);
      const fresh = { childId: LIST, requestedAt: again!.toISOString() };
      expect(await shown('delegation_requested', RECEIVER, 'shop', fresh)).toBe(true);
      // Refused or cancelled: the link is cleared with its stamp.
      await q(
        `UPDATE associations SET "paymentParentAssociationId" = NULL, "paymentDelegationStatus" = NULL,
                "paymentDelegationRequestedAt" = NULL WHERE id = $1`,
        [LIST]
      );
      expect(await shown('delegation_requested', RECEIVER, 'shop', fresh)).toBe(false);
    });

    it('backfills the requests made before, ONCE, whatever the number of sweeps', async () => {
      await request(LIST, RECEIVER, { told: false });
      await request(OTHER_LIST, RECEIVER, { told: false });
      const first = await scheduler.sweep(MORNING);
      expect(first).toMatchObject({ backfilledRequests: 2, told: 2, failed: 0 });
      const rows = await rowsFor('delegation_requested');
      expect(rows.map(([post, reader, meta]) => [post, reader, meta.childId])).toEqual(
        expect.arrayContaining([
          [RECEIVER, 'shop', LIST],
          [RECEIVER, 'shop', OTHER_LIST],
        ])
      );
      for (const [, , meta] of rows) {
        expect(await shown('delegation_requested', RECEIVER, 'shop', meta)).toBe(true);
      }
      expect(await scheduler.sweep(MORNING)).toMatchObject({ backfilledRequests: 0, told: 0 });
      expect(await scheduler.sweep(new Date(MORNING.getTime() + DAY))).toMatchObject({
        backfilledRequests: 0,
      });
      expect(await rowsFor('delegation_requested')).toHaveLength(2);
    });

    it('two sweeps at once backfill each request once', async () => {
      await request(LIST, RECEIVER, { told: false });
      await Promise.all([scheduler.sweep(MORNING), scheduler.sweep(MORNING)]);
      expect(await rowsFor('delegation_requested')).toHaveLength(1);
    });

    it('never backfills a request already told, approved, or a receiver with nobody to answer (said at WARN)', async () => {
      await request(LIST, RECEIVER, { told: true });
      await q(
        `UPDATE associations SET "paymentParentAssociationId" = $2, "paymentDelegationStatus" = 'approved'
          WHERE id = $1`,
        [OTHER_LIST, RECEIVER]
      );
      expect(await scheduler.sweep(MORNING)).toMatchObject({ backfilledRequests: 0 });
      await request(OTHER_LIST, ASSO, { told: false });
      expect(await scheduler.sweep(MORNING)).toMatchObject({ backfilledRequests: 1, told: 0 });
      takeLogged(
        'warn',
        /^\[DELEGATION-NOTIFY\] request [0-9a-f]{8} -> [0-9a-f]{8}: the receiver has no MANAGE_PRODUCTS holder - nobody told$/
      );
    });
  });

  describe('the cash answers waiting', () => {
    beforeEach(async () => {
      await member(ASSO, 'manager', MANAGE_FORMS);
      await member(ASSO, 'poster', POST_AS_ASSO);
      await q(
        `INSERT INTO forms (id, title, "ownerId", "associationId", items)
         VALUES ($1, 'Gala', 'creator', $2, '[]'), ($3, 'Perso', 'owner', NULL, '[]')`,
        [FORM, ASSO, PERSONAL_FORM]
      );
    });

    /** One answer of `formId` in `status`, last written at `at`. */
    const answer = (formId: string, at: Date, status = 'pending_cash') =>
      q(
        `INSERT INTO submissions (id, "formId", "userId", answers, "paymentStatus", "createdAt", "updatedAt")
         VALUES (gen_random_uuid(), $1, 'payer', '{}', $2, $3, $3)`,
        [formId, status, at]
      );

    it("tells an association form's MANAGE_FORMS holders and a personal form's owner, with no count", async () => {
      await answer(FORM, new Date(MORNING.getTime() - 2 * DAY));
      await answer(FORM, new Date(MORNING.getTime() - DAY));
      await answer(FORM, new Date(MORNING.getTime() - DAY), 'paid');
      await answer(PERSONAL_FORM, new Date(MORNING.getTime() - HOUR));
      expect(await scheduler.sweep(MORNING)).toMatchObject({ cashForms: 2, told: 2 });
      const toldAt = MORNING.toISOString();
      expect(await rowsFor('form_cash_pending')).toEqual([
        [FORM, 'manager', { toldAt }],
        [PERSONAL_FORM, 'owner', { toldAt }],
      ]);
    });

    it('tells a form at most once a day, and the next day only when an answer arrived since', async () => {
      await answer(FORM, new Date(MORNING.getTime() - DAY));
      await scheduler.sweep(MORNING);
      // Later the same Paris day, a new answer: still the same day, nothing.
      await answer(FORM, new Date(MORNING.getTime() + 2 * HOUR));
      expect(await scheduler.sweep(new Date(MORNING.getTime() + 3 * HOUR))).toMatchObject({
        cashForms: 0,
      });
      // The next morning: the answer arrived after the notice, a new row.
      const tomorrow = new Date(MORNING.getTime() + DAY);
      expect(await scheduler.sweep(tomorrow)).toMatchObject({ cashForms: 1, told: 1 });
      // The day after, nothing new arrived: the queue is not re-announced.
      expect(await scheduler.sweep(new Date(MORNING.getTime() + 2 * DAY))).toMatchObject({
        cashForms: 0,
      });
      const rows = await rowsFor('form_cash_pending');
      expect(rows.map(([, , meta]) => meta)).toEqual([
        { toldAt: MORNING.toISOString() },
        { toldAt: tomorrow.toISOString() },
      ]);
      // One row at a time: only the current notice is shown.
      expect(await shown('form_cash_pending', FORM, 'manager', rows[0][2])).toBe(false);
      expect(await shown('form_cash_pending', FORM, 'manager', rows[1][2])).toBe(true);
    });

    it('an answer written again without arriving is not news: the reminder stamp, a release, a new updatedAt', async () => {
      await answer(FORM, new Date(MORNING.getTime() - DAY));
      await scheduler.sweep(MORNING);
      // What the member's cash reminder and its release write on the answer, the next afternoon:
      // `@UpdateDateColumn` moves, the status does not.
      const later = new Date(MORNING.getTime() + DAY + 5 * HOUR);
      await q(
        `UPDATE submissions SET "cashReminderNotifiedAt" = $2::timestamptz, "updatedAt" = $2::timestamp
          WHERE "formId" = $1`,
        [FORM, later]
      );
      await q(
        `UPDATE submissions SET "cashReminderNotifiedAt" = NULL, "updatedAt" = $2::timestamp
          WHERE "formId" = $1`,
        [FORM, later]
      );
      expect(await scheduler.sweep(new Date(MORNING.getTime() + 2 * DAY))).toMatchObject({
        cashForms: 0,
      });
      // An answer promoted from the waiting list INTO the cash queue is news, whatever its age.
      await answer(FORM, new Date(MORNING.getTime() - 9 * DAY), 'waiting');
      await q(
        `UPDATE submissions SET "paymentStatus" = 'pending_cash'
          WHERE "formId" = $1 AND "paymentStatus" = 'waiting'`,
        [FORM]
      );
      expect(await scheduler.sweep(new Date(MORNING.getTime() + 2 * DAY))).toMatchObject({
        cashForms: 1,
      });
      expect(await rowsFor('form_cash_pending')).toHaveLength(2);
    });

    it("an archived association's form is not told, and its row leaves", async () => {
      await answer(FORM, new Date(MORNING.getTime() - DAY));
      await scheduler.sweep(MORNING);
      const [[, , meta]] = await rowsFor('form_cash_pending');
      expect(await shown('form_cash_pending', FORM, 'manager', meta)).toBe(true);
      await q(`UPDATE associations SET archived = true WHERE id = $1`, [ASSO]);
      expect(await shown('form_cash_pending', FORM, 'manager', meta)).toBe(false);
      await answer(FORM, new Date(MORNING.getTime() + 2 * HOUR));
      expect(await scheduler.sweep(new Date(MORNING.getTime() + DAY))).toMatchObject({
        cashForms: 0,
      });
    });

    it('a queue that cannot be read costs the other queue nothing, and says so', async () => {
      await answer(FORM, new Date(MORNING.getTime() - DAY));
      await q(
        `UPDATE associations SET "paymentParentAssociationId" = $2, "paymentDelegationStatus" = 'pending'
          WHERE id = $1`,
        [LIST, RECEIVER]
      );
      await member(RECEIVER, 'shop', MANAGE_PRODUCTS);
      const query = jest.spyOn(ds.manager, 'query');
      query.mockImplementationOnce(async () => {
        throw new Error('cash read down');
      });
      const report = await scheduler.sweep(MORNING);
      query.mockRestore();
      expect(report).toMatchObject({ cashForms: 0, backfilledRequests: 1, unread: 1 });
      takeLogged(
        'error',
        /^\[PAYMENT-QUEUES\] the cash queue could not be read - none of it claimed this sweep, the other queue still runs: Error: cash read down$/
      );
      // The next sweep reads it.
      expect(await scheduler.sweep(MORNING)).toMatchObject({ cashForms: 1, unread: 0 });
    });

    it('two sweeps at once tell a form once', async () => {
      await answer(FORM, new Date(MORNING.getTime() - DAY));
      await Promise.all([scheduler.sweep(MORNING), scheduler.sweep(MORNING)]);
      expect(await rowsFor('form_cash_pending')).toHaveLength(1);
    });

    it('the row clears when the queue is empty, and is shown to the managers alone', async () => {
      await answer(FORM, new Date(MORNING.getTime() - DAY));
      await scheduler.sweep(MORNING);
      const [[, , meta]] = await rowsFor('form_cash_pending');
      expect(await shown('form_cash_pending', FORM, 'manager', meta)).toBe(true);
      expect(await shown('form_cash_pending', FORM, 'poster', meta)).toBe(false);
      expect(await shown('form_cash_pending', FORM, 'creator', meta)).toBe(false);
      await q(`UPDATE submissions SET "paymentStatus" = 'paid' WHERE "formId" = $1`, [FORM]);
      expect(await shown('form_cash_pending', FORM, 'manager', meta)).toBe(false);
    });

    it('tells nobody about a form with no cash waiting, or a deleted one', async () => {
      await answer(FORM, new Date(MORNING.getTime() - DAY), 'paid');
      await answer(PERSONAL_FORM, new Date(MORNING.getTime() - DAY));
      await q(`UPDATE forms SET "deletedAt" = now() WHERE id = $1`, [PERSONAL_FORM]);
      expect(await scheduler.sweep(MORNING)).toMatchObject({ cashForms: 0, told: 0 });
    });
  });
});
