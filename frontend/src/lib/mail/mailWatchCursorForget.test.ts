import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invoke, forgetAndroidMailWatch, platform, forgetShownMailNotices } = vi.hoisted(() => ({
  invoke: vi.fn(async (..._args: unknown[]) => undefined),
  forgetAndroidMailWatch: vi.fn((..._args: unknown[]) => true),
  platform: { android: true, ios: false },
  forgetShownMailNotices: vi.fn(async (_userId: unknown, forget: () => Promise<void>) => {
    await forget();
  }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => true }));
vi.mock('$lib/utils/appVersion', () => ({
  isAndroidTauriRuntime: () => platform.android,
  isIosTauriRuntime: () => platform.ios,
}));
vi.mock('$lib/mobile/androidMailWatch', () => ({ forgetAndroidMailWatch }));
vi.mock('./mailShownNotices', () => ({ forgetShownMailNotices }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'u1' }));
vi.mock('./mailWatchSwitch.svelte', () => ({ mailNotificationsWanted: () => true }));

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
    forgetShownMailNotices.mockClear();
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
    expect(forgetShownMailNotices).not.toHaveBeenCalled();
  });

  it('iOS: the Rust erasure runs INSIDE the shown list forget, after its take-down, under its lock', async () => {
    platform.android = false;
    platform.ios = true;
    const order: string[] = [];
    forgetShownMailNotices.mockImplementationOnce(async (_u, forget) => {
      order.push('take-down');
      await forget();
    });
    invoke.mockImplementationOnce(async (cmd: unknown) => {
      order.push(String(cmd));
    });
    await forgetNativeMailWatch('u1');
    expect(forgetShownMailNotices).toHaveBeenCalledWith('u1', expect.any(Function));
    expect(order).toEqual(['take-down', 'mail_watch_forget']);
    // The mirrored faces of the banner go with it (a generation, so no store in flight survives).
    expect(invoke).toHaveBeenCalledWith('mail_faces_forget', {
      userId: 'u1',
      generation: expect.any(Number),
    });
  });
});
