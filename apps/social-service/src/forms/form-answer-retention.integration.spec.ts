/**
 * THE ONE-YEAR ERASURE OF A CLOSED FORM'S ANSWERS, against a REAL PostgreSQL (owner, 2026-12-27).
 *
 * The predicate, the cascade onto `purchase_records` and the allowlist are SQL, so they are read
 * from the database that runs them. Every instant is passed to the run (`purgeOnce(at)`), never read
 * from the wall clock. GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- form-answer-retention.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { Client } from 'pg';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { DataSource } from 'typeorm';
import { Form } from './entities/form.entity';
import { Submission } from './entities/submission.entity';
import { FormRespondent } from './entities/form-respondent.entity';
import { FormAnswerHeld } from './entities/form-answer-held.entity';
import { ProductCheckout } from '../associations/entities/product-checkout.entity';
import { purchaseIdsTakenBy } from '../associations/payment-delegation.util';
import { PurchaseRecord } from '../users/entities/purchase-record.entity';
import { LydiaRefund } from '../associations/refunds/lydia-refund.entity';
import { FormAnswerRetentionScheduler } from './form-answer-retention.scheduler';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const id = (n: number) => `00000000-0000-4000-8000-0000005b1e${String(n).padStart(2, '0')}`;
const NOW = new Date('2026-12-27T04:10:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

maybe('the one-year erasure of a closed form answers against PostgreSQL', () => {
  const schema = `form_gc_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let scheduler: FormAnswerRetentionScheduler;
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
      entities: [
        Form,
        Submission,
        FormRespondent,
        FormAnswerHeld,
        PurchaseRecord,
        LydiaRefund,
        ProductCheckout,
      ],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public -c timezone=UTC` },
    });
    await ds.initialize();
    await ds.synchronize();
    scheduler = new FormAnswerRetentionScheduler(ds.getRepository(Form));
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  beforeEach(async () => {
    await q(
      `TRUNCATE lydia_refunds, purchase_records, form_respondents, form_answers_held, submissions, forms`
    );
  });

  async function form(
    n: number,
    o: { closedAt?: Date | null; deletedAt?: Date | null; associationId?: string } = {}
  ) {
    await q(
      `INSERT INTO forms (id, title, "ownerId", status, "closedAt", "deletedAt", items, "associationId")
       VALUES ($1, $2, 'owner', 'published', $3, $4, '[]', $5)`,
      [id(n), `Form ${n}`, o.closedAt ?? null, o.deletedAt ?? null, o.associationId ?? null]
    );
  }

  /** An answer of form `n`, with a payment record of 1200 cents citing it. */
  async function answered(n: number, sub: number, status = 'paid', extra = '') {
    await q(
      `INSERT INTO submissions (id, "formId", "userId", answers, "totalPaid", "paymentStatus")
       VALUES ($1, $2, 'someone', '{"q":"secret"}', 1200, $3)`,
      [id(sub), id(n), status]
    );
    // The accounting write landed (its claim flag), as on every row since migration 084.
    await q(`UPDATE submissions SET "purchaseRecordedAt" = NOW() WHERE id = $1`, [id(sub)]);
    if (extra) await q(`UPDATE submissions SET ${extra} WHERE id = $1`, [id(sub)]);
    await q(
      `INSERT INTO purchase_records (id, "userId", source, "formId", "submissionId", "amountCents",
                                     "paymentMethod", status, "associationId", "productName")
       VALUES ($1, 'someone', 'form', $2, $3, 1200, 'online', 'paid', $4, 'Form')`,
      [id(sub + 50), id(n), id(sub), id(99)]
    );
  }

  const submissions = async () =>
    ((await q(`SELECT id FROM submissions ORDER BY id`)) as { id: string }[]).map((r) => r.id);
  const records = async () =>
    (await q(`SELECT id, "submissionId", "amountCents" FROM purchase_records ORDER BY id`)) as {
      id: string;
      submissionId: string | null;
      amountCents: number;
    }[];

  it('purges a form closed 366 days ago, keeps one closed 364 days ago', async () => {
    await form(1, { closedAt: ago(366) });
    await form(2, { closedAt: ago(364) });
    await answered(1, 11);
    await answered(2, 12);

    const report = await scheduler.purgeOnce(NOW);

    expect(await submissions()).toEqual([id(12)]);
    expect(report).toEqual({
      submissions: 1,
      recordsUnlinked: 1,
      respondents: 0,
      heldAnswers: 0,
      byForm: { [id(1)]: 1 },
      stuck: {},
    });
  });

  it('never purges an open form, nor one whose close date is still to come', async () => {
    await form(1);
    await form(2, { closedAt: new Date(NOW.getTime() + 400 * DAY) });
    await answered(1, 11);
    await answered(2, 12);

    await scheduler.purgeOnce(NOW);

    expect(await submissions()).toEqual([id(11), id(12)]);
  });

  it('counts a retired (archived) form from its retirement, and the earliest bound wins', async () => {
    await form(1, { deletedAt: ago(400) });
    await form(2, { closedAt: ago(10), deletedAt: ago(400) });
    await form(3, { closedAt: ago(500), deletedAt: ago(10) });
    await answered(1, 11);
    await answered(2, 12);
    await answered(3, 13);

    await scheduler.purgeOnce(NOW);

    // Form 2: closed 10 days ago but retired 400 days ago (a form closed by its date is retired
    // later, never earlier, in practice; the odd case still counts from the EARLIEST bound, so
    // an archive never extends a form's life). Form 3: closed 500 days ago, retired 10 ago.
    expect(await submissions()).toEqual([]);
  });

  it('keeps the accounting rows: amounts stay, only the link to the answer is cleared', async () => {
    await form(1, { closedAt: ago(400) });
    await answered(1, 11);

    await scheduler.purgeOnce(NOW);

    expect(await records()).toEqual([{ id: id(61), submissionId: null, amountCents: 1200 }]);
    expect(await q(`SELECT id FROM forms`)).toHaveLength(1);
  });

  it('leaves an answer with a refund in flight until the refund is settled', async () => {
    await form(1, { closedAt: ago(400) });
    await answered(1, 11);
    await answered(1, 12);
    await q(
      `INSERT INTO lydia_refunds ("purchaseRecordId", "associationId", "vendorToken", "orderRef",
                                  kind, "amountCents", reason, "idempotencyKey", status,
                                  "requestedByUserId")
       VALUES ($1, $2, 'v', 'o', 'total', 1200, 'r', gen_random_uuid(), 'pending', 'm')`,
      [id(61), id(99)]
    );

    await scheduler.purgeOnce(NOW);
    expect(await submissions()).toEqual([id(11)]);

    await q(`UPDATE lydia_refunds SET status = 'confirmed'`);
    await scheduler.purgeOnce(NOW);
    expect(await submissions()).toEqual([]);
    expect(await q(`SELECT id FROM lydia_refunds`)).toHaveLength(1);
  });

  it('removes the already-answered markers of a purged form only', async () => {
    await form(1, { closedAt: ago(400) });
    await form(2);
    await q(`INSERT INTO form_respondents ("formId", "userId") VALUES ($1, 'a'), ($2, 'b')`, [
      id(1),
      id(2),
    ]);

    const report = await scheduler.purgeOnce(NOW);

    expect(report.respondents).toBe(1);
    expect(await q(`SELECT "formId" FROM form_respondents`)).toEqual([{ formId: id(2) }]);
  });

  it('is idempotent and loops past one batch', async () => {
    await form(1, { closedAt: ago(400) });
    await q(
      `INSERT INTO submissions (id, "formId", answers)
       SELECT gen_random_uuid(), $1, '{}' FROM generate_series(1, 1100)`,
      [id(1)]
    );

    expect((await scheduler.purgeOnce(NOW)).submissions).toBe(1100);
    expect(await scheduler.purgeOnce(NOW)).toEqual({
      submissions: 0,
      recordsUnlinked: 0,
      respondents: 0,
      heldAnswers: 0,
      byForm: {},
      stuck: {},
    });
  });

  describe('money still owed or moving is never purged (B1)', () => {
    const OWED: Array<[string, string, string]> = [
      ['pending', 'pending', ''],
      ['payment_due', 'payment_due', ''],
      ['pending_cash', 'pending_cash', ''],
      ['paid_over_capacity', 'paid_over_capacity', ''],
      ['a deposit whose balance is unpaid', 'paid_deposit', ''],
      ['an open balance request', 'paid', `"balanceRequestedAt" = NOW(), "depositPaidAt" = NOW()`],
      ['a switch to cash in progress', 'paid', `"cashSwitchClaimId" = gen_random_uuid()`],
    ];

    it.each(OWED)('keeps %s', async (_label, status, extra) => {
      await form(1, { closedAt: ago(400) });
      await answered(1, 11, status, extra);
      await answered(1, 12, 'paid');

      await scheduler.purgeOnce(NOW);

      expect(await submissions()).toEqual([id(11)]);
    });

    it('purges them once they settle (deposit and balance both paid, cash validated)', async () => {
      await form(1, { closedAt: ago(400) });
      await answered(1, 11, 'paid_deposit', `"balancePaidAt" = NOW()`);
      await answered(1, 12, 'refunded');
      await answered(1, 13, 'expired');
      await answered(1, 14, 'cancelled');

      await scheduler.purgeOnce(NOW);

      expect(await submissions()).toEqual([]);
    });

    it('never deletes a row another transaction holds (SKIP LOCKED), and finds it next run', async () => {
      await form(1, { closedAt: ago(400) });
      await answered(1, 11);
      await answered(1, 12);
      const holder = ds.createQueryRunner();
      await holder.connect();
      await holder.startTransaction();
      try {
        await holder.query(`SELECT id FROM submissions WHERE id = $1 FOR UPDATE`, [id(11)]);
        await scheduler.purgeOnce(NOW);
        expect(await submissions()).toEqual([id(11)]);
      } finally {
        await holder.rollbackTransaction();
        await holder.release();
      }
      await scheduler.purgeOnce(NOW);
      expect(await submissions()).toEqual([]);
    });
  });

  describe('a paid answer whose purchase record was never written is kept and reported', () => {
    it.each([
      ['paid, record never written', 'paid', `"purchaseRecordedAt" = NULL`],
      [
        'paid_over_capacity, record never written',
        'paid_over_capacity',
        `"purchaseRecordedAt" = NULL`,
      ],
      [
        'a deposit plan, balance paid but never recorded',
        'paid',
        `"balancePaidAt" = NOW(), "balanceRecordedAt" = NULL`,
      ],
    ])('keeps %s', async (_label, status, extra) => {
      await form(1, { closedAt: ago(400), associationId: id(99) });
      await answered(1, 11, status, extra);
      await answered(1, 12, 'paid');

      const report = await scheduler.purgeOnce(NOW);

      expect(await submissions()).toEqual([id(11)]);
      expect(report.stuck).toEqual({ [id(1)]: 1 });
      expect(takeLogged('warn', /KEPT past the window/)).toBeDefined();
    });

    it('does not apply to a form with no association, nor to a free answer', async () => {
      await form(1, { closedAt: ago(400) });
      await answered(1, 11, 'paid', `"purchaseRecordedAt" = NULL`);
      await form(2, { closedAt: ago(400), associationId: id(99) });
      await answered(2, 12, 'free', `"purchaseRecordedAt" = NULL, "totalPaid" = 0`);

      const report = await scheduler.purgeOnce(NOW);

      expect(await submissions()).toEqual([]);
      expect(report.stuck).toEqual({});
    });
  });

  describe("an anonymous form's held answers (B2)", () => {
    const held = async () =>
      (await q(`SELECT "formId" FROM form_answers_held ORDER BY "formId"`)) as {
        formId: string;
      }[];
    const hold = (n: number) =>
      q(
        `INSERT INTO form_answers_held (id, "formId", answers, "respondentIdentity")
         VALUES (gen_random_uuid(), $1, '{"q":"secret"}', '{"source":"declared"}')`,
        [id(n)]
      );

    it('purges the held answers of a form closed over a year ago, keeps the others', async () => {
      await form(1, { closedAt: ago(400) });
      await form(2);
      await hold(1);
      await hold(2);

      const report = await scheduler.purgeOnce(NOW);

      expect(report.heldAnswers).toBe(1);
      expect(await held()).toEqual([{ formId: id(2) }]);
    });

    it('closed, reopened, a short tail held, closed again: counted from the LAST close', async () => {
      // Closed 400 days ago, then reopened (closedAt cleared), a tail was held, closed 10 days ago.
      await form(1, { closedAt: ago(10) });
      await hold(1);
      await scheduler.purgeOnce(NOW);
      expect(await held()).toHaveLength(1);

      // The same form, a year after its last close: purged.
      await scheduler.purgeOnce(new Date(NOW.getTime() + 360 * DAY));
      expect(await held()).toHaveLength(0);
    });
  });

  describe('the accounting scope survives the purge (B3)', () => {
    it('purchaseIdsTakenBy still finds a form payment whose answer is gone', async () => {
      await form(1, { closedAt: ago(400) });
      await answered(1, 11);
      await q(`UPDATE purchase_records SET "lydiaVendorToken" = 'biz', "associationId" = $1`, [
        id(99),
      ]);
      await q(`UPDATE submissions SET "lydiaVendorToken" = 'biz'`);
      expect(await purchaseIdsTakenBy(ds.manager, id(99), 'biz')).toEqual([id(61)]);

      await scheduler.purgeOnce(NOW);

      expect(await submissions()).toEqual([]);
      expect(await purchaseIdsTakenBy(ds.manager, id(99), 'biz')).toEqual([id(61)]);
      expect(await purchaseIdsTakenBy(ds.manager, id(99), 'another')).toEqual([]);
    });
  });
});
