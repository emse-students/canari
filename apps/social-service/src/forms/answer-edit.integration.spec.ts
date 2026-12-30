/**
 * A RESPONDENT CHANGES THEIR OWN ANSWER, against a REAL PostgreSQL (migration 166, owner 2026-11-13).
 *
 * `FormsService.editAnswer` runs for real - the form lock, the row lock, the submit's checks - over
 * rows the real `submit`, `markPaid` and `validateCashPayment` wrote. core-service is the
 * `axios.post` mock (a request is issued, then Lydia is never asked again). What only a database
 * shows: migration 166 as written, the row updated in place (never a second one), the locked price
 * question refused on a paid and on a cash answer, the seat kept on a full form, and an edit queued
 * behind a cash validation holding the row - neither losing the other's write.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's
 * `test-social-integration` sets it. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- answer-edit.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { HttpException, Logger } from '@nestjs/common';
import axios from 'axios';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { Form } from './entities/form.entity';
import { Submission } from './entities/submission.entity';
import { FormSeatHold } from './entities/form-seat-hold.entity';
import { FormReminder } from './entities/form-reminder.entity';
import { OpeningReminder } from '../openings/entities/opening-reminder.entity';
import { FormRespondent } from './entities/form-respondent.entity';
import { PurchaseRecord } from '../users/entities/purchase-record.entity';
import { PurchaseRecordService } from '../users/purchase-record.service';
import { FormsService } from './forms.service';
import { releaseHeldAnswersUnderLock } from './anonymous-answer-batches';
import { lockFormSeats } from './seat-hold';
import { ACTIVITY_DUMP_SQL, settledFlag, untilWaiting } from '../common/lock-wait.it-fixture';
import {
  FORM_ANSWER_EDIT_OFF,
  FORM_ANSWER_LOCKED,
  FORM_ANSWER_NOT_EDITABLE,
  FORM_ANSWER_NOT_FOUND,
} from './answer-edit';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const ASSO = '00000000-0000-4000-8000-0000000000e1';
/** The association the archive test archives, apart from ASSO so no other test sees it. */
const ARCHIVED_ASSO = '00000000-0000-4000-8000-0000000000e2';
const OWNER = 'o'.repeat(64);
const ALICE = 'a'.repeat(64);
const ANNOUNCED = ['lastName', 'firstName']; // the join a default form makes, as its page announces it
const BOB = 'b'.repeat(64);
const CAROL = 'c'.repeat(64);

/** A text question, a FREE choice, a choice whose second option costs 12 EUR, a conditional text. */
const ITEMS = [
  { id: 'q-name', label: 'Nom d equipe', type: 'short_text', required: true },
  {
    id: 'q-size',
    label: 'Taille',
    type: 'single_choice',
    required: false,
    options: [
      { id: 's-m', label: 'M', priceModifier: 0 },
      { id: 's-l', label: 'L', priceModifier: 0 },
    ],
  },
  {
    id: 'q-meal',
    label: 'Repas',
    type: 'single_choice',
    required: true,
    options: [
      { id: 'm-none', label: 'Sans', priceModifier: 0 },
      { id: 'm-yes', label: 'Avec', priceModifier: 1200 },
    ],
  },
  {
    id: 'q-why',
    label: 'Pourquoi L',
    type: 'long_text',
    required: false,
    showIf: { answer: { questionId: 'q-size', optionIds: ['s-l'] } },
  },
];

/** The typed code of a refusal, and its status. */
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

maybe('a respondent changes their own answer, against PostgreSQL (migration 166)', () => {
  const schema = `answer_edit_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: FormsService;
  let issued = 0;
  /** The file claims an edit asked for, as `[submissionId, fileIds]`. */
  const attached: [string, string[]][] = [];
  /** Runs while a submit builds its facts - after its first read of the form, before its locks. */
  let duringFacts: (() => Promise<void>) | null = null;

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
        FormSeatHold,
        FormReminder,
        OpeningReminder,
        FormRespondent,
        PurchaseRecord,
      ],
      synchronize: true,
      extra: { options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    // Migration 166 from tables WITHOUT its columns, twice: `synchronize` built them from the entities.
    await ds.query(`ALTER TABLE forms DROP COLUMN "allowAnswerEdit"`);
    await ds.query(`ALTER TABLE submissions DROP COLUMN "editedAt"`);
    await ds.query(`ALTER TABLE submissions DROP COLUMN "priceLockedItemIds"`);
    const migration = readFileSync(
      join(__dirname, '../migrations/166_form_answer_edit.sql'),
      'utf8'
    );
    await ds.query(migration);
    await ds.query(migration);
    // Where an anonymous answer waits for its batch (migration 178).
    await ds.query(
      readFileSync(join(__dirname, '../migrations/178_form_answers_held.sql'), 'utf8')
    );
    await ds.query('RESET lock_timeout');
    // The respondent `where` reads the association's archive (`respondentFormWhere`).
    await ds.query(
      `CREATE TABLE associations (id uuid PRIMARY KEY, archived boolean NOT NULL DEFAULT false)`
    );
    await ds.query(`INSERT INTO associations (id) VALUES ($1), ($2)`, [ASSO, ARCHIVED_ASSO]);
    // The `users` table social-service shares with core-service (same database): a member's
    // submit reads the names and campus its form joins there (`sharedAccountFields`, migration 174).
    await ds.query(
      `CREATE TABLE users (id text PRIMARY KEY, "firstName" text, "lastName" text, campus text, posts text[] NOT NULL DEFAULT '{}')`
    );
    await ds.query(
      `INSERT INTO users (id, "firstName", "lastName", campus) VALUES
         ($1, 'Owen', 'OWNER', NULL), ($2, 'Alice', 'ALPHA', 'gardanne'),
         ($3, 'Bob', 'BRAVO', NULL), ($4, 'Carol', 'CHARLIE', 'saint-etienne')`,
      [OWNER, ALICE, BOB, CAROL]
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
        // The owner manages the association's forms (MANAGE_FORMS, owner 2026-11-14).
        mayAct: async (userId: string) => userId === OWNER,
        noteLydiaRequestIssued: async () => undefined,
        // The form page's read asks whether online payment is offered now (`paymentsPaused`).
        collectsNow: async () => true,
        namesByIds: async () => new Map(),
      } as any,
      { cotisationModeOf: async () => 'simple' } as any,
      new PurchaseRecordService(ds.getRepository(PurchaseRecord)),
      {
        build: async (input: { answers: Record<string, string[]> }) => {
          const hook = duringFacts;
          duringFacts = null;
          if (hook) await hook();
          return {
            cursus: [{ promo: null, formation: null }],
            cotisationTiers: [],
            answers: input.answers,
          };
        },
      } as any,
      ds.getRepository(FormRespondent),
      // FormFilesService: only the claim is read, recorded rather than performed.
      {
        attach: async (_m: unknown, sub: { id: string }, _f: string, _u: string, files: any[]) => {
          attached.push([sub.id, files.map((f) => f.fileId)]);
        },
      } as any,
      { enabled: () => false } as any,
      {} as any // FormItemImagesService
    );
    jest.spyOn(axios, 'post').mockImplementation(async () => {
      issued += 1;
      return {
        data: {
          ok: true,
          url: `https://lydia.example/pay/${issued}`,
          id: String(issued).padStart(32, '0'),
          requestId: String(9000 + issued),
        },
      };
    });
    for (const level of ['log', 'debug', 'warn'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  /** A published form allowing edits, charging through the meal supplement only. */
  async function makeForm(over: Partial<Form> = {}): Promise<string> {
    const repo = ds.getRepository(Form);
    const form = await repo.save(
      repo.create({
        ownerId: OWNER,
        title: 'Tournoi',
        basePrice: 0,
        currency: 'eur',
        requiresPayment: true,
        allowCashPayment: true,
        associationId: ASSO,
        allowAnswerEdit: true,
        items: ITEMS,
        ...over,
      } as Partial<Form>)
    );
    return form.id;
  }

  const row = async (id: string) =>
    (
      await ds.query(
        `SELECT "paymentStatus", "totalPaid", answers, "editedAt", "paymentRequestId",
                "respondentIdentity"
           FROM submissions WHERE id = $1`,
        [id]
      )
    )[0] as {
      paymentStatus: string;
      totalPaid: number;
      answers: Record<string, unknown>;
      editedAt: Date | null;
      paymentRequestId: string | null;
      respondentIdentity: Record<string, unknown> | null;
    };

  const rowsOf = async (formId: string) =>
    Number(
      (await ds.query(`SELECT count(*) AS n FROM submissions WHERE "formId" = $1`, [formId]))[0].n
    );

  it('migration 166 adds its columns as declared, and is idempotent', async () => {
    const columns = await ds.query(
      `SELECT table_name, column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = $1
          AND ((table_name = 'forms' AND column_name = 'allowAnswerEdit')
            OR (table_name = 'submissions'
                AND column_name IN ('editedAt', 'priceLockedItemIds')))
        ORDER BY table_name, column_name`,
      [schema]
    );
    expect(columns).toEqual([
      {
        table_name: 'forms',
        column_name: 'allowAnswerEdit',
        data_type: 'boolean',
        is_nullable: 'NO',
        column_default: 'false',
      },
      {
        table_name: 'submissions',
        column_name: 'editedAt',
        data_type: 'timestamp with time zone',
        is_nullable: 'YES',
        column_default: null,
      },
      {
        table_name: 'submissions',
        column_name: 'priceLockedItemIds',
        data_type: 'jsonb',
        is_nullable: 'YES',
        column_default: null,
      },
    ]);
  });

  it('keeps a question locked on a row priced with its supplement, after the supplement is removed', async () => {
    const formId = await makeForm();
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      paymentMethod: 'cash',
      answers: { 'q-name': 'Avant', 'q-meal': 'm-yes' },
    } as any);
    // The snapshot taken when the answer was priced.
    const [{ priceLockedItemIds }] = await ds.query(
      `SELECT "priceLockedItemIds" FROM submissions WHERE id = $1`,
      [sent.submissionId]
    );
    expect(priceLockedItemIds).toEqual(['q-meal']);

    // The manager removes the supplement: today's rule no longer prices q-meal.
    const unpriced = ITEMS.map((item: any) =>
      item.id === 'q-meal'
        ? { ...item, options: item.options.map((o: any) => ({ ...o, priceModifier: 0 })) }
        : item
    );
    await ds.getRepository(Form).update(formId, { items: unpriced as any });

    const mine = await service.myEditableAnswers(formId, ALICE);
    expect(mine[0].lockedItemIds).toEqual(['q-meal']);
    await expect(
      service.editAnswer(formId, sent.submissionId, ALICE, {
        'q-name': 'Apres',
        'q-meal': 'm-none',
      })
    ).rejects.toMatchObject({ response: { code: FORM_ANSWER_LOCKED, itemId: 'q-meal' } });
    expect((await row(sent.submissionId)).answers).toEqual({
      'q-name': 'Avant',
      'q-meal': 'm-yes',
    });

    // A row from before migration 166 (no snapshot) keeps today's rule only: the stated residual.
    await ds.query(`UPDATE submissions SET "priceLockedItemIds" = NULL WHERE id = $1`, [
      sent.submissionId,
    ]);
    expect((await service.myEditableAnswers(formId, ALICE))[0].lockedItemIds).toEqual([]);
  });

  it("snapshots the joined names at submit and keeps them through the respondent's edit", async () => {
    const formId = await makeForm({ requiresPayment: false, allowCashPayment: false });
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'Les Bleus', 'q-meal': 'm-none' },
    } as any);
    const snapshot = { source: 'account', lastName: 'ALPHA', firstName: 'Alice' };
    expect((await row(sent.submissionId)).respondentIdentity).toEqual(snapshot);
    // The account changes afterwards: the answer keeps what was true when it was given.
    await ds.query(`UPDATE users SET "lastName" = 'RENAMED' WHERE id = $1`, [ALICE]);
    await service.editAnswer(formId, sent.submissionId, ALICE, {
      'q-name': 'Les Verts',
      'q-meal': 'm-none',
    });
    expect((await row(sent.submissionId)).respondentIdentity).toEqual(snapshot);
    await ds.query(`UPDATE users SET "lastName" = 'ALPHA' WHERE id = $1`, [ALICE]);
  });

  it('changes a free answer IN PLACE: one row, the date set, the single-answer guard intact', async () => {
    const formId = await makeForm({ requiresPayment: false, allowCashPayment: false });
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'Les Bleus', 'q-meal': 'm-none' },
    } as any);
    expect((await row(sent.submissionId)).editedAt).toBeNull();

    const edited = await service.editAnswer(formId, sent.submissionId, ALICE, {
      'q-name': 'Les Verts',
      'q-meal': 'm-none',
      'q-size': 's-m',
    });
    expect(edited.submissionId).toBe(sent.submissionId);
    expect(edited.editedAt).toBeInstanceOf(Date);
    const stored = await row(sent.submissionId);
    expect(stored.answers).toEqual({ 'q-name': 'Les Verts', 'q-meal': 'm-none', 'q-size': 's-m' });
    expect(stored.paymentStatus).toBe('free');
    expect(stored.editedAt).not.toBeNull();
    expect(await rowsOf(formId)).toBe(1);

    // The page still reads it as answered, and a second answer is still refused.
    expect((await service.hasSubmission(formId, ALICE)).hasSubmitted).toBe(true);
    expect(
      (
        await refusal(
          service.submit(formId, {
            announcedFields: ANNOUNCED,
            userId: ALICE,
            answers: { 'q-name': 'x', 'q-meal': 'm-none' },
          } as any)
        )
      ).code
    ).toBe('ALREADY_ANSWERED');
    // The respondent's list offers it, the meal locked (its option carries a supplement).
    const mine = await service.myEditableAnswers(formId, ALICE);
    expect(mine.map((a) => a.id)).toEqual([sent.submissionId]);
    expect(mine[0].lockedItemIds).toEqual(['q-meal']);
  });

  it('removes an optional answer the respondent cleared: an omitted key is no answer, not the old one', async () => {
    // "Effacer ma reponse" on the fill page sends the edit WITHOUT the question's key.
    const formId = await makeForm({ requiresPayment: false, allowCashPayment: false });
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'Les Bleus', 'q-meal': 'm-none', 'q-size': 's-l', 'q-why': 'taille' },
    } as any);
    expect((await row(sent.submissionId)).answers['q-size']).toBe('s-l');

    await service.editAnswer(formId, sent.submissionId, ALICE, {
      'q-name': 'Les Bleus',
      'q-meal': 'm-none',
    });
    const stored = await row(sent.submissionId);
    expect(stored.answers).toEqual({ 'q-name': 'Les Bleus', 'q-meal': 'm-none' });
    expect(await rowsOf(formId)).toBe(1);
  });

  it('judges a format only on the answers an edit CHANGES: an old non-fitting one never blocks another', async () => {
    const items = [
      { id: 'q-name', label: 'Nom', type: 'short_text', required: true },
      { id: 'q-age', label: 'Age', type: 'short_text', required: false },
    ];
    const formId = await makeForm({ requiresPayment: false, allowCashPayment: false, items });
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'Ada', 'q-age': 'vingt' },
    } as any);
    // The organiser adds the format AFTER the answer: "vingt" no longer fits a number.
    await ds
      .getRepository(Form)
      .update(formId, { items: [items[0], { ...items[1], format: 'number' }] } as any);

    await service.editAnswer(formId, sent.submissionId, ALICE, {
      'q-name': 'Ada L.',
      'q-age': 'vingt',
    });
    expect((await row(sent.submissionId)).answers).toEqual({
      'q-name': 'Ada L.',
      'q-age': 'vingt',
    });

    // Changing the formatted answer itself is judged, and refused when it does not fit.
    expect(
      (
        await refusal(
          service.editAnswer(formId, sent.submissionId, ALICE, {
            'q-name': 'Ada L.',
            'q-age': 'trente',
          })
        )
      ).code
    ).toBe('FORM_ANSWER_FORMAT_INVALID');
  });

  it('refuses a locked price question after payment, and changes the rest without touching the money', async () => {
    const formId = await makeForm();
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'Equipe A', 'q-meal': 'm-yes' },
    } as any);
    await service.markPaid(sent.submissionId, String(9000 + issued));
    const paid = await row(sent.submissionId);
    expect(paid.paymentStatus).toBe('paid');
    expect(paid.totalPaid).toBe(1200);
    const requestsBefore = issued;

    expect(
      await refusal(
        service.editAnswer(formId, sent.submissionId, ALICE, {
          'q-name': 'Equipe A',
          'q-meal': 'm-none',
        })
      )
    ).toEqual({ status: 409, code: FORM_ANSWER_LOCKED });
    // Refused whole: nothing of the payload was written.
    expect((await row(sent.submissionId)).answers).toEqual(paid.answers);

    // The locked answer repeated, or omitted: kept as paid; the text changes.
    await service.editAnswer(formId, sent.submissionId, ALICE, {
      'q-name': 'Equipe B',
      'q-meal': 'm-yes',
    });
    await service.editAnswer(formId, sent.submissionId, ALICE, { 'q-name': 'Equipe C' });
    const after = await row(sent.submissionId);
    expect(after.answers).toEqual({ 'q-name': 'Equipe C', 'q-meal': 'm-yes' });
    expect(after.paymentStatus).toBe('paid');
    expect(after.totalPaid).toBe(1200);
    expect(issued).toBe(requestsBefore); // no request issued, none cancelled
  });

  it('locks the price question of a cash answer waiting for its money too', async () => {
    const formId = await makeForm();
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      paymentMethod: 'cash',
      answers: { 'q-name': 'Cash', 'q-meal': 'm-yes' },
    } as any);
    expect((await row(sent.submissionId)).paymentStatus).toBe('pending_cash');
    expect(
      (
        await refusal(
          service.editAnswer(formId, sent.submissionId, ALICE, {
            'q-name': 'Cash',
            'q-meal': 'm-none',
          })
        )
      ).code
    ).toBe(FORM_ANSWER_LOCKED);
  });

  it('keeps the seat of a FULL form, and a refused edit leaves the row untouched', async () => {
    const formId = await makeForm({
      requiresPayment: false,
      allowCashPayment: false,
      maxSubmissions: 1,
    });
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'Seule', 'q-meal': 'm-none', 'q-size': 's-m' },
    } as any);
    expect((await service.hasSubmission(formId, BOB)).formFull).toBe(true);

    // The free choice changes on a full form: the same row holds the same seat.
    await service.editAnswer(formId, sent.submissionId, ALICE, {
      'q-name': 'Seule',
      'q-meal': 'm-none',
      'q-size': 's-l',
      'q-why': 'Plus grand',
    });
    expect((await row(sent.submissionId)).answers).toEqual({
      'q-name': 'Seule',
      'q-meal': 'm-none',
      'q-size': 's-l',
      'q-why': 'Plus grand',
    });
    expect(await rowsOf(formId)).toBe(1);

    // All or nothing: a required question emptied refuses the whole edit.
    const before = await row(sent.submissionId);
    expect(
      await refusal(
        service.editAnswer(formId, sent.submissionId, ALICE, {
          'q-meal': 'm-none',
          'q-size': 's-m',
        })
      )
    ).toEqual({ status: 400, code: 'FORM_ANSWER_MISSING' });
    expect(await row(sent.submissionId)).toEqual(before);
  });

  it('drops an answer its condition now hides, as at submit', async () => {
    const formId = await makeForm({ requiresPayment: false, allowCashPayment: false });
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'N', 'q-meal': 'm-none', 'q-size': 's-l', 'q-why': 'Grand' },
    } as any);
    await service.editAnswer(formId, sent.submissionId, ALICE, {
      'q-name': 'N',
      'q-meal': 'm-none',
      'q-size': 's-m',
      'q-why': 'Grand',
    });
    expect((await row(sent.submissionId)).answers).toEqual({
      'q-name': 'N',
      'q-meal': 'm-none',
      'q-size': 's-m',
    });
  });

  it('refuses an edit once the form is closed, and offers none', async () => {
    const formId = await makeForm({ requiresPayment: false, allowCashPayment: false });
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'N', 'q-meal': 'm-none' },
    } as any);
    await ds.query(`UPDATE forms SET "closedAt" = now() - interval '1 minute' WHERE id = $1`, [
      formId,
    ]);
    expect(
      await refusal(service.editAnswer(formId, sent.submissionId, ALICE, { 'q-name': 'M' }))
    ).toEqual({ status: 400, code: 'FORM_CLOSED' });
    expect(await service.myEditableAnswers(formId, ALICE)).toEqual([]);
  });

  it('refuses every edit on an anonymous form, and a save that asks for both', async () => {
    // Written past the save's rule, as a stored row could be: the edit refuses on its own.
    const formId = await makeForm({
      requiresPayment: false,
      allowCashPayment: false,
      anonymous: true,
    });
    await service.submit(formId, {
      announcedFields: [],
      userId: ALICE,
      answers: { 'q-name': 'N', 'q-meal': 'm-none' },
    } as any);
    // The answer waits for its batch: released here as a closing form would, the form left open.
    await ds.transaction(async (m) => {
      await lockFormSeats(m, formId);
      await releaseHeldAnswersUnderLock(m, formId, 'closed');
    });
    const [anon] = await ds.query(`SELECT id FROM submissions WHERE "formId" = $1`, [formId]);
    expect(await refusal(service.editAnswer(formId, anon.id, ALICE, { 'q-name': 'M' }))).toEqual({
      status: 403,
      code: FORM_ANSWER_EDIT_OFF,
    });
    expect(await service.myEditableAnswers(formId, ALICE)).toEqual([]);

    const off = await makeForm({ requiresPayment: false, allowAnswerEdit: false });
    const sent: any = await service.submit(off, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'N', 'q-meal': 'm-none' },
    } as any);
    expect((await refusal(service.editAnswer(off, sent.submissionId, ALICE, {}))).code).toBe(
      FORM_ANSWER_EDIT_OFF
    );

    expect(
      (
        await refusal(
          service.create({
            ownerId: OWNER,
            title: 'Sondage',
            currency: 'eur',
            items: [{ id: 'q', label: 'Q', type: 'short_text', required: false }],
            anonymous: true,
            allowAnswerEdit: true,
          } as any)
        )
      ).code
    ).toBe('FORM_ANONYMOUS_ANSWER_EDIT');
  });

  it("answers another person's answer exactly as an absent one (404)", async () => {
    const formId = await makeForm({ requiresPayment: false, allowCashPayment: false });
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'A', 'q-meal': 'm-none' },
    } as any);
    expect(
      await refusal(service.editAnswer(formId, sent.submissionId, BOB, { 'q-name': 'Pirate' }))
    ).toEqual({ status: 404, code: FORM_ANSWER_NOT_FOUND });
    expect(
      await refusal(
        service.editAnswer(formId, '00000000-0000-4000-8000-0000000000ff', BOB, { 'q-name': 'P' })
      )
    ).toEqual({ status: 404, code: FORM_ANSWER_NOT_FOUND });
    expect((await row(sent.submissionId)).answers['q-name']).toBe('A');
  });

  it('reads their own answer back with the switch off, its price lock shown; another account reads none', async () => {
    // Owner, 2026-11-21: "je voudrais pouvoir voir ma reponse, meme si l'editeur m'interdit de la
    // modifier". A cash answer waiting for its money: the meal supplement fixed its price.
    const formId = await makeForm({ allowAnswerEdit: false });
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      paymentMethod: 'cash',
      answers: { 'q-name': 'Mine', 'q-meal': 'm-yes' },
    } as any);
    const mine = (await service.hasSubmission(formId, ALICE, true)).myAnswers ?? [];
    expect(mine.map((a) => [a.id, a.answers['q-name'], a.paymentStatus])).toEqual([
      [sent.submissionId, 'Mine', 'pending_cash'],
    ]);
    expect(mine[0].lockedItemIds).toContain('q-meal');
    // Nothing else of the row than the submitter's allowlist.
    expect(mine[0]).not.toHaveProperty('userId');
    expect(mine[0]).not.toHaveProperty('paymentRequestId');
    // Another account: exactly what an account with no answer reads.
    expect((await service.hasSubmission(formId, BOB, true)).myAnswers).toEqual([]);
    // Not asked (the feed's cards): not served.
    expect(await service.hasSubmission(formId, ALICE)).not.toHaveProperty('myAnswers');
    // Closed: still theirs to read.
    await ds.query(`UPDATE forms SET "closedAt" = now() - interval '1 minute' WHERE id = $1`, [
      formId,
    ]);
    expect((await service.hasSubmission(formId, ALICE, true)).myAnswers).toHaveLength(1);
  });

  it('reads back every answer of a several-answers form, newest first, and none of an anonymous one', async () => {
    const formId = await makeForm({
      requiresPayment: false,
      allowCashPayment: false,
      allowMultipleSubmissions: true,
      allowAnswerEdit: false,
    });
    for (const name of ['Un', 'Deux']) {
      await service.submit(formId, {
        announcedFields: ANNOUNCED,
        userId: ALICE,
        answers: { 'q-name': name, 'q-meal': 'm-none' },
      } as any);
    }
    const mine = (await service.hasSubmission(formId, ALICE, true)).myAnswers ?? [];
    expect(mine.map((a) => a.answers['q-name'])).toEqual(['Deux', 'Un']);
    expect((await service.hasSubmission(formId, BOB, true)).myAnswers).toEqual([]);

    // An anonymous form: the row names nobody, so the server has no answer of hers to give back -
    // only that she answered (the registry), which the page turns into "already answered".
    const anon = await makeForm({
      requiresPayment: false,
      allowCashPayment: false,
      allowAnswerEdit: false,
      anonymous: true,
    });
    await service.submit(anon, {
      announcedFields: [],
      userId: ALICE,
      answers: { 'q-name': 'Secret', 'q-meal': 'm-none' },
    } as any);
    const check = await service.hasSubmission(anon, ALICE, true);
    expect(check.hasSubmitted).toBe(true);
    expect(check.myAnswers).toEqual([]);
  });

  it('refuses an answer that is no longer one (cancelled)', async () => {
    const formId = await makeForm();
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      paymentMethod: 'cash',
      answers: { 'q-name': 'A', 'q-meal': 'm-yes' },
    } as any);
    await service.cancelCashPayment(formId, sent.submissionId, OWNER, false);
    expect(
      await refusal(service.editAnswer(formId, sent.submissionId, ALICE, { 'q-name': 'B' }))
    ).toEqual({ status: 409, code: FORM_ANSWER_NOT_EDITABLE });
  });

  it('edits each answer of a several-answers form separately', async () => {
    const formId = await makeForm({
      requiresPayment: false,
      allowCashPayment: false,
      allowMultipleSubmissions: true,
    });
    const first: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'Un', 'q-meal': 'm-none' },
    } as any);
    const second: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'Deux', 'q-meal': 'm-none' },
    } as any);
    await service.editAnswer(formId, second.submissionId, ALICE, {
      'q-name': 'Deux bis',
      'q-meal': 'm-none',
    });
    expect((await row(first.submissionId)).answers['q-name']).toBe('Un');
    expect((await row(first.submissionId)).editedAt).toBeNull();
    expect((await row(second.submissionId)).answers['q-name']).toBe('Deux bis');
    expect((await service.myEditableAnswers(formId, ALICE)).length).toBe(2);
    expect(await rowsOf(formId)).toBe(2);
  });

  it('claims only a NEW file: a kept file is not claimed again, a replaced one stays with the row', async () => {
    const items = [
      ...ITEMS.slice(0, 1),
      { id: 'q-cv', label: 'CV', type: 'file', required: false },
    ];
    const formId = await makeForm({ requiresPayment: false, allowCashPayment: false, items });
    const OLD = '11111111-1111-4111-8111-111111111111';
    const NEW = '22222222-2222-4222-8222-222222222222';
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'A', 'q-cv': OLD },
    } as any);
    attached.length = 0;
    await service.editAnswer(formId, sent.submissionId, ALICE, { 'q-name': 'B', 'q-cv': OLD });
    expect(attached).toEqual([]);
    await service.editAnswer(formId, sent.submissionId, ALICE, { 'q-name': 'B', 'q-cv': NEW });
    expect(attached).toEqual([[sent.submissionId, [NEW]]]);
    expect((await row(sent.submissionId)).answers['q-cv']).toBe(NEW);
  });

  it('an edit queued behind a cash validation holding the row: both writes land, in that order', async () => {
    const formId = await makeForm();
    const sent: any = await service.submit(formId, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      paymentMethod: 'cash',
      answers: { 'q-name': 'Avant', 'q-meal': 'm-yes' },
    } as any);

    // The validator's transaction, as `moveLockedSubmission` holds it: the ROW lock.
    const validator = new Client({
      connectionString: URL,
      options: `-c search_path=${schema},public`,
    });
    await validator.connect();
    try {
      const {
        rows: [{ pid: validatorPid }],
      } = await validator.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await validator.query('BEGIN');
      await validator.query(`SELECT 1 FROM submissions WHERE id = $1 FOR UPDATE`, [
        sent.submissionId,
      ]);
      const edit = service.editAnswer(formId, sent.submissionId, ALICE, {
        'q-name': 'Apres',
        'q-meal': 'm-yes',
      });
      // The edit is WAITING on that lock - observed in PostgreSQL, not assumed from a delay. An edit
      // that settles first, or never waits, FAILS here with a message; the `finally` below ends the
      // validator's connection, which frees the row either way.
      await untilWaiting({
        what: 'the edit',
        settled: settledFlag(edit),
        waiting: async () => {
          const {
            rows: [{ n }],
          } = await admin.query<{ n: number }>(
            // A session BLOCKED BY the validator: whatever SQL the ORM spelled, the edit is that one.
            `SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE $1::int = ANY(pg_blocking_pids(pid))`,
            [validatorPid]
          );
          return n;
        },
        dump: async () => (await admin.query(ACTIVITY_DUMP_SQL)).rows,
      });
      await validator.query(`UPDATE submissions SET "paymentStatus" = 'paid' WHERE id = $1`, [
        sent.submissionId,
      ]);
      await validator.query('COMMIT');
      await edit;
    } finally {
      await validator.end();
    }
    const after = await row(sent.submissionId);
    expect(after.paymentStatus).toBe('paid');
    expect(after.answers).toEqual({ 'q-name': 'Apres', 'q-meal': 'm-yes' });
  });

  it('a real cash validation and an edit at once: never a lost write, whichever wins the lock', async () => {
    for (let round = 0; round < 5; round += 1) {
      const formId = await makeForm();
      const sent: any = await service.submit(formId, {
        announcedFields: ANNOUNCED,
        userId: ALICE,
        paymentMethod: 'cash',
        answers: { 'q-name': `Avant ${round}`, 'q-meal': 'm-yes' },
      } as any);
      await Promise.all([
        service.validateCashPayment(formId, sent.submissionId, OWNER, false),
        service.editAnswer(formId, sent.submissionId, ALICE, {
          'q-name': `Apres ${round}`,
          'q-meal': 'm-yes',
        }),
      ]);
      const after = await row(sent.submissionId);
      expect(after.paymentStatus).toBe('paid');
      expect(after.totalPaid).toBe(1200);
      expect(after.answers).toEqual({ 'q-name': `Apres ${round}`, 'q-meal': 'm-yes' });
    }
  });

  /**
   * AN ARCHIVED ASSOCIATION'S FORM IS CLOSED BY LINK (2026-11-14): its respondents are answered what
   * an absent form answers - read, check, submit, edit - while its managers keep reading it, its
   * submitter keeps their own answer, and a payment already issued still settles.
   */
  it("an archived association's form: gone for its respondents, kept for its managers, its money still settles", async () => {
    const paidForm = await makeForm({ associationId: ARCHIVED_ASSO, allowCashPayment: false });
    const freeForm = await makeForm({
      associationId: ARCHIVED_ASSO,
      requiresPayment: false,
      allowCashPayment: false,
    });
    // Before the archive: ALICE's online answer is waiting for its money, BOB answered for free.
    const pending: any = await service.submit(paidForm, {
      announcedFields: ANNOUNCED,
      userId: ALICE,
      answers: { 'q-name': 'Equipe A', 'q-meal': 'm-yes' },
    } as any);
    const requestOfAlice = String(9000 + issued);
    expect((await row(pending.submissionId)).paymentStatus).toBe('pending');
    const free: any = await service.submit(freeForm, {
      announcedFields: ANNOUNCED,
      userId: BOB,
      answers: { 'q-name': 'Les Bleus', 'q-meal': 'm-none' },
    } as any);

    await ds.query(`UPDATE associations SET archived = true WHERE id = $1`, [ARCHIVED_ASSO]);
    try {
      const stranger = { userId: BOB, isGlobalAdmin: false };
      expect(await refusal(service.get(paidForm, stranger))).toEqual({
        status: 404,
        code: 'FORM_NOT_FOUND',
      });
      // The form's agenda link answers by the same rule (`FormsController.getFormCalendarLink`).
      expect(await service.mayRead(paidForm, stranger)).toBe(false);
      expect(await service.mayRead(paidForm, { userId: OWNER, isGlobalAdmin: false })).toBe(true);
      // A form that does not exist answers no, where `get` throws its 404: the one branch they differ on.
      expect(await service.mayRead('00000000-0000-4000-8000-00000000dead', stranger)).toBe(false);
      expect((await service.hasSubmission(paidForm, BOB)).maySubmit).toBe(false);
      const requestsBefore = issued;
      expect(
        await refusal(
          service.submit(paidForm, {
            announcedFields: ANNOUNCED,
            userId: BOB,
            answers: { 'q-name': 'Equipe B', 'q-meal': 'm-yes' },
          } as any)
        )
      ).toEqual({ status: 404, code: 'FORM_NOT_FOUND' });
      expect(issued).toBe(requestsBefore); // no payment request was opened
      expect(await refusal(service.myEditableAnswers(freeForm, BOB))).toEqual({
        status: 404,
        code: 'FORM_NOT_FOUND',
      });
      expect(
        await refusal(
          service.editAnswer(freeForm, free.submissionId, BOB, { 'q-name': 'Les Verts' })
        )
      ).toEqual({ status: 404, code: 'FORM_NOT_FOUND' });
      expect((await row(free.submissionId)).answers).toMatchObject({ 'q-name': 'Les Bleus' });

      // The managers still read and export.
      await expect(
        service.get(paidForm, { userId: OWNER, isGlobalAdmin: false })
      ).resolves.toMatchObject({ id: paidForm });
      // The staff gate of every manager read (submissions, export) does not read the archive.
      await expect(service.assertFormManager(paidForm, OWNER, false)).resolves.toMatchObject({
        id: paidForm,
      });

      // The payment issued before the archive lands and is settled: money is never stranded.
      await service.markPaid(pending.submissionId, requestOfAlice);
      expect((await row(pending.submissionId)).paymentStatus).toBe('paid');
    } finally {
      await ds.query(`UPDATE associations SET archived = false WHERE id = $1`, [ARCHIVED_ASSO]);
    }
    // Un-archived, the form answers again: read from state, nothing was rewritten.
    await expect(
      service.get(paidForm, { userId: BOB, isGlobalAdmin: false })
    ).resolves.toMatchObject({ id: paidForm });
  });

  it('refuses an answer whose association is archived between its first read and its locks', async () => {
    const formId = await makeForm({
      associationId: ARCHIVED_ASSO,
      requiresPayment: false,
      allowCashPayment: false,
    });
    // The archive commits after the submit read the form as answerable, before it takes its locks.
    duringFacts = async () => {
      await ds.query(`UPDATE associations SET archived = true WHERE id = $1`, [ARCHIVED_ASSO]);
    };
    try {
      expect(
        await refusal(
          service.submit(formId, {
            announcedFields: ANNOUNCED,
            userId: CAROL,
            answers: { 'q-name': 'Tard', 'q-meal': 'm-none' },
          } as any)
        )
      ).toEqual({ status: 404, code: 'FORM_NOT_FOUND' });
      expect(await rowsOf(formId)).toBe(0);
    } finally {
      duringFacts = null;
      await ds.query(`UPDATE associations SET archived = false WHERE id = $1`, [ARCHIVED_ASSO]);
    }
  });
});
