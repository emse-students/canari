import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import {
  BIO_ERASED_TEXT_RETENTION_DAYS,
  BioErasureRetentionService,
} from './bio-erasure-retention.service';

/** The erased text is kept 90 days, then blanked; the accountability row stays (lead, 2026-11-30). */
describe('BioErasureRetentionService', () => {
  let errorLog: jest.SpyInstance;
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('blanks ONLY the text, past a fixed 90-day window, and deletes no row', async () => {
    const query = jest.fn().mockResolvedValue([[], 3]);
    const service = new BioErasureRetentionService({ query } as unknown as DataSource);
    await expect(service.blankExpired()).resolves.toBe(3);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(BIO_ERASED_TEXT_RETENTION_DAYS).toBe(90);
    expect(params).toEqual([90]);
    expect(sql).toContain(`SET "erasedBio" = ''`);
    expect(sql).toContain('"erasedAt" <');
    expect(sql).not.toMatch(/DELETE/i);
    // Idempotent: an already blanked row no longer matches.
    expect(sql).toContain(`"erasedBio" <> ''`);
  });

  it('logs a failure and answers 0 rather than throwing: the next tick retries', async () => {
    const query = jest.fn().mockRejectedValue(new Error('db down'));
    const service = new BioErasureRetentionService({ query } as unknown as DataSource);
    await expect(service.blankExpired()).resolves.toBe(0);
    expect(errorLog).toHaveBeenCalled();
  });

  it('starts a sweep at boot and stops it at shutdown', () => {
    jest.useFakeTimers();
    const query = jest.fn().mockResolvedValue([[], 0]);
    const service = new BioErasureRetentionService({ query } as unknown as DataSource);
    service.onModuleInit();
    expect(query).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(60 * 60 * 1000);
    expect(query).toHaveBeenCalledTimes(2);
    service.onModuleDestroy();
    jest.advanceTimersByTime(2 * 60 * 60 * 1000);
    expect(query).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });
});
