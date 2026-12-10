/// <reference types="jest" />
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { AccountThrottlerGuard } from '../common/guards/account-throttler.guard';
import {
  APP_LOG_DAILY_LIMIT,
  APP_LOG_ERROR_CODES,
  APP_LOG_MAX_BYTES,
  APP_LOG_RETENTION_DAYS,
  AppLogRetentionService,
  AppLogService,
} from './app-log.service';
import { AppLogAdminController, AppLogSendController } from './app-log.controller';
import type { AppLogSubmission } from './entities/app-log-submission.entity';

const body = { text: '# Canari in-app log\nline', version: '1.10.0', platform: 'android-app' };

/** A DataSource whose transaction hands `query` to the callback as the entity manager. */
function dataSourceWith(query: jest.Mock): DataSource {
  return {
    transaction: async (cb: (em: unknown) => Promise<unknown>) => cb({ query }),
  } as unknown as DataSource;
}

describe('AppLogService.submit', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const service = (query: jest.Mock) =>
    new AppLogService({} as Repository<AppLogSubmission>, dataSourceWith(query));

  it('refuses a log over the cap with a typed 413 and touches nothing', async () => {
    const query = jest.fn();
    const big = { ...body, text: 'x'.repeat(APP_LOG_MAX_BYTES + 1) };
    await expect(service(query).submit('u1', big)).rejects.toMatchObject({
      status: 413,
      response: { code: APP_LOG_ERROR_CODES.TOO_LARGE },
    });
    expect(query).not.toHaveBeenCalled();
  });

  it('counts bytes, not characters: a multibyte text over the cap is refused', async () => {
    const query = jest.fn();
    const big = { ...body, text: 'é'.repeat(APP_LOG_MAX_BYTES / 2 + 1) };
    await expect(service(query).submit('u1', big)).rejects.toMatchObject({ status: 413 });
  });

  it('stores a log at the cap exactly', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ n: 0 }])
      .mockResolvedValueOnce([{ id: 'abc' }]);
    const exact = { ...body, text: 'x'.repeat(APP_LOG_MAX_BYTES) };
    await expect(service(query).submit('u1', exact)).resolves.toEqual({ id: 'abc' });
  });

  it('refuses a malformed body with a typed 400', async () => {
    await expect(
      service(jest.fn()).submit('u1', { text: '', version: '1', platform: 'web' })
    ).rejects.toMatchObject({
      status: 400,
      response: { code: APP_LOG_ERROR_CODES.INVALID },
    });
    await expect(service(jest.fn()).submit('u1', null)).rejects.toMatchObject({ status: 400 });
  });

  it('refuses with a typed 429 once the durable daily count is reached, and inserts nothing', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ n: APP_LOG_DAILY_LIMIT }]);
    await expect(service(query).submit('u1', body)).rejects.toMatchObject({
      status: 429,
      response: { code: APP_LOG_ERROR_CODES.RATE_LIMITED },
    });
    expect(query).toHaveBeenCalledTimes(2);
    const countSql = String(query.mock.calls[1][0]);
    expect(countSql).toContain('app_log_submissions');
    expect(countSql).toContain('24 hours');
  });

  it('stores the id, version, platform and size of the sender', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ n: APP_LOG_DAILY_LIMIT - 1 }])
      .mockResolvedValueOnce([{ id: 'row-1' }]);
    await expect(service(query).submit('u1', body)).resolves.toEqual({ id: 'row-1' });
    expect(query.mock.calls[2][1]).toEqual([
      'u1',
      '1.10.0',
      'android-app',
      Buffer.byteLength(body.text),
      body.text,
    ]);
  });
});

describe('the app-log routes', () => {
  const guardsOn = (cls: { prototype: object }, handler: string): unknown[] =>
    (Reflect.getMetadata(
      '__guards__',
      (cls.prototype as Record<string, object>)[handler]
    ) as unknown[]) ?? [];

  it('reading the list and a text is for a platform admin only', () => {
    expect(guardsOn(AppLogAdminController, 'list')).toEqual([NginxAuthGuard, GlobalAdminGuard]);
    expect(guardsOn(AppLogAdminController, 'get')).toEqual([NginxAuthGuard, GlobalAdminGuard]);
  });

  it('no route of the sending controller is an admin read, and sending needs a signed-in account', () => {
    expect(guardsOn(AppLogSendController, 'submit')).toEqual([
      NginxAuthGuard,
      AccountThrottlerGuard,
    ]);
    expect(Object.getOwnPropertyNames(AppLogSendController.prototype)).toEqual([
      'constructor',
      'submit',
    ]);
  });

  it('answers the stored text and logs who read it', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const controller = new AppLogAdminController({
      get: jest.fn().mockResolvedValue({ body: 'the text' }),
    } as never);
    await expect(controller.get(' ADMIN ', 'id-1')).resolves.toBe('the text');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('admin read log id-1'));
    log.mockRestore();
  });
});

describe('AppLogRetentionService', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('deletes by age on app_log_submissions alone, with the 30 day window', async () => {
    const query = jest.fn().mockResolvedValue([[], 3]);
    const n = await new AppLogRetentionService({ query } as unknown as DataSource).deleteExpired();
    expect(n).toBe(3);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(
      /^DELETE FROM app_log_submissions WHERE received_at < now\(\) - make_interval\(days => \$1\)$/
    );
    expect(params).toEqual([APP_LOG_RETENTION_DAYS]);
    expect(APP_LOG_RETENTION_DAYS).toBe(30);
  });

  it('logs a failure and answers 0 instead of throwing', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const query = jest.fn().mockRejectedValue(new Error('db down'));
    await expect(
      new AppLogRetentionService({ query } as unknown as DataSource).deleteExpired()
    ).resolves.toBe(0);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('db down'));
  });
});
