/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import { verifyPushSecret, PUSH_SECRET_REJECTED } from './push-secret.guard';
import {
  memoryAccusationLedger,
  type MemoryAccusationLedger,
} from '../testing/memoryAccusationLedger';
import { REPORT_KINDS, releaseAccusation } from '../utils/report-accusations';

/**
 * `reason=no_stored_secret` has two causes the log used to word alike: a device whose session ended
 * (the session end deleted its push row - the refusal is the expected, typed answer) and a device
 * whose session lives but whose row is gone (worth a WARN). The session row separates them.
 */
describe('verifyPushSecret - a missing push row', () => {
  const logger = new Logger('test');
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;

  let ledger: MemoryAccusationLedger;
  /** The evidence read answers `evidence`; every ledger statement goes to the in-memory ledger. */
  const repo = (evidence: unknown) =>
    ({
      findOne: jest.fn().mockResolvedValue(null),
      manager: {
        query: jest.fn((sql: string, params?: unknown[]) => {
          if (sql.includes('report_accusations')) return ledger.query(sql, params);
          return evidence instanceof Error ? Promise.reject(evidence) : Promise.resolve([evidence]);
        }),
      },
    }) as never;

  afterEach(() => jest.restoreAllMocks());

  beforeEach(() => {
    ledger = memoryAccusationLedger();
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    log = jest.spyOn(logger, 'log').mockImplementation(() => undefined);
  });

  it('is an expected INFO line when the device session has ended', async () => {
    await expect(
      verifyPushSecret(
        repo({ sessionLive: false, build: '1.8.3' }),
        logger,
        'PushSecret s',
        'u1',
        'd1'
      )
    ).rejects.toMatchObject({ response: { error: PUSH_SECRET_REJECTED } });
    expect(warn).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('session=ended build=1.8.3'));
  });

  it('stays a WARN, with the build, when the session is live and the row is missing', async () => {
    await expect(
      verifyPushSecret(
        repo({ sessionLive: true, build: '1.8.7' }),
        logger,
        'PushSecret s',
        'u1',
        'd1'
      )
    ).rejects.toBeDefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('session=live build=1.8.7'));
  });

  it('stays a WARN, and says the evidence was lost, when the read fails', async () => {
    await expect(
      verifyPushSecret(repo(new Error('db down')), logger, 'PushSecret s', 'u1', 'd1')
    ).rejects.toBeDefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be read'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('session=unread'));
  });

  it('says a session-ended refusal ONCE per device however often the caller asks, and again after it registers', async () => {
    const r = repo({ sessionLive: false, build: '1.8.3' });
    for (let call = 0; call < 5; call++) {
      await verifyPushSecret(r, logger, 'PushSecret s', 'u1', 'd1').catch(() => undefined);
    }
    expect(log).toHaveBeenCalledTimes(1);

    // Another device is its own episode.
    await verifyPushSecret(r, logger, 'PushSecret s', 'u1', 'd2').catch(() => undefined);
    expect(log).toHaveBeenCalledTimes(2);

    // The device registers afresh: the episode ends, the next refusal is named again.
    await releaseAccusation(
      (r as unknown as { manager: { query: never } }).manager,
      REPORT_KINDS.pushSecretRefused,
      'u1/d1'
    );
    await verifyPushSecret(r, logger, 'PushSecret s', 'u1', 'd1').catch(() => undefined);
    expect(log).toHaveBeenCalledTimes(3);
    expect(warn).not.toHaveBeenCalled();
  });

  it('never silences a live-session refusal: every call is a WARN', async () => {
    const r = repo({ sessionLive: true, build: '1.8.7' });
    for (let call = 0; call < 3; call++) {
      await verifyPushSecret(r, logger, 'PushSecret s', 'u1', 'd1').catch(() => undefined);
    }
    expect(warn).toHaveBeenCalledTimes(3);
  });
});
