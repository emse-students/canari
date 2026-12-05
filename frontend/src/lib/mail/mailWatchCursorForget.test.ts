import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invoke, forgetAndroidMailWatch, platform, takeDownShownMailNotices } = vi.hoisted(() => ({
  invoke: vi.fn(async (..._args: unknown[]) => undefined),
  forgetAndroidMailWatch: vi.fn((..._args: unknown[]) => true),
  platform: { android: true, ios: false },
  takeDownShownMailNotices: vi.fn(async (..._args: unknown[]) => undefined),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => true }));
vi.mock('$lib/utils/appVersion', () => ({
  isAndroidTauriRuntime: () => platform.android,
  isIosTauriRuntime: () => platform.ios,
}));
vi.mock('$lib/mobile/androidMailWatch', () => ({ forgetAndroidMailWatch }));
vi.mock('./mailShownNotices', () => ({ takeDownShownMailNotices }));

import {
  eraseNativeMailPassword,
  forgetEveryNativeMailCopy,
  forgetNativeMailWatch,
} from './mailWatchCursor';

/**
 * REVIEW B1 OF #4213: erasing the sealed copy must stop a native run that is going, whatever the
 * page believes - so every erase path sends the bridge's `forget` (erase AND stop, one native op).
 * REVIEW P3-2: on Android that op is the ONLY deleter (the cursor too, after the runs are joined) -
 * a Rust delete beside it would be a second, unordered erasure. Elsewhere Rust erases.
 */
describe('every native erase path', () => {
  beforeEach(() => {
    invoke.mockClear();
    forgetAndroidMailWatch.mockClear();
    takeDownShownMailNotices.mockClear();
    platform.android = true;
    platform.ios = false;
  });

  it('Android: the password copy goes through the ordered native forget alone', async () => {
    await eraseNativeMailPassword('u1');
    expect(forgetAndroidMailWatch).toHaveBeenCalledWith('u1');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('Android: the whole state (D8, the switch off, the wipe) goes with the cursor, natively', async () => {
    await forgetNativeMailWatch('u1');
    expect(forgetAndroidMailWatch).toHaveBeenCalledWith('u1', true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('Android: every copy is forgotten when the account is not known (mail off, sign-out)', () => {
    forgetEveryNativeMailCopy();
    expect(forgetAndroidMailWatch).toHaveBeenCalledWith(null);
  });

  it('the other apps erase through Rust, and send no native forget', async () => {
    platform.android = false;
    await eraseNativeMailPassword('u1');
    await forgetNativeMailWatch('u1');
    forgetEveryNativeMailCopy();
    expect(forgetAndroidMailWatch).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith('mail_watch_vault_erase', { userId: 'u1' });
    expect(invoke).toHaveBeenCalledWith('mail_watch_forget', { userId: 'u1' });
    expect(takeDownShownMailNotices).not.toHaveBeenCalled();
  });

  it('iOS: the notices the page shows are taken down BEFORE Rust erases their list with the cursor', async () => {
    platform.android = false;
    platform.ios = true;
    const order: string[] = [];
    takeDownShownMailNotices.mockImplementationOnce(async () => {
      order.push('take-down');
    });
    invoke.mockImplementationOnce(async (cmd: unknown) => {
      order.push(String(cmd));
    });
    await forgetNativeMailWatch('u1');
    expect(takeDownShownMailNotices).toHaveBeenCalledWith('u1');
    expect(order).toEqual(['take-down', 'mail_watch_forget']);
  });
});
