import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { FormsService } from './forms.service';
import { Form } from './entities/form.entity';
import { Submission } from './entities/submission.entity';

/**
 * PAYMENT IN TWO TIMES (G-DEPOSIT, `form-instalments.ts`): what `markPaid` writes for each part, what
 * `fulfilPayment` records for each part, and what `payBalance` asks, refuses and claims. The
 * repositories are a small in-memory store: the SQL the service runs is matched by prefix and anything
 * unexpected THROWS, so a changed statement fails the test that drove it.
 */
describe('FormsService - payment in two times', () => {
  const T0 = new Date('2026-12-26T10:00:00Z');
  const MINUTE = 60 * 1000;

  type Row = Record<string, any>;

  function makeStore(
    rows: Row[],
    opts: { holdsSeat?: boolean; full?: boolean; pendingRefund?: boolean } = {}
  ) {
    const form = {
      id: 'f1',
      title: 'Trip',
      ownerId: 'owner',
      associationId: 'asso1',
      grantsCotisation: false,
      cotisationVariantKey: null,
      submitCondition: null,
      allowMultipleSubmissions: false,
      allowOnlinePayment: true,
      allowCashPayment: false,
      maxSubmissions: opts.full ? 10 : null,
      items: [],
      depositCents: 3000,
    };
    const byId = (id: string) => rows.find((r) => r.id === id)!;
    const copyRefs: string[] = [];
    const queries: string[] = [];
    const updates: Array<Record<string, unknown>> = [];
    const created: Array<Record<string, unknown>> = [];
    let now = T0;

    const manager: any = {
      query: jest.fn(async (sql: string, params: unknown[]) => {
        queries.push(sql);
        if (sql.includes('FOR UPDATE')) return [];
        if (sql.includes('FROM associations')) return [];
        if (sql.startsWith('UPDATE submissions SET "depositOrderRef"')) {
          const r = byId(params[0] as string);
          r.depositOrderRef = r.lydiaOrderRef;
          r.depositVendorToken = r.lydiaVendorToken;
          r.depositRequestId = r.paymentRequestId;
          copyRefs.push(r.id);
          return [[], 1];
        }
        if (sql.startsWith('DELETE FROM submissions')) return [[], 0];
        // A refund of one of the answer's payments, still pending (`pendingRefundOf`).
        if (sql.includes('FROM lydia_refunds'))
          return opts.pendingRefund ? [{ '?column?': 1 }] : [];
        if (sql.includes('"balanceRequestedAt" >')) {
          const r = byId(params[0] as string);
          return r.balanceRequestedAt &&
            now.getTime() - r.balanceRequestedAt.getTime() < 30 * MINUTE
            ? [{ '?column?': 1 }]
            : [];
        }
        throw new Error(`unexpected statement: ${sql}`);
      }),
      findOne: jest.fn(async (entity: unknown, { where }: { where: any }) => {
        if (entity === Form) return { ...form };
        expect(entity).toBe(Submission);
        // The "same person already holds another row" read of a late payment: none here.
        if (Array.isArray(where)) return null;
        const r = rows.find((x) => x.id === where.id);
        return r ? { ...r } : null;
      }),
      count: jest.fn(async () => (opts.holdsSeat === false ? 0 : 1)),
      sum: jest.fn(async () => (opts.full ? 10 : 0)),
      save: jest.fn(async (row: Row) => {
        Object.assign(byId(row.id), row);
        return row;
      }),
      update: jest.fn(async (_entity: unknown, id: string, values: Record<string, unknown>) => {
        updates.push({ id, ...values });
        for (const [k, v] of Object.entries(values)) {
          byId(id)[k] = typeof v === 'function' ? now : v;
        }
      }),
      transaction: undefined,
    };
    const submissionRepo: any = {
      findOne: jest.fn(async ({ where, select }: { where: any; select?: Record<string, true> }) => {
        const r = rows.find((x) => x.id === where.id);
        if (!r) return null;
        return select ? { ...r } : { ...r };
      }),
      createQueryBuilder: () => {
        const state: { set?: Record<string, unknown>; id?: string } = {};
        const builder: any = {
          update: () => builder,
          set: (v: Record<string, unknown>) => ((state.set = v), builder),
          where: (_sql: string, p?: Record<string, unknown>) => (
            (state.id = p?.id as string),
            builder
          ),
          andWhere: () => builder,
          execute: async () => {
            const [flag] = Object.keys(state.set!);
            const r = byId(state.id!);
            // A fulfilment claim (`"flag" IS NULL`); the balance release (null values) is a plain write.
            if (typeof state.set![flag] === 'function') {
              if (r[flag]) return { affected: 0 };
              r[flag] = now;
              return { affected: 1 };
            }
            Object.assign(r, state.set);
            return { affected: 1 };
          },
        };
        return builder;
      },
      // The answers of the same person waiting in line: none here.
      count: jest.fn(async () => 0),
      update: jest.fn(async (id: string, values: Record<string, unknown>) => {
        Object.assign(byId(id), values);
        return { affected: 1 };
      }),
      manager: {
        query: (sql: string, params: unknown[]) => manager.query(sql, params),
        transaction: jest.fn(async (level: string, run: (m: unknown) => Promise<unknown>) => {
          expect(level).toBe('READ COMMITTED');
          return run(manager);
        }),
      },
    };
    const formRepo: any = { findOne: jest.fn(async () => ({ ...form })) };
    const purchaseRecordService = {
      create: jest.fn(async (data: Record<string, unknown>) => {
        created.push(data);
      }),
    };
    const userTagService = { holdsTierDeliveredBy: jest.fn(async () => true) };
    const service = new FormsService(
      formRepo,
      submissionRepo,
      {} as any,
      { get: jest.fn() } as any,
      {} as any,
      userTagService as any,
      purchaseRecordService as any,
      {} as any,
      {} as any,
      {} as any,
      { enabled: () => false, tell: jest.fn() } as any,
      {} as any
    );
    return {
      service,
      rows,
      form,
      created,
      copyRefs,
      queries,
      updates,
      byId,
      manager,
      advance: (ms: number) => (now = new Date(now.getTime() + ms)),
    };
  }

  /** A deposit-and-balance answer whose request is open (the deposit's, until it lands). */
  const planRow = (over: Row = {}): Row => ({
    id: 's1',
    formId: 'f1',
    userId: 'u1',
    paymentStatus: 'pending',
    paymentMethod: null,
    totalPaid: 10000,
    depositCents: 3000,
    depositPaidAt: null,
    balanceRequestedAt: null,
    balancePaidAt: null,
    seats: 1,
    stripeSessionId: 'dep-session',
    paymentRequestId: 'dep-request',
    lydiaOrderRef: 'form:s1:aaaaaaaa',
    lydiaVendorToken: 'vendor',
    cotisationGrantedAt: null,
    purchaseRecordedAt: null,
    balanceRecordedAt: null,
    organiserNotifiedAt: null,
    ...over,
  });

  afterEach(() => jest.restoreAllMocks());

  describe('markPaid', () => {
    it('lands the DEPOSIT as paid_deposit, keeps its request apart and records only that part', async () => {
      const { service, rows, created, copyRefs } = makeStore([planRow()]);
      await expect(service.markPaid('s1', 'dep-session')).resolves.toEqual({ ok: true });
      expect(rows[0].paymentStatus).toBe('paid_deposit');
      expect(rows[0].depositPaidAt).toBeInstanceOf(Date);
      expect(rows[0].balancePaidAt).toBeNull();
      // The deposit's own order_ref and Business were copied BEFORE a balance request replaces them.
      expect(copyRefs).toEqual(['s1']);
      expect(rows[0].depositOrderRef).toBe('form:s1:aaaaaaaa');
      expect(created).toHaveLength(1);
      expect(created[0]).toMatchObject({
        amountCents: 3000,
        lydiaVendorToken: 'vendor',
        lydiaOrderRef: 'form:s1:aaaaaaaa',
      });
    });

    it("reads the deposit's own confirmation arriving again as a replay: no second record, no balance settled", async () => {
      const { service, rows, created, copyRefs } = makeStore([planRow()]);
      await service.markPaid('s1', 'dep-session');
      await service.markPaid('s1', 'dep-session');
      expect(rows[0].paymentStatus).toBe('paid_deposit');
      expect(rows[0].balancePaidAt).toBeNull();
      expect(created).toHaveLength(1);
      expect(copyRefs).toEqual(['s1']);
    });

    it('lands the BALANCE as paid and records it under its own order_ref, once', async () => {
      const { service, rows, created, byId } = makeStore([planRow()]);
      await service.markPaid('s1', 'dep-session');
      // The member asks the balance: the row's own request is replaced by the balance's.
      Object.assign(byId('s1'), {
        stripeSessionId: 'bal-session',
        paymentRequestId: 'bal-request',
        lydiaOrderRef: 'form:s1:bbbbbbbb',
        lydiaVendorToken: 'vendor2',
        balanceRequestedAt: new Date(T0.getTime() + MINUTE),
      });
      await service.markPaid('s1', 'bal-session');
      await service.markPaid('s1', 'bal-session');
      expect(rows[0].paymentStatus).toBe('paid');
      expect(rows[0].balancePaidAt).toBeInstanceOf(Date);
      expect(created).toHaveLength(2);
      expect(created[0]).toMatchObject({ amountCents: 3000, lydiaOrderRef: 'form:s1:aaaaaaaa' });
      expect(created[1]).toMatchObject({
        amountCents: 7000,
        lydiaOrderRef: 'form:s1:bbbbbbbb',
        lydiaVendorToken: 'vendor2',
      });
      expect(created[0].amountCents).toBe(3000);
      expect((created[0].amountCents as number) + (created[1].amountCents as number)).toBe(10000);
    });

    it("records a deposit whose first record failed under ITS OWN request, never the balance's that replaced it", async () => {
      const store = makeStore([planRow()]);
      const { service, rows, created, byId } = store;
      const failOnce = jest
        .spyOn((service as any).purchaseRecordService, 'create')
        .mockRejectedValueOnce(new Error('db down'));
      jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);
      await service.markPaid('s1', 'dep-session');
      expect(failOnce).toHaveBeenCalledTimes(1);
      expect(created).toHaveLength(0);
      // The balance is asked and paid before the deposit's record was ever replayed.
      Object.assign(byId('s1'), {
        stripeSessionId: 'bal-session',
        paymentRequestId: 'bal-request',
        lydiaOrderRef: 'form:s1:bbbbbbbb',
        lydiaVendorToken: 'vendor2',
        balanceRequestedAt: new Date(T0.getTime() + MINUTE),
      });
      await service.markPaid('s1', 'bal-session');
      expect(rows[0].paymentStatus).toBe('paid');
      const deposit = created.find((c) => c.amountCents === 3000);
      const balance = created.find((c) => c.amountCents === 7000);
      expect(deposit).toMatchObject({
        lydiaOrderRef: 'form:s1:aaaaaaaa',
        lydiaVendorToken: 'vendor',
      });
      expect(balance).toMatchObject({
        lydiaOrderRef: 'form:s1:bbbbbbbb',
        lydiaVendorToken: 'vendor2',
      });
    });

    it('records a deposit that landed with no seat as paid_over_capacity, the money counted as landed', async () => {
      const { service, rows, created } = makeStore([planRow({ paymentStatus: 'expired' })], {
        holdsSeat: false,
        full: true,
      });
      await service.markPaid('s1', 'dep-session');
      expect(rows[0].paymentStatus).toBe('paid_over_capacity');
      expect(rows[0].depositPaidAt).toBeInstanceOf(Date);
      expect(created[0]).toMatchObject({ amountCents: 3000 });
    });

    it('is unchanged for an answer paid in one time: paid, ONE record of the whole total, no order_ref of its own', async () => {
      const { service, rows, created, copyRefs } = makeStore([planRow({ depositCents: null })]);
      await service.markPaid('s1', 'dep-session');
      expect(rows[0].paymentStatus).toBe('paid');
      expect(rows[0].depositPaidAt).toBeNull();
      expect(copyRefs).toEqual([]);
      expect(created).toHaveLength(1);
      expect(created[0]).toMatchObject({ amountCents: 10000, lydiaOrderRef: null });
    });
  });

  describe('payBalance', () => {
    const landedRow = (over: Row = {}) =>
      planRow({
        paymentStatus: 'paid_deposit',
        depositPaidAt: T0,
        stripeSessionId: 'dep-session',
        ...over,
      });

    function ready(rows: Row[]) {
      const store = makeStore(rows);
      const issue = jest
        .spyOn(store.service as any, 'issueOnlineRequest')
        .mockResolvedValue({ checkoutUrl: 'https://pay', submissionId: 's1' });
      jest.spyOn(store.service as any, 'assertRespondentReach').mockResolvedValue(undefined);
      jest
        .spyOn(store.service as any, 'assertAssociationLiveUnderLock')
        .mockResolvedValue(undefined);
      return { ...store, issue };
    }

    it('asks the BALANCE (total - deposit) as a balance part, after claiming the row under the lock', async () => {
      const { service, issue, byId, updates } = ready([landedRow()]);
      await expect(service.payBalance('s1', 'u1', {})).resolves.toEqual({
        checkoutUrl: 'https://pay',
        submissionId: 's1',
      });
      expect(issue).toHaveBeenCalledTimes(1);
      const [, id, amount, opts] = issue.mock.calls[0] as unknown as [unknown, string, number, any];
      expect(id).toBe('s1');
      expect(amount).toBe(7000);
      expect(opts).toMatchObject({ part: 'balance', issuedFor: 'balance', guest: false });
      // The claim cleared the deposit's request from the row and stamped the hold, in the lock.
      expect(updates).toHaveLength(1);
      expect(updates[0]).toMatchObject({
        paymentRequestId: null,
        stripeSessionId: null,
        lydiaOrderRef: null,
        lydiaVendorToken: null,
      });
      expect(byId('s1').balanceRequestedAt).toBeInstanceOf(Date);
    });

    it('refuses another person, and answers a missing answer as not found', async () => {
      const { service } = ready([landedRow()]);
      await expect(service.payBalance('s1', 'u2', {})).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.payBalance('nope', 'u1', {})).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses an answer with no balance to ask, typed, and asks nothing', async () => {
      for (const status of ['pending', 'refunded', 'paid_over_capacity', 'expired']) {
        const { service, issue } = ready([landedRow({ paymentStatus: status })]);
        let thrown: unknown;
        try {
          await service.payBalance('s1', 'u1', {});
        } catch (e) {
          thrown = e;
        }
        expect(thrown).toBeInstanceOf(ConflictException);
        expect(JSON.stringify((thrown as ConflictException).getResponse())).toContain(
          'FORM_BALANCE_NOT_ASKABLE'
        );
        expect(issue).not.toHaveBeenCalled();
      }
    });

    it('answers a balance already paid in full as paid, asking nothing', async () => {
      const { service, issue } = ready([
        landedRow({ paymentStatus: 'paid', balanceRequestedAt: T0, balancePaidAt: T0 }),
      ]);
      await expect(service.payBalance('s1', 'u1', {})).resolves.toEqual({
        submissionId: 's1',
        alreadyPaid: true,
      });
      expect(issue).not.toHaveBeenCalled();
    });

    it('refuses a second press while the first one is being issued (a claim naming no request, within its hold)', async () => {
      const { service, issue } = ready([
        landedRow({
          balanceRequestedAt: new Date(T0.getTime() - MINUTE),
          stripeSessionId: null,
          paymentRequestId: null,
        }),
      ]);
      let thrown: unknown;
      try {
        await service.payBalance('s1', 'u1', {});
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(ConflictException);
      expect(JSON.stringify((thrown as ConflictException).getResponse())).toContain(
        'PAYMENT_IN_PROGRESS'
      );
      expect(issue).not.toHaveBeenCalled();
    });

    it('asks no new request when the previous balance request was found PAID', async () => {
      const { service, issue } = ready([
        landedRow({
          balanceRequestedAt: new Date(T0.getTime() - 5 * MINUTE),
          stripeSessionId: 'bal-session',
          paymentRequestId: 'bal-request',
        }),
      ]);
      const settle = jest.spyOn(service as any, 'settleOpenRequest').mockResolvedValue('paid');
      await expect(service.payBalance('s1', 'u1', {})).resolves.toEqual({
        submissionId: 's1',
        alreadyPaid: true,
      });
      expect(settle).toHaveBeenCalledTimes(1);
      expect(issue).not.toHaveBeenCalled();
    });

    it("never settles the DEPOSIT's own request as if it were the balance's", async () => {
      // The balance was never asked: the row still names the paid deposit's request.
      const { service, issue } = ready([landedRow()]);
      const settle = jest.spyOn(service as any, 'settleOpenRequest');
      await service.payBalance('s1', 'u1', {});
      expect(settle).not.toHaveBeenCalled();
      expect(issue).toHaveBeenCalledTimes(1);
    });
  });

  describe('a refund pending on the answer', () => {
    it('refuses the balance while a refund of one of its payments is pending, and claims nothing', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const { service, byId, updates } = makeStore(
        [
          planRow({
            paymentStatus: 'paid_deposit',
            depositPaidAt: T0,
            stripeSessionId: null,
            paymentRequestId: null,
          }),
        ],
        { pendingRefund: true }
      );
      const issue = jest.spyOn(service as any, 'issueOnlineRequest');
      await expect(service.payBalance('s1', 'u1', {})).rejects.toMatchObject({
        response: { code: 'FORM_BALANCE_REFUND_PENDING' },
      });
      expect(issue).not.toHaveBeenCalled();
      expect(byId('s1').balanceRequestedAt).toBeNull();
      expect(updates).toHaveLength(0);
    });
  });

  describe('a failed issue of the balance', () => {
    it('gives the claim back and never touches the answer status or its seat', async () => {
      const { service, byId } = makeStore([
        planRow({
          paymentStatus: 'paid_deposit',
          depositPaidAt: T0,
          balanceRequestedAt: T0,
          stripeSessionId: null,
          paymentRequestId: null,
          lydiaOrderRef: 'form:s1:bbbbbbbb',
        }),
      ]);
      await (service as any).releaseUnissued('s1', 'balance', 'unissued');
      expect(byId('s1').paymentStatus).toBe('paid_deposit');
      expect(byId('s1').balanceRequestedAt).toBeNull();
      expect(byId('s1').lydiaOrderRef).toBeNull();
    });

    it('keeps the claim and the order_ref when the outcome is unknown, so the next press reads it first', async () => {
      const { service, byId } = makeStore([
        planRow({
          paymentStatus: 'paid_deposit',
          depositPaidAt: T0,
          balanceRequestedAt: T0,
          stripeSessionId: null,
          paymentRequestId: null,
          lydiaOrderRef: 'form:s1:bbbbbbbb',
        }),
      ]);
      await (service as any).releaseUnissued('s1', 'balance', 'issue-unknown');
      expect(byId('s1').paymentStatus).toBe('paid_deposit');
      expect(byId('s1').balanceRequestedAt).toEqual(T0);
      expect(byId('s1').lydiaOrderRef).toBe('form:s1:bbbbbbbb');
    });
  });

  describe('the request read for a balance', () => {
    it('reads the row that holds its seat only while a balance request is out', () => {
      const { service } = makeStore([]);
      const read = (row: Row) => (service as any).lydiaRequestToRead(row, 'test');
      const uuid = '00112233445566778899aabbccddeeff';
      const asked = planRow({
        paymentStatus: 'paid_deposit',
        depositPaidAt: T0,
        balanceRequestedAt: T0,
        stripeSessionId: uuid,
      });
      expect(read(asked)).toBe(uuid);
      // The deposit's own request, balance not asked: nothing more to read.
      expect(read({ ...asked, balanceRequestedAt: null })).toBeNull();
      // Paid in full: settled.
      expect(read({ ...asked, paymentStatus: 'paid', balancePaidAt: T0 })).toBeNull();
    });
  });

  describe('money arriving where the answer no longer holds its seat', () => {
    const refundedWithBalance = (over: Row = {}) =>
      planRow({
        paymentStatus: 'refunded',
        depositPaidAt: T0,
        purchaseRecordedAt: T0,
        balanceRequestedAt: T0,
        stripeSessionId: '00112233445566778899aabbccddeeff',
        ...over,
      });

    it('a balance request paid on a REFUNDED answer is accused at ERROR AND recorded, so it can be refunded', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const { service, rows, created } = makeStore([refundedWithBalance()]);
      await service.markPaid('s1', '00112233445566778899aabbccddeeff');
      expect(rows[0].paymentStatus).toBe('refunded');
      expect(rows[0].balancePaidAt).toBeInstanceOf(Date);
      expect(created).toHaveLength(1);
      expect(created[0]).toMatchObject({ amountCents: 7000, status: 'paid' });
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(
          'BALANCE request 00112233445566778899aabbccddeeff was PAID but the answer is refunded'
        )
      );
    });

    it('a refunded row with NO balance request stays a silent replay (nothing to accuse)', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { service } = makeStore([refundedWithBalance({ balanceRequestedAt: null })]);
      await service.markPaid('s1', '00112233445566778899aabbccddeeff');
      expect(error).not.toHaveBeenCalled();
    });

    it('reads the request of a refunded row while its balance request is out, so a payment is seen', () => {
      const { service } = makeStore([]);
      expect((service as any).lydiaRequestToRead(refundedWithBalance(), 'test')).toBe(
        '00112233445566778899aabbccddeeff'
      );
    });

    it("recognises the DEPOSIT's own request repeated after the balance was asked: a replay, no ERROR", async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { service } = makeStore([
        planRow({
          paymentStatus: 'paid_deposit',
          depositPaidAt: T0,
          balanceRequestedAt: T0,
          depositRequestId: 'dep-request',
          paymentRequestId: 'bal-request',
        }),
      ]);
      jest.spyOn(service as any, 'isCallbackPayee').mockResolvedValue(true);
      await expect(
        service.confirmPaymentFromCallback('s1', {
          vendorToken: 'vendor',
          requestId: 'dep-request',
        })
      ).resolves.toEqual({ outcome: 'deposit-request-replay' });
      expect(error).not.toHaveBeenCalled();
    });

    it("still accuses a request that is neither the deposit's nor the row's", async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
      const { service } = makeStore([
        planRow({
          paymentStatus: 'paid_deposit',
          depositPaidAt: T0,
          balanceRequestedAt: T0,
          depositRequestId: 'dep-request',
          paymentRequestId: 'bal-request',
        }),
      ]);
      jest.spyOn(service as any, 'isCallbackPayee').mockResolvedValue(true);
      await service
        .confirmPaymentFromCallback('s1', { vendorToken: 'vendor', requestId: 'stranger' })
        .catch(() => undefined);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('names request stranger'));
    });
  });

  describe('settleBalanceBeforeRefund', () => {
    const open = (over: Row = {}) =>
      planRow({
        paymentStatus: 'paid_deposit',
        depositPaidAt: T0,
        balanceRequestedAt: T0,
        ...over,
      });
    beforeEach(() => {
      for (const level of ['log', 'debug', 'warn'] as const) {
        jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
      }
    });

    it('settles nothing on an answer with no open balance request', async () => {
      const { service } = makeStore([open({ balanceRequestedAt: null })]);
      const settle = jest.spyOn(service as any, 'settlePreviousBalanceRequest');
      await service.settleBalanceBeforeRefund('s1');
      expect(settle).not.toHaveBeenCalled();
    });

    it('clears the claim once the request is closed at Lydia, the seat kept', async () => {
      const { service, byId } = makeStore([open()]);
      jest.spyOn(service as any, 'settlePreviousBalanceRequest').mockResolvedValue('open-closed');
      await service.settleBalanceBeforeRefund('s1');
      expect(byId('s1')).toMatchObject({
        paymentStatus: 'paid_deposit',
        paymentRequestId: null,
        stripeSessionId: null,
        balanceRequestedAt: null,
      });
    });

    it('leaves the row to its recorded payment when the balance was found PAID', async () => {
      const { service, byId } = makeStore([open()]);
      jest.spyOn(service as any, 'settlePreviousBalanceRequest').mockResolvedValue('paid');
      await service.settleBalanceBeforeRefund('s1');
      expect(byId('s1').balanceRequestedAt).toEqual(T0);
      expect(byId('s1').paymentRequestId).toBe('dep-request');
    });

    it('refuses the refund while a request is being issued, and clears nothing', async () => {
      const { service, byId } = makeStore([open()]);
      jest
        .spyOn(service as any, 'settlePreviousBalanceRequest')
        .mockRejectedValue(new ConflictException('in progress'));
      await expect(service.settleBalanceBeforeRefund('s1')).rejects.toBeInstanceOf(
        ConflictException
      );
      expect(byId('s1').balanceRequestedAt).toEqual(T0);
    });
  });
});
