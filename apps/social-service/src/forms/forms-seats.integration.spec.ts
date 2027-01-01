/**
 * SEATS PER ANSWER (G-SEATS) AND THE EARLY-BIRD PRICE (G-DATEPRICE), against a REAL PostgreSQL.
 *
 * `FormsService` runs for real. What only a database shows: capacity is the SUM of seats under the
 * form's seat lock (concurrent submits for the last seats take what fits, never more), the waiting
 * list promotes by free SEATS and is blocked by a head that does not fit, a late payment of a
 * multi-seat answer lands over capacity when its seats no longer fit, and the early-bird percent is
 * frozen on the row at the send (judged on the database clock) and read back by a resume.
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
import { FormsService } from './forms.service';
import { promoteFromWaitlist } from './waitlist';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const ASSO = '00000000-0000-4000-8000-0000000000b1';
const OWNER = 'o'.repeat(64);
const U = (n: number) => String(n).padStart(64, '0');

const ITEMS = [{ id: 'q-name', label: 'Nom', type: 'short_text', required: false }];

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

maybe('seats per answer and the early-bird price, against PostgreSQL', () => {
  const schema = `seats_it_${Math.random().toString(36).slice(2, 10)}`;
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

  const quiet = { log: () => undefined, debug: () => undefined, warn: () => undefined } as any;
  const send = (formId: string, userId: string, extra: Record<string, unknown> = {}) =>
    service.submit(formId, { userId, answers: { 'q-name': 'x' }, ...extra } as any);
  const names = (n: number) => Array.from({ length: n }, (_, i) => `Guest ${i + 1}`);
  /** Takes the warn and error lines these scenarios are ABOUT (the guard fails any other). */
  const settleLogs = () => {
    takeLogged('warn', /more than the whole capacity/, { min: 0, max: 50 });
    takeLogged('warn', /landed OVER CAPACITY/, { min: 0, max: 50 });
    takeLogged('error', /NO Business/, { min: 0, max: 50 });
    takeLogged('error', /OVER CAPACITY|over capacity/, { min: 0, max: 50 });
  };
  const seatsOf = async (formId: string): Promise<number> =>
    (
      await ds.query(
        `SELECT coalesce(sum(seats), 0)::int AS n FROM submissions WHERE "formId" = $1`,
        [formId]
      )
    )[0].n;

  it('stores the seats and the guests of an answer, and counts them in the capacity', async () => {
    const formId = await makeForm({ maxSubmissions: 5, maxSeatsPerAnswer: 3 });
    await send(formId, U(1), { seats: 3, seatNames: names(2) });
    const [stored] = await ds.query(
      `SELECT seats, "seatNames" FROM submissions WHERE "formId" = $1`,
      [formId]
    );
    expect(stored.seats).toBe(3);
    expect(stored.seatNames).toEqual(['Guest 1', 'Guest 2']);
    // 2 seats left: a party of 3 is refused as full, a party of 2 fits.
    expect(await refusal(send(formId, U(2), { seats: 3, seatNames: names(2) }))).toMatchObject({
      code: 'FORM_FULL',
    });
    await send(formId, U(3), { seats: 2, seatNames: names(1) });
    expect(await seatsOf(formId)).toBe(5);
    expect(await refusal(send(formId, U(4)))).toMatchObject({ code: 'FORM_FULL' });
  });

  it('refuses more seats than the form allows, as a typed 400', async () => {
    const formId = await makeForm({ maxSubmissions: 20, maxSeatsPerAnswer: 2 });
    expect(await refusal(send(formId, U(1), { seats: 3, seatNames: names(2) }))).toEqual({
      status: 400,
      code: 'FORM_SEATS_INVALID',
    });
    expect(await seatsOf(formId)).toBe(0);
  });

  it('refuses a party larger than the whole capacity, as a typed 400, whatever the form allows', async () => {
    const formId = await makeForm({
      maxSubmissions: 4,
      maxSeatsPerAnswer: 10,
      waitlistEnabled: true,
    });
    expect(
      await refusal(send(formId, U(1), { seats: 6, seatNames: names(5), joinWaitlist: true }))
    ).toEqual({ status: 400, code: 'FORM_SEATS_INVALID' });
    expect(await seatsOf(formId)).toBe(0);
  });

  it('a waiting party larger than the capacity never blocks the line behind it', async () => {
    const formId = await makeForm({
      maxSubmissions: 8,
      maxSeatsPerAnswer: 6,
      waitlistEnabled: true,
    });
    const first = await send(formId, U(1), { seats: 6, seatNames: names(5) });
    await send(formId, U(2), { seats: 6, seatNames: names(5), joinWaitlist: true });
    const tail = await send(formId, U(3), { joinWaitlist: true });
    // The capacity falls under the waiting party (a row older than the save-time refusal), then seats free.
    await ds.query(`UPDATE forms SET "maxSubmissions" = 4 WHERE id = $1`, [formId]);
    await ds.query(`UPDATE submissions SET "paymentStatus" = 'cancelled' WHERE id = $1`, [
      (first as any).submissionId,
    ]);
    const promoted = await ds.transaction((m) =>
      promoteFromWaitlist(m, formId, 'submit', quiet, async () => true)
    );
    // The party of 6 can never fit 4 seats: skipped. The single answer behind it is promoted.
    expect(promoted.map((p) => p.submissionId)).toEqual([(tail as any).submissionId]);
    settleLogs();
  });

  it('concurrent parties never take more seats than the form has', async () => {
    const formId = await makeForm({ maxSubmissions: 7, maxSeatsPerAnswer: 3 });
    // Six parties of 3 for 7 seats: at most two fit (3 + 3), the last seat stays free.
    const settled = await Promise.allSettled(
      [1, 2, 3, 4, 5, 6].map((n) => send(formId, U(n), { seats: 3, seatNames: names(2) }))
    );
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(2);
    expect(await seatsOf(formId)).toBe(6);
  });

  it('a waiting party keeps its seats, and the list is blocked by a head that does not fit', async () => {
    const formId = await makeForm({
      maxSubmissions: 4,
      maxSeatsPerAnswer: 3,
      waitlistEnabled: true,
    });
    const a = await send(formId, U(1), { seats: 3, seatNames: names(2) });
    // 1 seat left: a party of 3 waits, then a single answer behind it also waits (the form is "full" while someone waits).
    const head = await send(formId, U(2), { seats: 3, seatNames: names(2), joinWaitlist: true });
    const tail = await send(formId, U(3), { joinWaitlist: true });
    const status = async (r: any) =>
      (
        await ds.query(`SELECT "paymentStatus", seats FROM submissions WHERE id = $1`, [
          r.submissionId,
        ])
      )[0];
    expect(await status(head)).toMatchObject({ paymentStatus: 'waiting', seats: 3 });
    expect(await status(tail)).toMatchObject({ paymentStatus: 'waiting', seats: 1 });
    // One seat frees: the head needs 3, so NOBODY is promoted, the single answer behind included.
    await ds.query(`UPDATE submissions SET "paymentStatus" = 'cancelled' WHERE id = $1`, [
      (a as any).submissionId,
    ]);
    let promoted = await ds.transaction((m) =>
      promoteFromWaitlist(m, formId, 'submit', quiet, async () => true)
    );
    // The cancelled party freed 3 seats + 1 left = 4: the head (3) fits, then the single (1) fits.
    expect(promoted).toHaveLength(2);
    promoted = await ds.transaction((m) =>
      promoteFromWaitlist(m, formId, 'submit', quiet, async () => true)
    );
    expect(promoted).toHaveLength(0);
  });

  it('the list does not skip a head that does not fit to promote a smaller answer behind it', async () => {
    const formId = await makeForm({
      maxSubmissions: 4,
      maxSeatsPerAnswer: 3,
      waitlistEnabled: true,
    });
    await send(formId, U(1), { seats: 3, seatNames: names(2) });
    await send(formId, U(2), { seats: 1 });
    // Full (4/4). Two waiting: a party of 3 first, a single behind it.
    const head = await send(formId, U(3), { seats: 3, seatNames: names(2), joinWaitlist: true });
    const tail = await send(formId, U(4), { joinWaitlist: true });
    // The single answer U(2) leaves: 1 seat free, the head needs 3.
    await ds.query(
      `UPDATE submissions SET "paymentStatus" = 'cancelled' WHERE "userId" = $1 AND "formId" = $2`,
      [U(2), formId]
    );
    const promoted = await ds.transaction((m) =>
      promoteFromWaitlist(
        m,
        formId,
        'submit',
        { log: () => undefined, debug: () => undefined, warn: () => undefined } as any,
        async () => true
      )
    );
    expect(promoted).toHaveLength(0);
    const waiting = await ds.query(
      `SELECT id FROM submissions WHERE "formId" = $1 AND "paymentStatus" = 'waiting'`,
      [formId]
    );
    expect(
      waiting.map((r: any) => r.id as string).sort((x: string, y: string) => x.localeCompare(y))
    ).toEqual(
      [(head as any).submissionId, (tail as any).submissionId].sort((x: string, y: string) =>
        x.localeCompare(y)
      )
    );
  });

  it('a late payment of a party whose seats no longer fit lands over capacity, and one that fits is paid', async () => {
    const formId = await makeForm({
      maxSubmissions: 3,
      maxSeatsPerAnswer: 3,
      requiresPayment: true,
      basePrice: 1000,
    });
    const repo = ds.getRepository(Submission);
    const mk = async (userId: string, status: string, seats: number) =>
      (
        await repo.save(
          repo.create({
            formId,
            userId,
            answers: {},
            paymentStatus: status,
            totalPaid: 1000 * seats,
            seats,
            seatNames: seats > 1 ? names(seats - 1) : null,
          } as Partial<Submission>)
        )
      ).id;
    // The party's request expired and released its 3 seats; somebody else took one meanwhile.
    const late = await mk(U(1), 'expired', 3);
    await mk(U(2), 'paid', 1);
    await service.markPaid(late);
    const status = async (id: string) =>
      (await ds.query(`SELECT "paymentStatus" FROM submissions WHERE id = $1`, [id]))[0]
        .paymentStatus;
    expect(await status(late)).toBe('paid_over_capacity');
    settleLogs();
    // A party of 2 in the same state fits the 2 seats left.
    const roomy = await makeForm({
      maxSubmissions: 3,
      maxSeatsPerAnswer: 3,
      requiresPayment: true,
      basePrice: 1000,
    });
    const fits = (
      await repo.save(
        repo.create({
          formId: roomy,
          userId: U(3),
          answers: {},
          paymentStatus: 'expired',
          totalPaid: 2000,
          seats: 2,
          seatNames: names(1),
        } as Partial<Submission>)
      )
    ).id;
    await repo.save(
      repo.create({
        formId: roomy,
        userId: U(4),
        answers: {},
        paymentStatus: 'paid',
        totalPaid: 1000,
      } as Partial<Submission>)
    );
    await service.markPaid(fits);
    expect(await status(fits)).toBe('paid');
    settleLogs();
  });

  describe('the early-bird price', () => {
    const FUTURE = new Date(Date.now() + 24 * 3600 * 1000);
    const PAST = new Date(Date.now() - 24 * 3600 * 1000);

    it('charges the discounted total before the instant, freezes the percent, multiplies by the seats', async () => {
      const formId = await makeForm({
        requiresPayment: true,
        basePrice: 2000,
        maxSeatsPerAnswer: 2,
        earlyBirdEndsAt: FUTURE,
        earlyBirdPercent: 25,
      });
      await send(formId, U(1), { seats: 2, seatNames: names(1) });
      const [stored] = await ds.query(
        `SELECT "totalPaid", seats, "earlyBirdPercent" FROM submissions WHERE "formId" = $1`,
        [formId]
      );
      // 2000 cents less 25% = 1500, for two seats = 3000.
      expect(stored).toEqual({ totalPaid: 3000, seats: 2, earlyBirdPercent: 25 });
    });

    it('charges the full price after the instant and stores no percent', async () => {
      const formId = await makeForm({
        requiresPayment: true,
        basePrice: 2000,
        earlyBirdEndsAt: PAST,
        earlyBirdPercent: 25,
      });
      await send(formId, U(1));
      const [stored] = await ds.query(
        `SELECT "totalPaid", "earlyBirdPercent" FROM submissions WHERE "formId" = $1`,
        [formId]
      );
      expect(stored).toEqual({ totalPaid: 2000, earlyBirdPercent: null });
    });

    it('a resume after the instant keeps the frozen reduced price (no PAYMENT_PRICE_CHANGED)', async () => {
      const formId = await makeForm({
        requiresPayment: true,
        basePrice: 2000,
        earlyBirdEndsAt: FUTURE,
        earlyBirdPercent: 50,
      });
      const sent = await send(formId, U(1));
      const id = (sent as any).submissionId;
      // The early-bird ends and the answer's request lapsed: the form still names the percent, the row froze it.
      await ds.query(`UPDATE forms SET "earlyBirdEndsAt" = $1 WHERE id = $2`, [PAST, formId]);
      await ds.query(
        `UPDATE submissions SET "paymentStatus" = 'expired', "paymentRequestId" = NULL, "stripeSessionId" = NULL WHERE id = $1`,
        [id]
      );
      const form = await ds.getRepository(Form).findOneByOrFail({ id: formId });
      const row = await ds.getRepository(Submission).findOneByOrFail({ id });
      await expect(
        (service as any).assertResumeQuote(form, row, U(1), 'resume')
      ).resolves.toBeUndefined();
      expect(row.totalPaid).toBe(1000);
    });
  });
});
