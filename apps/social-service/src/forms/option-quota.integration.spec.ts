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
      {} as any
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

  const send = (formId: string, userId: string, pick: string | string[] = 'o-yes') =>
    service.submit(formId, { userId, answers: { 'q-bus': pick } } as any);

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
});
