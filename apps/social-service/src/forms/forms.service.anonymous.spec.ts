import * as ExcelJS from 'exceljs';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { FormsService } from './forms.service';
import type { ExportLabels } from './export-labels';
import { heldRowOf } from './held-answer.spec-fixture';

/**
 * AN ANONYMOUS FORM KEEPS NO AUTHOR, AND THE PROOF IS WHAT IS WRITTEN.
 *
 * Every claim here is about the row handed to the database or the bytes of the workbook, never
 * about a flag: a form that says anonymous and stores a `userId` is the defect.
 */
describe('FormsService - anonymous forms', () => {
  const LABELS: ExportLabels = {
    date: 'Date',
    firstName: 'Prenom',
    lastName: 'Nom',
    amount: 'Montant',
    status: 'Statut',
    statuses: { free: 'Gratuit' },
  };

  const baseForm = (over: Record<string, unknown> = {}) => ({
    id: 'f1',
    title: 'Sondage du BDE',
    anonymous: true,
    requiresPayment: false,
    currency: 'eur',
    basePrice: 0,
    allowMultipleSubmissions: false,
    priceMatrix: null,
    submitCondition: null,
    items: [{ id: 'q1', label: 'Avis', required: false, type: 'short_text' }],
    ...over,
  });

  /** The registry statements, apart from the seat lock every submit takes first. */
  const registryCalls = (manager: { query: jest.Mock }): [string, unknown[]][] =>
    manager.query.mock.calls.filter(([sql]: [string]) => sql.includes('form_respondents'));

  function makeService(opts: { form?: Record<string, unknown>; inserted?: unknown[] } = {}) {
    const saved: Record<string, unknown>[] = [];
    const manager: any = {
      // An anonymous answer is HELD for its batch (`anonymous-answer-batches.ts`): what it holds is
      // what this spec reads as stored.
      query: jest.fn((sql: string, params: unknown[]) => {
        const held = heldRowOf(sql, params);
        if (held) saved.push(held);
        return Promise.resolve(opts.inserted ?? [{ formId: 'f1' }]);
      }),
      create: jest.fn((_entity: unknown, row: Record<string, unknown>) => row),
      save: jest.fn((row: Record<string, unknown>) => {
        saved.push(row);
        return Promise.resolve({ id: 's1', ...row });
      }),
      count: jest.fn(() => Promise.resolve(0)),
    };
    const formRepo: any = {
      findOne: jest.fn(() => Promise.resolve(opts.form ?? baseForm())),
      save: jest.fn((x: unknown) => Promise.resolve(x)),
      create: jest.fn((x: unknown) => x),
    };
    const submissionRepo: any = {
      find: jest.fn(() => Promise.resolve([])),
      count: jest.fn(() => Promise.resolve(0)),
      manager: {
        transaction: jest.fn((_l: string, fn: any) => fn(manager)),
        // Nothing waits for its batch outside a submit (`heldAnswerCount`).
        query: jest.fn(() => Promise.resolve([{ n: '0' }])),
      },
    };
    const respondentRepo: any = { count: jest.fn(() => Promise.resolve(0)) };
    /** The usage dashboard's daily count: an anonymous answer must never reach it. */
    const usage = { count: jest.fn(() => Promise.resolve()) };
    const pricingFacts: any = {
      build: jest.fn(() =>
        Promise.resolve({
          cursus: [{ promo: null, formation: null }],
          cotisationTiers: [],
          answers: {},
        })
      ),
    };
    const service = new FormsService(
      formRepo,
      submissionRepo,
      {} as any,
      { get: jest.fn() } as any,
      { isMember: jest.fn(() => Promise.resolve(true)) } as any,
      {} as any,
      {} as any,
      pricingFacts,
      respondentRepo,
      {} as any,
      // FormOrganiserAlertService: switched off, as it ships.
      { enabled: () => false } as any,
      {} as any,
      usage as any
    );
    return { service, manager, saved, formRepo, submissionRepo, respondentRepo, usage };
  }

  describe('submit', () => {
    it('holds the answer for its batch with no account, no address and no time', async () => {
      const { service, saved, manager } = makeService();
      const reply = await service.submit('f1', {
        userId: 'u-alice',
        email: 'alice@example.org',
        answers: { q1: 'bof' },
      });
      // Nothing is written to `submissions` by the request: the batch writes it later.
      expect(manager.save).not.toHaveBeenCalled();
      expect(reply).toEqual({ held: true });
      expect(saved).toHaveLength(1);
      const row = saved[0];
      expect(row.answers).toEqual({ q1: 'bof' });
      const [sql, params] = manager.query.mock.calls.find(([q]: [string]) =>
        q.includes('INSERT INTO form_answers_held')
      );
      expect(sql).not.toMatch(/userId|email|createdAt|At"/);
      expect(JSON.stringify(params)).not.toContain('u-alice');
      expect(JSON.stringify(params)).not.toContain('alice@example.org');
    });

    it('is not counted by the usage dashboard: a daily total would date it to the day again (docs/wiki/usage-dashboard.md)', async () => {
      const { service, usage } = makeService();
      await service.submit('f1', { userId: 'u-alice', answers: { q1: 'bof' } });
      expect(usage.count).not.toHaveBeenCalled();
    });

    it('records WHO answered in the registry, which names no answer', async () => {
      const { service, manager } = makeService();
      await service.submit('f1', { userId: 'u-alice', answers: { q1: 'bof' } });
      // The first call is the form's seat lock (`lockFormSeats`); the registry insert follows it.
      const [sql, params] = registryCalls(manager)[0];
      expect(sql).toContain('form_respondents');
      expect(sql).not.toMatch(/submission/i);
      expect(params).toEqual(['f1', 'u-alice']);
    });

    // The same typed 409 as a named form's (`ALREADY_ANSWERED`), so the page words it from its code.
    it('refuses a second answer from the same account', async () => {
      const { service, saved } = makeService({ inserted: [] });
      const refusal = service.submit('f1', { userId: 'u-alice', answers: { q1: 'bof' } });
      await expect(refusal).rejects.toThrow(ConflictException);
      await expect(refusal).rejects.toMatchObject({
        response: { code: 'ALREADY_ANSWERED' },
      });
      expect(saved).toHaveLength(0);
    });

    it('lets an account answer again when the form allows repeats, registering nobody', async () => {
      const { service, manager, saved } = makeService({
        form: baseForm({ allowMultipleSubmissions: true }),
      });
      await service.submit('f1', { userId: 'u-alice', answers: { q1: 'bof' } });
      expect(registryCalls(manager)).toHaveLength(0);
      expect(saved).toHaveLength(1);
    });

    it('refuses to charge for an option, since a charge needs a payer', async () => {
      const { service, saved } = makeService({
        form: baseForm({
          items: [
            {
              id: 'q1',
              label: 'Menu',
              required: false,
              type: 'single_choice',
              options: [{ id: 'o1', label: 'Gros', priceModifier: 500 }],
            },
          ],
        }),
      });
      await expect(
        service.submit('f1', { userId: 'u-alice', answers: { q1: ['o1'] } })
      ).rejects.toThrow(BadRequestException);
      expect(saved).toHaveLength(0);
    });
  });

  describe('hasSubmission', () => {
    it('reads the registry, since the answers know no author', async () => {
      const { service, respondentRepo, submissionRepo } = makeService();
      respondentRepo.count.mockResolvedValueOnce(1);
      const res = await service.hasSubmission('f1', 'u-alice');
      expect(res.hasSubmitted).toBe(true);
      expect(res.paymentStatus).toBe('free');
      expect(submissionRepo.count).not.toHaveBeenCalled();
    });

    it.each([
      ['one answer', false],
      ['several answers', true],
    ])(
      'gives back no answer of the caller (%s): the rows name nobody',
      async (_name, allowMultipleSubmissions) => {
        const { service, respondentRepo, submissionRepo } = makeService({
          form: baseForm({ allowMultipleSubmissions }),
        });
        respondentRepo.count.mockResolvedValueOnce(1);
        const res = await service.hasSubmission('f1', 'u-alice', true);
        expect(res.myAnswers).toEqual([]);
        // Not even asked for: there is no "yours" among rows stored without an author.
        expect(submissionRepo.find).not.toHaveBeenCalled();
      }
    );
  });

  describe('configuration', () => {
    const input = (over: Record<string, unknown> = {}) =>
      ({
        title: 'T',
        basePrice: 0,
        currency: 'eur',
        items: [],
        ownerId: 'u1',
        anonymous: true,
        ...over,
      }) as any;

    it.each([
      ['requiresPayment', { requiresPayment: true }],
      ['a base price', { basePrice: 500 }],
      ['a price grid', { priceMatrix: { dimensions: [], cells: {} } }],
      ['cash', { allowCashPayment: true }],
      ['a cotisation grant', { grantsCotisation: true }],
    ])('refuses an anonymous form with %s', async (_name, over) => {
      const { service } = makeService();
      await expect(service.create(input(over))).rejects.toThrow(BadRequestException);
    });

    it('accepts a free anonymous form', async () => {
      const { service, formRepo } = makeService();
      await service.create(input());
      expect(formRepo.save).toHaveBeenCalled();
    });

    it('refuses to change anonymity after creation, in either direction', async () => {
      const { service } = makeService();
      jest.spyOn(service, 'assertFormRewriter').mockResolvedValue(baseForm() as any);
      await expect(service.update('f1', input({ anonymous: false }), 'u1', false)).rejects.toThrow(
        BadRequestException
      );
    });

    it('refuses to make an anonymous form paid', async () => {
      const { service } = makeService();
      jest.spyOn(service, 'assertFormRewriter').mockResolvedValue(baseForm() as any);
      await expect(
        service.update('f1', input({ anonymous: undefined, requiresPayment: true }), 'u1', false)
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('a release that fails during a manager action', () => {
    // The answers stay held, safely, and the hourly sweep releases them: the manager's close, read
    // and export are still answered, and the failure is logged as one.
    function failing() {
      const made = makeService({ form: baseForm({ closedAt: new Date(Date.now() - 60_000) }) });
      made.submissionRepo.manager.query = jest.fn(() => Promise.resolve([{ n: '2' }]));
      made.submissionRepo.manager.transaction = jest.fn(() =>
        Promise.reject(new Error('lock timeout'))
      );
      const error = jest.spyOn((made.service as any).logger, 'error').mockImplementation(() => {});
      return { ...made, error };
    }

    it('still lists the answers', async () => {
      const { service, error } = failing();
      await expect(service.getSubmissions('f1')).resolves.toEqual([]);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('they stay held'),
        expect.any(Error)
      );
    });

    it('still exports the answers', async () => {
      const { service, error } = failing();
      await expect(service.exportSubmissions('f1', LABELS)).resolves.toMatchObject({
        extension: 'xlsx',
      });
      expect(error).toHaveBeenCalled();
    });

    it('still closes the form', async () => {
      const { service, error, formRepo } = failing();
      formRepo.update = jest.fn(() => Promise.resolve());
      jest.spyOn(service, 'assertFormManager').mockResolvedValue(baseForm() as any);
      await expect(service.setClosed('f1', true, 'u1', false)).resolves.toMatchObject({
        windowState: 'closed',
      });
      expect(error).toHaveBeenCalled();
    });
  });

  describe('export', () => {
    it('has no name column, and lists in a random order rather than arrival order', async () => {
      const { service, submissionRepo } = makeService();
      submissionRepo.find.mockResolvedValueOnce([
        {
          id: 's1',
          userId: null,
          answers: { q1: 'bof' },
          createdAt: new Date(Date.UTC(2026, 8, 30)),
        },
      ]);
      const { buffer } = await service.exportSubmissions('f1', LABELS);
      expect(submissionRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({ order: { id: 'ASC' } })
      );
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
      const header = (workbook.worksheets[0].getRow(1).values as unknown[]).slice(1).map(String);
      expect(header).toEqual(['Date', 'Avis']);
    });

    it('writes the week of the answer, never the day the stored value holds', async () => {
      const { service, submissionRepo } = makeService();
      // A Thursday with a time, as a row the week cut has not reached could read: its week began on
      // Monday 2026-11-16. Built with local fields, as the driver hands a zone-less `timestamp` back.
      submissionRepo.find.mockResolvedValueOnce([
        {
          id: 's1',
          userId: null,
          answers: { q1: 'bof' },
          createdAt: new Date(2026, 10, 19, 14, 3),
        },
      ]);
      const { buffer } = await service.exportSubmissions('f1', LABELS);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
      const cell = workbook.worksheets[0].getRow(2).getCell(1);
      expect(cell.numFmt).toBe('dd/mm/yyyy');
      expect((cell.value as Date).getTime()).toBe(new Date(2026, 10, 16).getTime());
    });
  });
});
