import { Logger } from '@nestjs/common';
import { PaidNotGrantedScheduler } from './paid-not-granted.scheduler';

describe('PaidNotGrantedScheduler - the tiers paid for and not granted, every hour', () => {
  const make = (
    count: number,
    orphans = 0,
    contradicted = 0,
    debt = { flagged: 0, departed: 0, associations: 0, listed: [] as string[] }
  ) => {
    const cashiers = { cashierDebt: jest.fn().mockResolvedValue(debt) };
    const purchases = { countUnclosedPaidNotGranted: jest.fn().mockResolvedValue(count) };
    const tags = { countOrphanTierTags: jest.fn().mockResolvedValue(orphans) };
    const refunds = { countContradicted: jest.fn().mockResolvedValue(contradicted) };
    const scheduler = new PaidNotGrantedScheduler(
      purchases as never,
      tags as never,
      refunds as never,
      cashiers as never
    );
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    return { scheduler, log, warn, error, purchases, tags };
  };

  afterEach(() => jest.restoreAllMocks());

  it('reports the Lydia refunds whose late answer contradicts their settlement: count=0 at log, any at ERROR', async () => {
    const quiet = make(0, 0, 0);
    expect(await quiet.scheduler.reportContradictedRefundsOnce()).toBe(0);
    expect(quiet.log).toHaveBeenCalledWith(
      expect.stringContaining('[LYDIA_REFUND_CONTRADICTED] count=0')
    );
    jest.restoreAllMocks();
    const loud = make(0, 0, 3);
    await loud.scheduler.report();
    expect(loud.error).toHaveBeenCalledWith(
      expect.stringContaining('[LYDIA_REFUND_CONTRADICTED] count=3')
    );
  });

  it('reports the cashier debt: count=0 at log, flagged and departed rows per association at ERROR', async () => {
    const quiet = make(0);
    expect(await quiet.scheduler.reportCashierDebtOnce()).toBe(0);
    expect(quiet.log).toHaveBeenCalledWith(expect.stringContaining('[LYDIA_CASHIER_DEBT] count=0'));
    jest.restoreAllMocks();
    const loud = make(0, 0, 0, {
      flagged: 2,
      departed: 1,
      associations: 2,
      listed: ['a-1', 'a-2'],
    });
    await loud.scheduler.report();
    expect(loud.error).toHaveBeenCalledWith(
      expect.stringContaining('[LYDIA_CASHIER_DEBT] count=3: 2 cashier number(s)')
    );
    expect(loud.error).toHaveBeenCalledWith(expect.stringContaining('(a-1, a-2)'));
  });

  it('a cashier debt reading that fails is an alarm of its own and silences no other report', async () => {
    const { scheduler, error, purchases } = make(0);
    (scheduler as unknown as { cashiers: { cashierDebt: jest.Mock } }).cashiers.cashierDebt = jest
      .fn()
      .mockRejectedValue(new Error('db down'));
    await scheduler.report();
    expect(purchases.countUnclosedPaidNotGranted).toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('[LYDIA_CASHIER_DEBT] could not count')
    );
  });

  it('the daily detached-cashier sweep runs the service sweep; its failure is an ERROR of its own, never a throw', async () => {
    const { scheduler, error } = make(0);
    const sweep = jest.fn().mockResolvedValue({ retried: 0, expired: 0, closed: 0 });
    (scheduler as unknown as { cashiers: { sweepDetached: jest.Mock } }).cashiers.sweepDetached =
      sweep;
    await scheduler.sweepDetachedCashiers();
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    sweep.mockRejectedValue(new Error('db down'));
    await expect(scheduler.sweepDetachedCashiers()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('the detached-cashier sweep failed')
    );
  });

  it('prints count=0 at log level, its own liveness proof', async () => {
    const { scheduler, log, error } = make(0);
    expect(await scheduler.reportOnce()).toBe(0);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('count=0'));
    expect(error).not.toHaveBeenCalled();
  });

  it('accuses at ERROR while any marked row has no closing', async () => {
    const { scheduler, error } = make(2);
    expect(await scheduler.reportOnce()).toBe(2);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('count=2'));
    // Any product, not only a tier, and a check before a refund: the mark can over-count.
    expect(error).toHaveBeenCalledWith(expect.stringContaining('NOT delivered'));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('check what each buyer holds now'));
  });

  it('counts only the marked payments nobody has closed', async () => {
    const { scheduler } = make(0);
    await scheduler.reportOnce();
    const purchases = (scheduler as unknown as { purchases: Record<string, jest.Mock> }).purchases;
    expect(purchases.countUnclosedPaidNotGranted).toHaveBeenCalledTimes(1);
  });

  it('counts the tags of deleted tiers: count=0 at log, a WARN while any is held', async () => {
    const quiet = make(0, 0);
    expect(await quiet.scheduler.reportOrphansOnce()).toBe(0);
    expect(quiet.log).toHaveBeenCalledWith(expect.stringContaining('[ORPHAN_TIER_TAGS] count=0'));
    jest.restoreAllMocks();
    const held = make(0, 3);
    expect(await held.scheduler.reportOrphansOnce()).toBe(3);
    expect(held.warn).toHaveBeenCalledWith(expect.stringContaining('count=3'));
  });

  it('one reading failing does not silence the other', async () => {
    const { scheduler, purchases, tags, error } = make(0, 0);
    purchases.countUnclosedPaidNotGranted.mockRejectedValue(new Error('down'));
    await scheduler.report();
    expect(tags.countOrphanTierTags).toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('[PAID_NOT_GRANTED]'));
  });
});
