// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * "TÉLÉPHONE DÉVERROUILLÉ" IS A FACT READ NATIVELY (security review of #4470, M4): the call-only
 * unlock opens only when the phone answers unlocked and active. Every missing or failing read is
 * `false` - the lock, as before - and is said.
 */

const platform = vi.hoisted(() => ({ android: false, ios: false }));
vi.mock('$lib/utils/appVersion', () => ({
  isAndroidTauriRuntime: () => platform.android,
  isIosTauriRuntime: () => platform.ios,
}));

import { deviceUnlockedAndActive } from './deviceLock';

type W = Record<string, unknown>;
const log = vi.fn();

afterEach(() => {
  platform.android = false;
  platform.ios = false;
  delete (window as unknown as W).canariDeviceLock;
  delete (window as unknown as W).webkit;
  log.mockReset();
});

describe('Android', () => {
  it('answers the bridge: unlocked and resumed', async () => {
    platform.android = true;
    (window as unknown as W).canariDeviceLock = { unlockedAndActive: async () => true };
    await expect(deviceUnlockedAndActive(log)).resolves.toBe(true);
  });

  it('locked (or paused) is false', async () => {
    platform.android = true;
    (window as unknown as W).canariDeviceLock = { unlockedAndActive: async () => false };
    await expect(deviceUnlockedAndActive(log)).resolves.toBe(false);
  });

  it('a missing bridge or a throwing read is false, said as an ERROR', async () => {
    platform.android = true;
    await expect(deviceUnlockedAndActive(log)).resolves.toBe(false);
    (window as unknown as W).canariDeviceLock = {
      unlockedAndActive: async () => {
        throw new Error('keyguard');
      },
    };
    await expect(deviceUnlockedAndActive(log)).resolves.toBe(false);
    expect(log.mock.calls.filter(([l]) => String(l).includes('ERROR'))).toHaveLength(2);
  });
});

describe('iOS', () => {
  const handler = (reply: unknown) => ({
    messageHandlers: { canariDeviceLock: { postMessage: async () => reply } },
  });

  it('active AND protected data available is true', async () => {
    platform.ios = true;
    (window as unknown as W).webkit = handler({ active: true, protectedData: true });
    await expect(deviceUnlockedAndActive(log)).resolves.toBe(true);
  });

  it('a background launch (PushKit) or a locked screen is false', async () => {
    platform.ios = true;
    (window as unknown as W).webkit = handler({ active: false, protectedData: true });
    await expect(deviceUnlockedAndActive(log)).resolves.toBe(false);
    (window as unknown as W).webkit = handler({ active: true, protectedData: false });
    await expect(deviceUnlockedAndActive(log)).resolves.toBe(false);
  });

  it('a missing handler or a refused question is false', async () => {
    platform.ios = true;
    await expect(deviceUnlockedAndActive(log)).resolves.toBe(false);
    (window as unknown as W).webkit = {
      messageHandlers: {
        canariDeviceLock: {
          postMessage: async () => {
            throw new Error('refused');
          },
        },
      },
    };
    await expect(deviceUnlockedAndActive(log)).resolves.toBe(false);
  });
});

it('the web and the desktop are never a phone unlocked for a call', async () => {
  await expect(deviceUnlockedAndActive(log)).resolves.toBe(false);
});
