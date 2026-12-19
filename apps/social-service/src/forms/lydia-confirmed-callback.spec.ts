import { Logger } from '@nestjs/common';
import { LydiaReconciliationService } from './lydia-reconciliation.service';
import { readVerifiedRequestState } from './verified-request-state';
import { ProductsService } from '../associations/products.service';

jest.mock('./verified-request-state', () => ({ readVerifiedRequestState: jest.fn() }));
const read = readVerifiedRequestState as jest.MockedFunction<typeof readVerifiedRequestState>;

/**
 * A CONFIRM CALLBACK THAT LYDIA'S OWN STATE LAGS BEHIND (backlog "a confirmed Lydia callback
 * answered `open`"). The callback is evidence that schedules a re-read, NEVER a payment: money is
 * recorded only on Lydia's verified answer, and a confirm Lydia keeps answering `open` grants nothing.
 */
const CHECKOUT = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  read.mockReset();
  process.env.LYDIA_RECONCILE_ENABLED = 'true';
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
});
afterEach(() => {
  delete process.env.LYDIA_RECONCILE_ENABLED;
  jest.restoreAllMocks();
});

describe('ProductsService.handlePurchaseCompleted - a verified confirm Lydia still reads open', () => {
  function makeService(opts: {
    stateRead: string;
    dbStatus: string;
    affected?: number;
    afterUpdateStatus?: string;
  }) {
    const update = jest.fn(() => Promise.resolve({ affected: opts.affected ?? 1 }));
    const completePaidWithoutRequestId = jest.fn(() => Promise.resolve());
    const service = Object.assign(Object.create(ProductsService.prototype) as object, {
      logger: new Logger('ProductsService'),
      checkoutRepo: {
        // First read: the snapshot (open). Later reads: the database now.
        findOne: jest
          .fn()
          .mockResolvedValueOnce({
            id: CHECKOUT,
            productId: 'prod-1',
            vendorToken: 'vendor-b',
            requestId: 'r1',
            status: 'open',
          })
          .mockResolvedValueOnce({ id: CHECKOUT, status: opts.dbStatus })
          .mockResolvedValue({ id: CHECKOUT, status: opts.afterUpdateStatus ?? opts.dbStatus }),
        update,
      },
      readAndApplyRequestState: jest.fn(() => Promise.resolve(opts.stateRead)),
      completePaidWithoutRequestId,
    }) as unknown as ProductsService;
    return { service, update, completePaidWithoutRequestId };
  }

  it('keeps the callback as evidence and records nothing when Lydia still answers open', async () => {
    const { service, update, completePaidWithoutRequestId } = makeService({
      stateRead: 'open',
      dbStatus: 'open',
    });
    await expect(
      service.handlePurchaseCompleted('prod-1', CHECKOUT, 'r1', 'vendor-b')
    ).resolves.toEqual({ outcome: 'open' });
    expect(update).toHaveBeenCalledTimes(1);
    const [where, patch] = update.mock.calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(where).toMatchObject({ id: CHECKOUT, status: 'open' });
    expect(patch.confirmCallbackAt).toBeInstanceOf(Date);
    expect(completePaidWithoutRequestId).not.toHaveBeenCalled();
  });

  it('completes the record when another path settled the attempt between the snapshot and the read', async () => {
    const { service, update, completePaidWithoutRequestId } = makeService({
      stateRead: 'open',
      dbStatus: 'paid',
    });
    await expect(
      service.handlePurchaseCompleted('prod-1', CHECKOUT, 'r1', 'vendor-b')
    ).resolves.toEqual({ outcome: 'paid' });
    expect(completePaidWithoutRequestId).toHaveBeenCalledWith(CHECKOUT, 'r1');
    expect(update).not.toHaveBeenCalled();
  });

  it('completes the record when the attempt is paid BETWEEN the read and the evidence write', async () => {
    // The snapshot and the first re-read say open; the write touches 0 rows because the payer's
    // return paid it in the gap; the next read says paid.
    const { service, completePaidWithoutRequestId } = makeService({
      stateRead: 'open',
      dbStatus: 'open',
      affected: 0,
      afterUpdateStatus: 'paid',
    });
    await expect(
      service.handlePurchaseCompleted('prod-1', CHECKOUT, 'r1', 'vendor-b')
    ).resolves.toEqual({ outcome: 'paid' });
    expect(completePaidWithoutRequestId).toHaveBeenCalledWith(CHECKOUT, 'r1');
  });

  it('keeps no evidence for a request Lydia says is closed', async () => {
    const { service, update } = makeService({ stateRead: 'declined', dbStatus: 'declined' });
    await service.handlePurchaseCompleted('prod-1', CHECKOUT, 'r1', 'vendor-b');
    expect(update).not.toHaveBeenCalled();
  });
});

describe('LydiaReconciliationService.sweepConfirmedCallbacks', () => {
  function builder(rows: unknown[]) {
    const qb: Record<string, jest.Mock> = {};
    for (const name of ['where', 'andWhere', 'orderBy', 'addOrderBy', 'limit'])
      qb[name] = jest.fn(() => qb);
    qb.getMany = jest.fn(async () => rows);
    return qb;
  }
  function makeService(rows: unknown[]) {
    const productsService = { applyRequestState: jest.fn(async () => 'paid') };
    const qb = builder(rows);
    const update = jest.fn(() => Promise.resolve({ affected: 1 }));
    const service = new LydiaReconciliationService(
      {} as never,
      { createQueryBuilder: jest.fn(() => qb), update } as never,
      {} as never,
      productsService as never
    );
    return { service, productsService, qb, update };
  }
  const row = { id: CHECKOUT, vendorToken: 'vendor-b', amountCents: 1000, requestUuid: 'u1' };

  it('selects only open attempts that hold a minute-old confirm evidence', async () => {
    const { service, qb } = makeService([]);
    await service.sweepConfirmedCallbacks();
    const where = qb.andWhere.mock.calls.map((c) => String(c[0])).join(' | ');
    expect(where).toContain('"confirmCallbackAt" IS NOT NULL');
    expect(where).toContain("interval '1 minute'");
    // An order_ref read is unprovable, so a row with no uuid is never asked about here.
    expect(where).toContain('"requestUuid" IS NOT NULL');
    expect(read).not.toHaveBeenCalled();
  });

  it('records the payment only on a VERIFIED paid answer', async () => {
    const { service, productsService } = makeService([row]);
    read.mockResolvedValue({ verification: 'verified', state: 'paid', raw: '1' });
    await service.sweepConfirmedCallbacks();
    expect(productsService.applyRequestState).toHaveBeenCalledWith(row, 'paid', '1');
  });

  it.each([
    [
      'a forged confirm Lydia keeps answering open',
      { verification: 'verified', state: 'open', raw: '0' },
    ],
    ['an unsigned paid', { verification: 'unsigned', state: 'paid', raw: '1' }],
    [
      'a paid that does not verify over the amount',
      { verification: 'mismatch', state: 'paid', raw: '1' },
    ],
  ])('grants nothing for %s', async (_what, answer) => {
    const { service, productsService } = makeService([row]);
    read.mockResolvedValue(answer as never);
    await service.sweepConfirmedCallbacks();
    expect(productsService.applyRequestState).not.toHaveBeenCalled();
  });

  it('keeps going and logs when one read fails', async () => {
    const other = { ...row, id: 'other' };
    const { service, productsService } = makeService([row, other]);
    read.mockRejectedValueOnce(new Error('core down'));
    read.mockResolvedValueOnce({ verification: 'verified', state: 'paid', raw: '1' });
    await service.sweepConfirmedCallbacks();
    expect(productsService.applyRequestState).toHaveBeenCalledTimes(1);
    expect(Logger.prototype.error).toHaveBeenCalled();
  });

  it('reads the longest-unread first and stamps each read, so open answers cannot starve the others', async () => {
    const { service, qb, update } = makeService([row]);
    read.mockResolvedValue({ verification: 'verified', state: 'open', raw: '0' });
    await service.sweepConfirmedCallbacks();
    expect(qb.orderBy).toHaveBeenCalledWith('c."confirmCallbackReadAt"', 'ASC', 'NULLS FIRST');
    expect(update).toHaveBeenCalledWith(
      { id: CHECKOUT },
      { confirmCallbackReadAt: expect.any(Date) }
    );
  });

  it('says a mismatch at ERROR once per attempt, from the stored stamp', async () => {
    const mismatch = { verification: 'mismatch', state: 'paid', raw: '1' };
    const first = makeService([row]);
    read.mockResolvedValue(mismatch as never);
    await first.service.sweepConfirmedCallbacks();
    expect(Logger.prototype.error).toHaveBeenCalledTimes(1);
    expect(first.update).toHaveBeenCalledWith(
      { id: CHECKOUT },
      { confirmCallbackMismatchAt: expect.any(Date) }
    );
    (Logger.prototype.error as jest.Mock).mockClear();
    const again = makeService([{ ...row, confirmCallbackMismatchAt: new Date() }]);
    await again.service.sweepConfirmedCallbacks();
    expect(Logger.prototype.error).not.toHaveBeenCalled();
    expect(again.productsService.applyRequestState).not.toHaveBeenCalled();
  });

  it('is off with the sweep switch: nothing is read', async () => {
    delete process.env.LYDIA_RECONCILE_ENABLED;
    const { service, qb } = makeService([row]);
    await service.sweepConfirmedCallbacks();
    expect(qb.getMany).not.toHaveBeenCalled();
  });
});
