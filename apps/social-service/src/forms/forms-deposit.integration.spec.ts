/**
 * PAYMENT IN TWO TIMES (G-DEPOSIT), the paths that only a real PostgreSQL proves.
 *
 * `FormsService` runs for real, the Lydia side is `axios` answering by URL. What it shows:
 * - TWO SIMULTANEOUS PRESSES of "pay the balance" never leave two payable requests (the row lock, not
 *   a mock, decides): requests issued minus requests cancelled is exactly one;
 * - a refund of the deposit SETTLES the open balance request first (`settleBalanceBeforeRefund`):
 *   cancelled, the claim is cleared; read PAID, the balance is recorded and the answer is `paid`;
 * - a balance request paid anyway on an answer that left `paid_deposit` is read and said at ERROR,
 *   never a silent replay with the money on no record;
 * - A REFUND AND A BALANCE PRESS INTERLEAVED, in both orders, with real row locks: the refund's claim locks
 *   the answer's row and writes its pending row in one commit, `payBalance` refuses while that row is
 *   pending, so no balance request is issued after it; a press that committed first is the refund's
 *   settle to cancel (or to refuse while it is being issued).
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; a throwaway schema.
 */
import { HttpException, Logger } from '@nestjs/common';
import axios from 'axios';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { Form } from './entities/form.entity';
import { Submission } from './entities/submission.entity';
import { FormReminder } from './entities/form-reminder.entity';
import { OpeningReminder } from '../openings/entities/opening-reminder.entity';
import { FormRespondent } from './entities/form-respondent.entity';
import { PurchaseRecord } from '../users/entities/purchase-record.entity';
import { PurchaseRecordService } from '../users/purchase-record.service';
import { PostNotification } from '../posts/entities/post-notification.entity';
import { LydiaRefund } from '../associations/refunds/lydia-refund.entity';
import { FormsService } from './forms.service';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const ASSO = '00000000-0000-4000-8000-0000000000c1';
const OWNER = 'o'.repeat(64);
const U = (n: number) => String(n).padStart(64, '0');
const VENDOR = 'vendor-token';
const UUID_A = 'a'.repeat(32);

async function refusal(promise: Promise<unknown>): Promise<{ status: number; code?: string }> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof HttpException) {
      const body = err.getResponse() as { code?: string };
      return { status: err.getStatus(), code: body?.code };
    }
    throw err;
  }
  throw new Error('expected a refusal, the call succeeded');
}

maybe('payment in two times, against PostgreSQL', () => {
  const schema = `deposit_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: FormsService;
  let post: jest.SpyInstance;
  /** What `payments/request-state` answers. */
  let stateAnswer = 'open';
  let issued = 0;

  const calls = (needle: string) =>
    post.mock.calls.filter(([url]) => String(url).includes(needle)).length;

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
        FormReminder,
        OpeningReminder,
        FormRespondent,
        PurchaseRecord,
        PostNotification,
        LydiaRefund,
      ],
      synchronize: true,
      extra: { options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    await ds.query(
      `CREATE TABLE associations (id uuid PRIMARY KEY, name text, "logoUrl" text,
         "logoMediaId" text, archived boolean NOT NULL DEFAULT false)`
    );
    await ds.query(`INSERT INTO associations (id, name, "logoUrl") VALUES ($1, 'BDE', 'logo')`, [
      ASSO,
    ]);
    await ds.query(
      `CREATE TABLE users (id text PRIMARY KEY, "firstName" text, "lastName" text, campus text, posts text[] NOT NULL DEFAULT '{}')`
    );
    for (let n = 1; n <= 20; n += 1) {
      await ds.query(`INSERT INTO users (id, "firstName", "lastName") VALUES ($1, 'P', 'Q')`, [
        U(n),
      ]);
    }
    await ds.query(
      `CREATE TABLE form_seat_holds ("formId" uuid, "userId" varchar, "heldAt" timestamptz)`
    );
    service = new FormsService(
      ds.getRepository(Form),
      ds.getRepository(Submission),
      ds.getRepository(OpeningReminder),
      { get: () => 'https://canari.example' } as any,
      {
        assertPaymentsReady: async () => undefined,
        canTakePaymentsNow: async () => true,
        getPaymentAccountId: async () => VENDOR,
        getActivePaymentProvider: async () => 'lydia',
        mayAct: async (userId: string) => userId === OWNER,
        noteLydiaRequestIssued: async () => undefined,
        collectsNow: async () => true,
        namesByIds: async () => new Map(),
      } as any,
      { cotisationModeOf: async () => 'simple' } as any,
      new PurchaseRecordService(ds.getRepository(PurchaseRecord)),
      {
        build: async (input: { answers: Record<string, string[]> }) => ({
          cursus: [{ promo: null, formation: null }],
          cotisationTiers: [],
          answers: input.answers,
        }),
      } as any,
      ds.getRepository(FormRespondent),
      {} as any,
      { enabled: () => false } as any,
      {} as any
    );
    for (const level of ['log', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });

  beforeEach(() => {
    stateAnswer = 'open';
    issued = 0;
    post = jest.spyOn(axios, 'post').mockImplementation((async (url: string) => {
      if (String(url).includes('create-checkout-session')) {
        issued += 1;
        return {
          data: {
            ok: true,
            url: `https://lydia.example/pay/${issued}`,
            id: String(issued).padStart(32, 'b'),
            requestId: String(9000 + issued),
          },
        };
      }
      if (String(url).includes('cancel-request')) return { data: { outcome: 'cancelled' } };
      if (String(url).includes('request-state')) return { data: { state: stateAnswer, raw: '0' } };
      throw new Error(`unexpected call ${String(url)}`);
    }) as never);
  });
  afterEach(() => post.mockRestore());

  afterAll(async () => {
    jest.restoreAllMocks();
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  async function makeForm(): Promise<string> {
    const repo = ds.getRepository(Form);
    const form = await repo.save(
      repo.create({
        ownerId: OWNER,
        title: 'Trip',
        basePrice: 10000,
        currency: 'eur',
        requiresPayment: true,
        allowOnlinePayment: true,
        depositCents: 3000,
        balanceDueAt: new Date(Date.now() + 10 * 86400000),
        associationId: ASSO,
        items: [{ id: 'q-name', label: 'Nom', type: 'short_text', required: false }],
      } as Partial<Form>)
    );
    return form.id;
  }

  /** An answer holding its seat on a deposit, the balance request (optionally) already open. */
  async function plan(
    formId: string,
    userId: string,
    open: { requested?: boolean; status?: string } = {}
  ): Promise<string> {
    const repo = ds.getRepository(Submission);
    const row = await repo.save(
      repo.create({
        formId,
        userId,
        answers: {},
        paymentStatus: open.status ?? 'paid_deposit',
        totalPaid: 10000,
        depositCents: 3000,
        depositPaidAt: new Date(),
        lydiaVendorToken: VENDOR,
      } as Partial<Submission>)
    );
    if (open.requested) {
      await ds.query(
        `UPDATE submissions SET "balanceRequestedAt" = now() - interval '2 hours',
           "paymentRequestId" = '9001', "stripeSessionId" = $2, "lydiaOrderRef" = 'ref-balance',
           "lydiaVendorToken" = $3, "paymentRequestedAt" = now() - interval '2 hours' WHERE id = $1`,
        [row.id, UUID_A, VENDOR]
      );
    }
    return row.id;
  }

  const rowOf = async (id: string) =>
    (
      await ds.query(
        `SELECT "paymentStatus", "balancePaidAt", "balanceRequestedAt", "paymentRequestId", "stripeSessionId"
           FROM submissions WHERE id = $1`,
        [id]
      )
    )[0];

  it('two simultaneous presses of "pay the balance" never leave two payable requests', async () => {
    const formId = await makeForm();
    const id = await plan(formId, U(1));
    const settled = await Promise.allSettled([
      service.payBalance(id, U(1), {}),
      service.payBalance(id, U(1), {}),
    ]);
    // One press wins at once; the other is refused as in progress, or ran after it and settled its
    // request first. Either way the invariant is the same: issued minus cancelled is exactly one.
    expect(settled.filter((s) => s.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    for (const s of settled) {
      if (s.status === 'rejected') {
        expect(await refusal(Promise.reject(s.reason))).toMatchObject({ status: 409 });
      }
    }
    expect(calls('create-checkout-session') - calls('cancel-request')).toBe(1);
    const row = await rowOf(id);
    expect(row.stripeSessionId).not.toBeNull();
    expect(row.balanceRequestedAt).not.toBeNull();
    takeLogged('warn', /./, { min: 0, max: 20 });
  });

  it('a refund settles the open balance request first: cancelled, the claim is cleared', async () => {
    const formId = await makeForm();
    const id = await plan(formId, U(2), { requested: true });
    await service.settleBalanceBeforeRefund(id);
    expect(calls('cancel-request')).toBe(1);
    expect(await rowOf(id)).toMatchObject({
      paymentStatus: 'paid_deposit',
      paymentRequestId: null,
      stripeSessionId: null,
      balanceRequestedAt: null,
    });
  });

  it('a refund finds the open balance request PAID: it is recorded, both parts are held', async () => {
    const formId = await makeForm();
    const id = await plan(formId, U(3), { requested: true });
    post.mockImplementation((async (url: string) => {
      if (String(url).includes('cancel-request')) return { data: { outcome: 'already-settled' } };
      if (String(url).includes('request-state')) return { data: { state: 'paid', raw: '1' } };
      throw new Error(`unexpected call ${String(url)}`);
    }) as never);
    await service.settleBalanceBeforeRefund(id);
    const row = await rowOf(id);
    expect(row.paymentStatus).toBe('paid');
    expect(row.balancePaidAt).not.toBeNull();
    takeLogged('error', /./, { min: 0, max: 20 });
    takeLogged('warn', /./, { min: 0, max: 20 });
  });

  it('a refund of an answer with no open balance request settles nothing', async () => {
    const formId = await makeForm();
    const id = await plan(formId, U(4));
    await service.settleBalanceBeforeRefund(id);
    expect(post).not.toHaveBeenCalled();
  });

  /** What `RefundsService.claim` commits for a form payment: the answer's row locked, the pending row written. */
  async function claimRefund(submissionId: string, hold?: { release: () => void }) {
    const [record] = await ds.query(
      `INSERT INTO purchase_records (id, "userId", source, "submissionId", "amountCents", status, "productName", "paymentMethod", "associationId")
         VALUES (gen_random_uuid(), 'u', 'form', $1, 3000, 'paid', 'Trip', 'online', $2) RETURNING id`,
      [submissionId, ASSO]
    );
    const runner = ds.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    await runner.query(`SELECT id FROM submissions WHERE id = $1 FOR UPDATE`, [submissionId]);
    await runner.query(
      `INSERT INTO lydia_refunds (id, "purchaseRecordId", "associationId", "vendorToken", "orderRef", kind, "amountCents",
         reason, "idempotencyKey", status, "requestedByUserId") VALUES (gen_random_uuid(), $1, $2, 'v', 'o', 'total', 3000, 'r',
         gen_random_uuid(), 'pending', 'm')`,
      [record.id, ASSO]
    );
    return {
      commit: async () => {
        await runner.commitTransaction();
        await runner.release();
      },
      hold,
    };
  }

  it("REFUND FIRST: a press that waits on the claim's row lock is refused once the pending refund commits, and issues nothing", async () => {
    const formId = await makeForm();
    const id = await plan(formId, U(7));
    const claim = await claimRefund(id);
    // The press blocks on the row the claim holds, then reads the pending refund it committed.
    const press = refusal(service.payBalance(id, U(7), {}));
    await new Promise((resolve) => setTimeout(resolve, 300));
    await claim.commit();
    expect(await press).toMatchObject({ status: 409, code: 'PAYMENT_IN_PROGRESS' });
    expect(calls('create-checkout-session')).toBe(0);
    expect((await rowOf(id)).balanceRequestedAt).toBeNull();
  });

  it("PRESS FIRST: a request being issued refuses the refund's settle; once issued, the settle cancels it", async () => {
    const formId = await makeForm();
    const id = await plan(formId, U(8));
    // The press committed its claim and has not written the request's ids yet (its Lydia call is in flight).
    await ds.query(
      `UPDATE submissions SET "balanceRequestedAt" = now(), "paymentRequestId" = NULL, "stripeSessionId" = NULL,
         "lydiaOrderRef" = 'ref-bal' WHERE id = $1`,
      [id]
    );
    expect(await refusal(service.settleBalanceBeforeRefund(id))).toMatchObject({
      status: 409,
      code: 'PAYMENT_IN_PROGRESS',
    });
    expect(calls('cancel-request')).toBe(0);
    // The issue completes: now the settle finds the request and cancels it.
    await ds.query(
      `UPDATE submissions SET "paymentRequestId" = '9001', "stripeSessionId" = $2 WHERE id = $1`,
      [id, UUID_A]
    );
    await service.settleBalanceBeforeRefund(id);
    expect(calls('cancel-request')).toBe(1);
    expect((await rowOf(id)).stripeSessionId).toBeNull();
  });

  it('no money lands unrecorded: a balance request paid on the refunded answer is recorded as a payment of its own', async () => {
    const formId = await makeForm();
    const id = await plan(formId, U(9), { requested: true, status: 'refunded' });
    await service.markPaid(id, UUID_A);
    const [after] = await ds.query(
      `SELECT "paymentStatus", "balancePaidAt" FROM submissions WHERE id = $1`,
      [id]
    );
    expect(after.paymentStatus).toBe('refunded');
    expect(after.balancePaidAt).not.toBeNull();
    const records = await ds.query(
      `SELECT "amountCents", status FROM purchase_records WHERE "submissionId" = $1`,
      [id]
    );
    expect(records).toEqual([{ amountCents: 7000, status: 'paid' }]);
    takeLogged('error', /was PAID but the answer is refunded/, 1);
    takeLogged('error', /./, { min: 0, max: 20 });
  });

  it('a balance request paid on a REFUNDED answer is read and said at ERROR, never a silent replay', async () => {
    const formId = await makeForm();
    const id = await plan(formId, U(5), { requested: true, status: 'refunded' });
    await service.markPaid(id, UUID_A);
    expect((await rowOf(id)).paymentStatus).toBe('refunded');
    takeLogged('error', /BALANCE request .* was PAID but the answer is refunded/, 1);
    takeLogged('error', /./, { min: 0, max: 20 });
  });
});
