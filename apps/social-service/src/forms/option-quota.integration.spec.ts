/**
 * A QUOTA PER OPTION (G-QUOTA, 2026-12-17), against a REAL PostgreSQL.
 *
 * `FormsService` runs for real: a submit, an answer change and a late payment all read the same
 * count under the form's seat lock. What only a database shows: the jsonb scan over single and
 * multiple choices, which statuses hold a place (a paid, free, cash or waiting answer, an online
 * payment within its hold; never a cancelled, expired, over-capacity one), a lapsed hold freeing its
 * place with no sweep, a person's own earlier row never counting against their retry, and two
 * concurrent submits for the last place of an option taking ONE.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files. Everything happens in a
 * throwaway schema, dropped at the end.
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
import { FormsService } from './forms.service';
import { planPromotion, promoteFromWaitlist } from './waitlist';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const ASSO = '00000000-0000-4000-8000-0000000000b1';
const OWNER = 'o'.repeat(64);
const U = (n: number) => String(n).padStart(64, '0');

const BUS = [{ id: 'q-bus', label: 'Navette', type: 'single_choice', required: true }] as const;
const options = (quota: number | undefined) => [
  { id: 'o-yes', label: 'Oui', priceModifier: 0, ...(quota ? { quota } : {}) },
  { id: 'o-no', label: 'Non', priceModifier: 0 },
];
const ITEMS = [{ ...BUS[0], options: options(2) }];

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

maybe('a quota per option, against PostgreSQL', () => {
  const schema = `option_quota_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: FormsService;
  const told: unknown[][] = [];
  const notices = {
    registerConversionFulfiller: () => undefined,
    afterCommit: async (promoted: unknown[]) => {
      told.push(promoted);
    },
  };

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
    for (let n = 1; n <= 30; n += 1) {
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
        getPaymentAccountId: async () => 'vendor',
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
      {} as any,
      undefined,
      // The waiting list's one notice, recorded the way production's `afterCommit` receives it.
      notices as any
    );
    jest.spyOn(axios, 'post').mockImplementation(async () => ({
      data: {
        ok: true,
        url: 'https://lydia.example/pay/1',
        id: '1'.padStart(32, '0'),
        requestId: '9001',
      },
    }));
    for (const level of ['log', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });

  beforeEach(() => {
    told.length = 0;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  async function makeForm(over: Partial<Form> = {}): Promise<string> {
    const repo = ds.getRepository(Form);
    const form = await repo.save(
      repo.create({
        ownerId: OWNER,
        respondentFields: [], // these cases are about seats and money, not the account join
        title: 'Sortie',
        basePrice: 0,
        currency: 'eur',
        requiresPayment: false,
        associationId: ASSO,
        items: ITEMS,
        ...over,
      } as Partial<Form>)
    );
    return form.id;
  }

  const send = (
    formId: string,
    userId: string,
    pick: string | string[] = 'o-yes',
    extra: Record<string, unknown> = {}
  ) => service.submit(formId, { userId, answers: { 'q-bus': pick }, ...extra } as any);

  const row = async (
    formId: string,
    userId: string,
    status: string,
    over: Record<string, unknown> = {}
  ) => {
    const repo = ds.getRepository(Submission);
    return (
      await repo.save(
        repo.create({
          formId,
          userId,
          answers: { 'q-bus': 'o-yes' },
          paymentStatus: status,
          totalPaid: 0,
          ...over,
        } as Partial<Submission>)
      )
    ).id;
  };

  const statusOf = async (id: string): Promise<string> =>
    (await ds.query(`SELECT "paymentStatus" FROM submissions WHERE id = $1`, [id]))[0]
      .paymentStatus;

  it('refuses the pick that overbooks an option, and still takes the other one', async () => {
    const formId = await makeForm();
    await send(formId, U(1));
    await send(formId, U(2));
    expect(await refusal(send(formId, U(3)))).toEqual({ status: 400, code: 'OPTION_FULL' });
    await send(formId, U(3), 'o-no');
    const check = await service.hasSubmission(formId, U(4));
    expect(check.fullOptions).toEqual([{ itemId: 'q-bus', optionId: 'o-yes' }]);
  });

  it('counts the picks of a multiple choice question, one per element', async () => {
    const formId = await makeForm({
      allowMultipleSubmissions: true,
      items: [
        {
          id: 'q-bus',
          label: 'Navettes',
          type: 'multiple_choice',
          required: true,
          options: options(1),
        },
      ] as any,
    });
    await send(formId, U(1), ['o-no', 'o-yes']);
    expect(await refusal(send(formId, U(2), ['o-yes']))).toEqual({
      status: 400,
      code: 'OPTION_FULL',
    });
    await send(formId, U(2), ['o-no']);
  });

  it('counts the rows that hold a place, and only those', async () => {
    const formId = await makeForm({ items: [{ ...BUS[0], options: options(5) }] as any });
    // Four rows that count: paid, free, cash waiting, an online payment within its hold.
    await row(formId, U(1), 'paid');
    await row(formId, U(2), 'free');
    await row(formId, U(3), 'pending_cash');
    await row(formId, U(4), 'pending');
    // ... and the waiting list: promised a place, so its pick is held.
    await row(formId, U(5), 'waiting');
    // Rows that do not: released, refunded, over capacity, or a payment past its hold.
    await row(formId, U(6), 'cancelled');
    await row(formId, U(7), 'expired');
    await row(formId, U(8), 'refunded');
    await row(formId, U(9), 'paid_over_capacity');
    const lapsed = await row(formId, U(10), 'pending');
    await ds.query(
      `UPDATE submissions SET "paymentRequestedAt" = now() - interval '31 minutes' WHERE id = $1`,
      [lapsed]
    );
    // Five picks of five: full. One fewer and a place is left.
    expect((await service.hasSubmission(formId, U(20))).fullOptions).toEqual([
      { itemId: 'q-bus', optionId: 'o-yes' },
    ]);
    await ds.query(
      `UPDATE submissions SET "paymentStatus" = 'cancelled' WHERE "formId" = $1 AND "userId" = $2`,
      [formId, U(5)]
    );
    expect((await service.hasSubmission(formId, U(20))).fullOptions).toEqual([]);
  });

  it('never counts a retry against itself: the row it reuses is excluded', async () => {
    const formId = await makeForm({
      requiresPayment: true,
      basePrice: 500,
      items: [{ ...BUS[0], options: options(1) }] as any,
    });
    // The quota's only place is this person's own abandoned online payment (a `pending` row).
    const own = await row(formId, U(1), 'pending', {
      totalPaid: 500,
      paymentRequestId: '1'.repeat(32),
    });
    const { assertOptionPlaces } = await import('./option-quota');
    await expect(
      assertOptionPlaces(
        ds.manager,
        formId,
        ITEMS.map((i) => ({ ...i, options: options(1) })) as any,
        { 'q-bus': 'o-yes' },
        {
          exceptSubmissionId: own,
        }
      )
    ).resolves.toBeUndefined();
    // Without the exclusion the same answer is refused: the place is taken.
    await expect(
      assertOptionPlaces(
        ds.manager,
        formId,
        ITEMS.map((i) => ({ ...i, options: options(1) })) as any,
        { 'q-bus': 'o-yes' },
        {}
      )
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'OPTION_FULL' }) });
  });

  it('two concurrent submits for the last place take ONE', async () => {
    const formId = await makeForm({ items: [{ ...BUS[0], options: options(1) }] as any });
    const settled = await Promise.allSettled([
      send(formId, U(1)),
      send(formId, U(2)),
      send(formId, U(3)),
    ]);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    const [{ n }] = await ds.query(
      `SELECT count(*)::int AS n FROM submissions WHERE "formId" = $1`,
      [formId]
    );
    expect(n).toBe(1);
  });

  describe('an answer change', () => {
    it('refuses a switch to a full option, and keeps a pick the person already holds', async () => {
      const formId = await makeForm({
        allowAnswerEdit: true,
        items: [{ ...BUS[0], options: options(1) }] as any,
      });
      const first = await send(formId, U(1)); // takes the one place of "Oui"
      const second = await send(formId, U(2), 'o-no');
      // U(2) wants "Oui": full.
      expect(
        await refusal(
          service.editAnswer(formId, (second as any).submissionId, U(2), { 'q-bus': 'o-yes' })
        )
      ).toEqual({ status: 400, code: 'OPTION_FULL' });
      // U(1) re-sends the same pick: no new place is taken, so no refusal, even though the option is full.
      await expect(
        service.editAnswer(formId, (first as any).submissionId, U(1), { 'q-bus': 'o-yes' })
      ).resolves.toBeDefined();
    });
  });

  describe('a late payment', () => {
    it('lands paid_over_capacity when its option was filled meanwhile, paid when a place is left', async () => {
      const formId = await makeForm({
        requiresPayment: true,
        basePrice: 500,
        items: [{ ...BUS[0], options: options(1) }] as any,
      });
      // The payer's request expired and released the place; somebody else took it.
      const late = await row(formId, U(1), 'expired', { totalPaid: 500 });
      await row(formId, U(2), 'paid');
      await service.markPaid(late);
      expect(await statusOf(late)).toBe('paid_over_capacity');
      takeLogged(
        'error',
        /^\[Forms\] Late payment on submission .* is full \(quota 1\) - paid over capacity, refund owed$/
      );
      takeLogged('warn', /^\[Forms\] Payment on submission .* landed OVER CAPACITY .*$/);
      takeLogged('error', /^\[PurchaseRecord\] submission .* NO Business .*$/);

      // With a place left, the same late payment is a registration.
      const free = await makeForm({
        requiresPayment: true,
        basePrice: 500,
        items: [{ ...BUS[0], options: options(2) }] as any,
      });
      const ok = await row(free, U(3), 'expired', { totalPaid: 500 });
      await row(free, U(4), 'paid');
      await service.markPaid(ok);
      expect(await statusOf(ok)).toBe('paid');
      takeLogged('error', /^\[PurchaseRecord\] submission .* NO Business .*$/);
    });
  });
  describe('a row that holds no place re-enters the count through ONE door', () => {
    // Online, charged, with a cash deadline, and NO cap on the form: the option's quota alone refuses.
    const paidForm = (quota = 1) =>
      makeForm({
        requiresPayment: true,
        basePrice: 500,
        allowCashPayment: true,
        cashPaymentExpiryDays: 3,
        items: [{ ...BUS[0], options: options(quota) }] as any,
      });

    // A released online answer as a real submit leaves it (its quote snapshot included), its request
    // gone with the hold: the row a person resumes or switches to cash.
    const released = async (formId: string, userId: string): Promise<string> => {
      const sent: any = await send(formId, userId, 'o-yes', { payerEmail: 'a@example.org' });
      await ds.query(
        `UPDATE submissions SET "paymentStatus" = 'expired', "paymentRequestId" = NULL, "stripeSessionId" = NULL,
           "lydiaOrderRef" = NULL, "lydiaVendorToken" = NULL WHERE id = $1`,
        [sent.submissionId]
      );
      return sent.submissionId;
    };

    it('resumePayment: an expired answer paid again is refused over a full option, allowed with a place', async () => {
      const formId = await paidForm();
      const gone = await released(formId, U(1));
      const taker = await row(formId, U(2), 'paid', { totalPaid: 500 });
      expect(
        await refusal(service.resumePayment(gone, U(1), { payerEmail: 'a@example.org' }))
      ).toEqual({ status: 400, code: 'OPTION_FULL' });
      expect(await statusOf(gone)).toBe('expired');
      await ds.query(`UPDATE submissions SET "paymentStatus" = 'cancelled' WHERE id = $1`, [taker]);
      await service.resumePayment(gone, U(1), { payerEmail: 'a@example.org' });
      expect(await statusOf(gone)).toBe('pending');
    });

    // The row a payer holds mid-payment, as a real submit leaves it: live `pending`, naming its request
    // (and the Business it was issued to). `lapse` moves its hold past the 30 minutes.
    const lapse = (id: string) =>
      ds.query(
        `UPDATE submissions SET "paymentRequestedAt" = now() - interval '31 minutes' WHERE id = $1`,
        [id]
      );

    it('resumePayment: a hold that lapses DURING the settle asks for the option and the form again', async () => {
      // The option: the quota is taken by somebody else while the call to Lydia lasts.
      const formId = await paidForm();
      const sent: any = await send(formId, U(1), 'o-yes', { payerEmail: 'a@example.org' });
      (axios.post as jest.Mock).mockImplementationOnce(async () => {
        await lapse(sent.submissionId);
        await row(formId, U(2), 'paid', { totalPaid: 500 });
        return { data: { outcome: 'cancelled' } };
      });
      expect(
        await refusal(
          service.resumePayment(sent.submissionId, U(1), { payerEmail: 'a@example.org' })
        )
      ).toEqual({ status: 400, code: 'OPTION_FULL' });
      // The form: the last place goes the same way.
      const capped = await makeForm({
        requiresPayment: true,
        basePrice: 500,
        maxSubmissions: 1,
        items: [{ ...BUS[0], options: options(undefined) }] as any,
      });
      const first: any = await send(capped, U(3), 'o-yes', { payerEmail: 'a@example.org' });
      (axios.post as jest.Mock).mockImplementationOnce(async () => {
        await lapse(first.submissionId);
        await row(capped, U(4), 'paid', { totalPaid: 500 });
        return { data: { outcome: 'cancelled' } };
      });
      expect(
        await refusal(
          service.resumePayment(first.submissionId, U(3), { payerEmail: 'a@example.org' })
        )
      ).toEqual({ status: 400, code: 'FORM_FULL' });
    });

    describe('the settle speaks first over a full option', () => {
      const expiredWithRequest = async (formId: string, userId: string) => {
        const sent: any = await send(formId, userId, 'o-yes', { payerEmail: 'a@example.org' });
        await ds.query(`UPDATE submissions SET "paymentStatus" = 'expired' WHERE id = $1`, [
          sent.submissionId,
        ]);
        return sent.submissionId as string;
      };

      it('a request read PAID is recorded (over capacity), never refused as full', async () => {
        const formId = await paidForm();
        const gone = await expiredWithRequest(formId, U(1));
        await row(formId, U(2), 'paid', { totalPaid: 500 });
        (axios.post as jest.Mock).mockImplementationOnce(async () => ({ data: { state: 'paid' } }));
        const out: any = await service.resumePayment(gone, U(1), { payerEmail: 'a@example.org' });
        expect(out).toEqual({ submissionId: gone, alreadyPaid: true });
        expect(await statusOf(gone)).toBe('paid_over_capacity');
        takeLogged(
          'error',
          /^\[Forms\] Late payment on submission .* is full \(quota 1\) - paid over capacity, refund owed$/
        );
        takeLogged('warn', /^\[Forms\] Payment on submission .* landed OVER CAPACITY .*$/);
      });

      it('a request that can never be read is PREVIOUS_PAYMENT_UNVERIFIED, no promise of a wait', async () => {
        const formId = await paidForm();
        const gone = await expiredWithRequest(formId, U(1));
        await ds.query(`UPDATE submissions SET "stripeSessionId" = NULL WHERE id = $1`, [gone]);
        await row(formId, U(2), 'paid', { totalPaid: 500 });
        expect(
          await refusal(service.resumePayment(gone, U(1), { payerEmail: 'a@example.org' }))
        ).toEqual({ status: 409, code: 'PREVIOUS_PAYMENT_UNVERIFIED' });
        takeLogged(
          'warn',
          /^\[Forms\] submission .*: refused OPTION_FULL, but its request can NEVER be read \(no request_uuid\).*$/
        );
        expect(await statusOf(gone)).toBe('expired');
      });

      it('a request read open still refuses OPTION_FULL, and an unreadable one is PREVIOUS_PAYMENT_OPEN', async () => {
        const formId = await paidForm();
        const gone = await expiredWithRequest(formId, U(1));
        await row(formId, U(2), 'paid', { totalPaid: 500 });
        (axios.post as jest.Mock).mockImplementationOnce(async () => ({ data: { state: 'open' } }));
        expect(
          await refusal(service.resumePayment(gone, U(1), { payerEmail: 'a@example.org' }))
        ).toEqual({ status: 400, code: 'OPTION_FULL' });
        (axios.post as jest.Mock).mockRejectedValueOnce(new Error('core is down'));
        expect(
          await refusal(service.resumePayment(gone, U(1), { payerEmail: 'a@example.org' }))
        ).toEqual({ status: 409, code: 'PREVIOUS_PAYMENT_OPEN' });
        takeLogged(
          'warn',
          /^\[Forms\] submission .*: previous payment request still open \(core is down\) - refused$/
        );
        expect(await statusOf(gone)).toBe('expired');
      });
    });

    it('switchToCash: a lapsed seat re-taken is refused over a full option, on an uncapped form', async () => {
      const formId = await paidForm();
      const gone = await released(formId, U(1));
      const taker = await row(formId, U(2), 'pending_cash', {
        totalPaid: 500,
        paymentMethod: 'cash',
      });
      expect(
        await refusal(service.switchToCash({ kind: 'member', submissionId: gone, userId: U(1) }))
      ).toEqual({ status: 400, code: 'OPTION_FULL' });
      expect(await statusOf(gone)).toBe('expired');
      await ds.query(`UPDATE submissions SET "paymentStatus" = 'cancelled' WHERE id = $1`, [taker]);
      await service.switchToCash({ kind: 'member', submissionId: gone, userId: U(1) });
      expect(await statusOf(gone)).toBe('pending_cash');
    });

    it('a waiting answer whose paid twin cannot convert STAYS waiting, and the next in line is promoted', async () => {
      const formId = await makeForm({
        maxSubmissions: 5,
        waitlistEnabled: true,
        items: [{ ...BUS[0], options: options(1) }] as any,
      });
      // Over capacity on "Oui" (somebody else holds the one place); the same person waits with "Non".
      const over = await row(formId, U(1), 'paid_over_capacity', { totalPaid: 500 });
      const waiting = await row(formId, U(1), 'waiting', {
        answers: { 'q-bus': 'o-no' },
        waitlistOrder: '1',
      });
      const next = await row(formId, U(3), 'waiting', {
        answers: { 'q-bus': 'o-no' },
        waitlistOrder: '2',
      });
      const taker = await row(formId, U(2), 'paid', { totalPaid: 500 });
      const logger = { log: jest.fn(), debug: jest.fn(), warn: jest.fn() };
      const promoted = await ds.transaction((m) =>
        promoteFromWaitlist(m, formId, 'refund', logger as any, async () => true)
      );
      // The head stays (nobody is asked to pay twice, a refund is owed), the next in line is promoted.
      expect(promoted.map((p) => p.submissionId)).toEqual([next]);
      expect(await statusOf(waiting)).toBe('waiting');
      expect(await statusOf(over)).toBe('paid_over_capacity');
      expect(await statusOf(next)).toBe('free');
      // Said at debug on each pass, never accused again: the refund is accused once, where it landed.
      expect(logger.debug).toHaveBeenCalledWith(expect.stringMatching(/STAYS waiting/));
      expect(logger.warn).not.toHaveBeenCalled();
      // By hand, the manager is refused with a typed answer, nothing moves.
      const waitingRow = await ds.getRepository(Submission).findOneByOrFail({ id: waiting });
      expect(await ds.transaction((m) => planPromotion(m, waitingRow, logger))).toEqual({
        stay: 'paid-twin-full',
      });
      // By hand, the manager is told why: this person paid, a refund is owed.
      expect(await refusal(service.promoteByHand(formId, waiting, OWNER, false))).toEqual({
        status: 409,
        code: 'WAITLIST_PAID_TWIN_FULL',
      });
      expect(await statusOf(waiting)).toBe('waiting');
      // A place left on the option: the conversion goes through, the waiting twin leaves with it.
      await ds.query(`UPDATE submissions SET "paymentStatus" = 'cancelled' WHERE id = $1`, [taker]);
      expect(await ds.transaction((m) => planPromotion(m, waitingRow, logger))).toEqual({
        status: 'paid',
        paidRowId: over,
      });
    });

    it('a waiting answer holds no place of an option while its twin is paid over capacity', async () => {
      const formId = await makeForm({
        maxSubmissions: 5,
        waitlistEnabled: true,
        items: [{ ...BUS[0], options: options(1) }] as any,
      });
      await row(formId, U(1), 'paid_over_capacity', { totalPaid: 500 });
      const waiting = await row(formId, U(1), 'waiting', { waitlistOrder: '1' });
      // Nobody else holds "Oui": the waiting pick is not a phantom place ...
      expect((await service.hasSubmission(formId, U(9))).fullOptions).toEqual([]);
      // The manager's list says it: this waiting answer cannot be seated, a refund is owed.
      const listed = (await service.getSubmissions(formId)) as any[];
      expect(listed.find((s) => s.id === waiting)?.paidTwinOverCapacity).toBe(true);
      // ... and it counts again once it has no twin that owes a refund.
      await ds.query(
        `UPDATE submissions SET "paymentStatus" = 'refunded' WHERE "formId" = $1 AND "paymentStatus" = 'paid_over_capacity'`,
        [formId]
      );
      expect((await service.hasSubmission(formId, U(9))).fullOptions).toEqual([
        { itemId: 'q-bus', optionId: 'o-yes' },
      ]);
      expect(
        ((await service.getSubmissions(formId)) as any[]).find((s) => s.id === waiting)
          ?.paidTwinOverCapacity
      ).toBe(false);
      expect(await statusOf(waiting)).toBe('waiting');
    });

    it('a waiting answer whose own option filled while it waited stays waiting, twin or not', async () => {
      const formId = await makeForm({
        maxSubmissions: 5,
        waitlistEnabled: true,
        items: [{ ...BUS[0], options: options(1) }] as any,
      });
      await row(formId, U(2), 'paid', { totalPaid: 500 });
      const waiting = await row(formId, U(1), 'waiting', { waitlistOrder: '1' });
      const waitingRow = await ds.getRepository(Submission).findOneByOrFail({ id: waiting });
      const logger = { warn: jest.fn(), debug: jest.fn() };
      expect(await ds.transaction((m) => planPromotion(m, waitingRow, logger))).toEqual({
        stay: 'option-full',
      });
      // By hand, the same plain refusal: nothing was paid, so no refund is claimed.
      expect(await refusal(service.promoteByHand(formId, waiting, OWNER, false))).toEqual({
        status: 409,
        code: 'WAITLIST_OPTION_FULL',
      });
    });

    it('an answer change that frees a limited option promotes the waiting list in the same step', async () => {
      const formId = await makeForm({
        maxSubmissions: 5,
        waitlistEnabled: true,
        allowAnswerEdit: true,
        items: [{ ...BUS[0], options: options(1) }] as any,
      });
      const holder: any = await send(formId, U(1)); // takes the one place of "Oui"
      const waiting = await row(formId, U(3), 'waiting', { waitlistOrder: '1' });
      // The waiting answer wants "Oui" too: its option is full, so it stays waiting.
      await service.promoteWaitlist(formId, 'by-hand');
      expect(await statusOf(waiting)).toBe('waiting');
      // The holder moves to "Non": the place of "Oui" is free, the waiting answer is promoted.
      await service.editAnswer(formId, holder.submissionId, U(1), { 'q-bus': 'o-no' });
      expect(await statusOf(waiting)).toBe('free');
      // The promotion is told exactly once, through the notifier the harness wires.
      expect(told).toHaveLength(1);
    });

    it('a row that already holds its seat is never refused by a quota lowered afterwards', async () => {
      const formId = await paidForm();
      // Two live picks of a one-place option (the manager lowered the quota after both were taken).
      const sent: any = await send(formId, U(1), 'o-yes', { payerEmail: 'a@example.org' });
      const held = sent.submissionId as string;
      await ds.query(
        `UPDATE submissions SET "paymentStatus" = 'payment_due', "paymentRequestId" = NULL,
           "stripeSessionId" = NULL, "lydiaOrderRef" = NULL, "lydiaVendorToken" = NULL,
           "paymentRequestedAt" = now(), "promotedAt" = now() WHERE id = $1`,
        [held]
      );
      await row(formId, U(2), 'paid', { totalPaid: 500 });
      const err = await service
        .resumePayment(held, U(1), { payerEmail: 'a@example.org' })
        .then(() => null)
        .catch((e) => e);
      expect(err?.getResponse?.()?.code).not.toBe('OPTION_FULL');
    });
  });

  it('a hidden conditional answer takes no place and is never refused', async () => {
    const formId = await makeForm({
      items: [
        {
          id: 'q-gate',
          label: 'Tu viens ?',
          type: 'single_choice',
          required: true,
          options: [
            { id: 'g-yes', label: 'Oui', priceModifier: 0 },
            { id: 'g-no', label: 'Non', priceModifier: 0 },
          ],
        },
        {
          id: 'q-bus',
          label: 'Navette',
          type: 'single_choice',
          required: false,
          dependsOn: 'q-gate',
          dependsValue: 'g-yes',
          options: options(1),
        },
      ] as any,
    });
    await row(formId, U(1), 'paid'); // takes the one place of "Oui"
    // "Non" to the gate hides the bus question: its stale pick is neither counted nor refused ...
    const hidden: any = await service.submit(formId, {
      userId: U(2),
      answers: { 'q-gate': 'g-no', 'q-bus': 'o-yes' },
    } as any);
    expect(
      (await ds.query(`SELECT answers FROM submissions WHERE id = $1`, [hidden.submissionId]))[0]
        .answers
    ).toEqual({ 'q-gate': 'g-no' });
    // ... and the place it did not take is still the full option's: a visible pick is refused.
    expect(
      await refusal(
        service.submit(formId, {
          userId: U(3),
          answers: { 'q-gate': 'g-yes', 'q-bus': 'o-yes' },
        } as any)
      )
    ).toEqual({ status: 400, code: 'OPTION_FULL' });
  });

  it('refuses a quota added to an anonymous form by an update, judged on the merged state', async () => {
    const formId = await makeForm({
      anonymous: true,
      items: [{ ...BUS[0], options: options(undefined) }] as any,
    });
    const dto = { title: 'Sortie', items: [{ ...BUS[0], options: options(3) }] } as any;
    expect(await refusal(service.update(formId, dto, OWNER, false))).toEqual({
      status: 400,
      code: 'FORM_ANONYMOUS_OPTION_QUOTA',
    });
  });
  // A MENU PER GUEST (`guest-menu.ts`): the option of each seat is its own, counted one place per seat.
  describe('a menu per guest', () => {
    const MENU = [{ ...BUS[0], quotaPerGuest: true, options: options(2) }];
    const names = (n: number) => Array.from({ length: n }, (_, i) => `Guest ${i + 1}`);
    const party = (formId: string, userId: string, picks: string[]) =>
      service.submit(formId, {
        userId,
        answers: { 'q-bus': picks },
        seats: picks.length,
        seatNames: picks.length > 1 ? names(picks.length - 1) : undefined,
      } as any);
    const menuForm = (over: Partial<Form> = {}) =>
      makeForm({ items: MENU as any, maxSeatsPerAnswer: 4, allowAnswerEdit: true, ...over });

    it('counts one place per guest, not one per party', async () => {
      const formId = await menuForm();
      await party(formId, U(1), ['o-yes', 'o-no', 'o-no']);
      // Two guests of this party want o-yes: 1 taken + 2 > 2.
      expect(await refusal(party(formId, U(2), ['o-yes', 'o-yes']))).toEqual({
        status: 400,
        code: 'OPTION_FULL',
      });
      await party(formId, U(2), ['o-yes', 'o-no']);
      expect((await service.hasSubmission(formId, U(9))).fullOptions).toEqual([
        { itemId: 'q-bus', optionId: 'o-yes' },
      ]);
    });

    it('stores a list of one option per seat, and a string for one seat as a one-element list', async () => {
      const formId = await menuForm();
      const sent = await service.submit(formId, {
        userId: U(1),
        answers: { 'q-bus': 'o-no' },
      } as any);
      expect(
        (
          await ds.query(`SELECT answers FROM submissions WHERE id = $1`, [
            (sent as any).submissionId,
          ])
        )[0].answers
      ).toEqual({ 'q-bus': ['o-no'] });
    });

    it('refuses a list that does not match the seats or names an unknown option', async () => {
      const formId = await menuForm();
      const bad = (answers: unknown, seats: number) =>
        service.submit(formId, {
          userId: U(3),
          answers: { 'q-bus': answers },
          seats,
          seatNames: seats > 1 ? names(seats - 1) : undefined,
        } as any);
      for (const [answers, seats] of [
        [['o-yes'], 2],
        [['o-yes', 'o-no', 'o-no'], 2],
        [['o-yes', 'o-nope'], 2],
        ['o-yes', 2],
      ] as const) {
        expect((await refusal(bad(answers, seats))).code).toBe('FORM_ANSWER_NOT_AN_OPTION');
      }
    });

    it('lets two parties race for the last two places: exactly one wins', async () => {
      const formId = await menuForm({ maxSubmissions: 20 });
      const results = await Promise.allSettled([
        party(formId, U(1), ['o-yes', 'o-yes']),
        party(formId, U(2), ['o-yes', 'o-yes']),
        party(formId, U(3), ['o-yes', 'o-yes']),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const [{ n }] = await ds.query(
        `SELECT count(*)::int AS n FROM submissions WHERE "formId" = $1`,
        [formId]
      );
      expect(n).toBe(1);
    });

    it('an edit that moves a guest onto a full option is refused; reordering the same picks is not', async () => {
      const formId = await menuForm();
      const mine = (await party(formId, U(1), ['o-yes', 'o-no'])) as any;
      await party(formId, U(2), ['o-yes', 'o-no']);
      // o-yes is full (2 of 2). Swapping the seats keeps one o-yes: no new place.
      await service.editAnswer(formId, mine.submissionId, U(1), { 'q-bus': ['o-no', 'o-yes'] });
      // Taking a second o-yes is a new place of a full option.
      expect(
        await refusal(
          service.editAnswer(formId, mine.submissionId, U(1), { 'q-bus': ['o-yes', 'o-yes'] })
        )
      ).toEqual({ status: 400, code: 'OPTION_FULL' });
      // Moving a guest OFF o-yes always works and frees the place.
      await service.editAnswer(formId, mine.submissionId, U(1), { 'q-bus': ['o-no', 'o-no'] });
      expect((await service.hasSubmission(formId, U(9))).fullOptions).toEqual([]);
    });

    it('a refunded or cancelled answer frees every place of its guests; a waiting one holds them', async () => {
      const formId = await menuForm();
      const rowOf = (userId: string, status: string, picks: string[]) =>
        row(formId, userId, status, { answers: { 'q-bus': picks }, seats: picks.length });
      const refunded = await rowOf(U(1), 'refunded', ['o-yes', 'o-yes']);
      expect((await service.hasSubmission(formId, U(9))).fullOptions).toEqual([]);
      const waiting = await rowOf(U(2), 'waiting', ['o-yes', 'o-yes']);
      expect((await service.hasSubmission(formId, U(9))).fullOptions).toEqual([
        { itemId: 'q-bus', optionId: 'o-yes' },
      ]);
      await ds.query(`UPDATE submissions SET "paymentStatus" = 'cancelled' WHERE id = $1`, [
        waiting,
      ]);
      expect((await service.hasSubmission(formId, U(9))).fullOptions).toEqual([]);
      expect(await statusOf(refunded)).toBe('refunded');
    });

    it('an UNMARKED question refuses a list, on submit and on edit, and counts a stored short list as seats', async () => {
      const formId = await makeForm({ maxSeatsPerAnswer: 4, allowAnswerEdit: true });
      expect((await refusal(party(formId, U(1), ['o-no'].concat(['o-no', 'o-no'])))).code).toBe(
        'FORM_ANSWER_NOT_AN_OPTION'
      );
      const sent = (await service.submit(formId, {
        userId: U(2),
        answers: { 'q-bus': 'o-no' },
        seats: 3,
        seatNames: names(2),
      } as any)) as any;
      expect(
        (await refusal(service.editAnswer(formId, sent.submissionId, U(2), { 'q-bus': ['o-no'] })))
          .code
      ).toBe('FORM_ANSWER_NOT_AN_OPTION');
      // A short list a row already holds (inserted directly) counts the whole party: 3 of quota 2 -> full.
      await row(formId, U(3), 'paid', { answers: { 'q-bus': ['o-yes'] }, seats: 3 });
      expect((await service.hasSubmission(formId, U(9))).fullOptions).toEqual([
        { itemId: 'q-bus', optionId: 'o-yes' },
      ]);
    });

    it('a legacy string on a marked question counts the whole party (seats places)', async () => {
      const formId = await menuForm();
      // Stored before the mark was switched on: a party of two that picked o-yes once.
      await row(formId, U(1), 'paid', { answers: { 'q-bus': 'o-yes' }, seats: 2 });
      expect((await service.hasSubmission(formId, U(9))).fullOptions).toEqual([
        { itemId: 'q-bus', optionId: 'o-yes' },
      ]);
    });

    it('flipping the mark on and off over stored rows keeps every count', async () => {
      const formId = await makeForm({ items: ITEMS as any, maxSeatsPerAnswer: 4 });
      const setMark = (on: boolean) =>
        ds.query(`UPDATE forms SET items = $2::jsonb WHERE id = $1`, [
          formId,
          JSON.stringify([
            { ...BUS[0], ...(on ? { quotaPerGuest: true } : {}), options: options(4) },
          ]),
        ]);
      await setMark(false);
      // A string on 2 seats (2 places) and a list from an earlier life of the mark (2 places).
      await row(formId, U(1), 'paid', { answers: { 'q-bus': 'o-yes' }, seats: 2 });
      await row(formId, U(2), 'paid', { answers: { 'q-bus': ['o-yes', 'o-yes'] }, seats: 2 });
      for (const on of [false, true, false]) {
        await setMark(on);
        expect((await service.hasSubmission(formId, U(9))).fullOptions).toEqual([
          { itemId: 'q-bus', optionId: 'o-yes' },
        ]);
      }
    });

    it('an edit that moves a guest off an option still picked by another seat promotes the waiting party', async () => {
      const formId = await menuForm({ maxSubmissions: 3 });
      const mine = (await party(formId, U(1), ['o-yes', 'o-yes'])) as any;
      // A waiting party that promised o-yes once: option full (2 of 2), so it holds no place yet.
      const waiting = await row(formId, U(2), 'waiting', {
        answers: { 'q-bus': ['o-yes'] },
        seats: 1,
      });
      await service.editAnswer(formId, mine.submissionId, U(1), { 'q-bus': ['o-yes', 'o-no'] });
      expect(told).toHaveLength(1);
      // o-yes keeps one pick of the party, yet one place was freed: the line moved.
      expect(await statusOf(waiting)).not.toBe('waiting');
    });

    it('a question not marked keeps the whole-party rule (seats places of its one option)', async () => {
      const formId = await makeForm({ maxSeatsPerAnswer: 4 });
      await service.submit(formId, {
        userId: U(1),
        answers: { 'q-bus': 'o-yes' },
        seats: 2,
        seatNames: names(1),
      } as any);
      expect((await service.hasSubmission(formId, U(9))).fullOptions).toEqual([
        { itemId: 'q-bus', optionId: 'o-yes' },
      ]);
    });
  });
});
