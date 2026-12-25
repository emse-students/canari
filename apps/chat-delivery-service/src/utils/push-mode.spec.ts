/// <reference types="jest" />

import type { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { ENVELOPE_WAKE_VERSION, parseWakeVersion, readPushMode } from './push-mode';

/**
 * The switch of the content-free wake-up push, read straight from `platform_config`
 * (docs/wiki/backlog.d/push-payloads-content-free-push.md).
 */
describe('readPushMode', () => {
  const managerAnswering = (rows: unknown[]) =>
    ({ query: jest.fn().mockResolvedValue(rows) }) as unknown as EntityManager;
  const logger = () => ({ error: jest.fn() }) as unknown as Logger & { error: jest.Mock };

  it('answers the value the row holds', async () => {
    const log = logger();
    await expect(readPushMode(managerAnswering([{ push_mode: 'wake' }]), log)).resolves.toBe(
      'wake'
    );
    await expect(readPushMode(managerAnswering([{ push_mode: 'full' }]), log)).resolves.toBe(
      'full'
    );
    expect(log.error).not.toHaveBeenCalled();
  });

  it('reads a missing row as the value it is created with, and accuses it once per process', async () => {
    const log = logger();
    await expect(readPushMode(managerAnswering([]), log)).resolves.toBe('wake');
    await expect(readPushMode(managerAnswering([]), log)).resolves.toBe('wake');
    await expect(readPushMode(managerAnswering([]), log)).resolves.toBe('wake');
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('[PUSH_MODE]'));
  });

  it('throws on a value outside the two, every time', async () => {
    const log = logger();
    await expect(readPushMode(managerAnswering([{ push_mode: 'maybe' }]), log)).rejects.toThrow(
      /unknown value/
    );
    await expect(readPushMode(managerAnswering([{ push_mode: null }]), log)).rejects.toThrow(
      /unknown value/
    );
  });
});

/** The capability a registration declares (`push_token.wakeVersion`, migration 046). */
describe('parseWakeVersion', () => {
  it('reads a declared version as it is', () => {
    expect(parseWakeVersion({ wakeVersion: 0 })).toEqual({ version: 0, malformed: false });
    expect(parseWakeVersion({ wakeVersion: 2 })).toEqual({ version: 2, malformed: false });
  });

  it('stores a newer binary at the highest version this server serves - versions are cumulative', () => {
    expect(parseWakeVersion({ wakeVersion: 9 })).toEqual({
      version: ENVELOPE_WAKE_VERSION,
      malformed: false,
    });
  });

  it('reads silence as 0, and no longer reads the step-1 `wake: true` (below the 1.12.0 floor)', () => {
    expect(parseWakeVersion({})).toEqual({ version: 0, malformed: false });
    expect(parseWakeVersion({ wake: true } as object)).toEqual({
      version: 0,
      malformed: false,
    });
  });

  it('reads an unreadable version as 0 and says so', () => {
    for (const wakeVersion of ['2', 1.5, -1, null]) {
      expect(parseWakeVersion({ wakeVersion })).toEqual({
        version: 0,
        malformed: true,
      });
    }
  });
});
