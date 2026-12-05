import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The shade's native half: both platforms answer the same two commands, by link. Android in
 * particular never goes through the notification plugin's `active()` any more - it read every extra
 * of every notification with `Bundle.getString` and logged a ClassCastException stack per
 * notification on Android 16 (`android.reduced.images` is a Boolean).
 */
const native = vi.hoisted(() => ({
  mobile: true,
  standing: [] as string[],
  calls: [] as { cmd: string; args?: unknown }[],
  removeAnswer: true,
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args?: unknown) => {
    native.calls.push({ cmd, args });
    if (cmd === 'list_delivered_notices') return native.standing;
    if (cmd === 'remove_delivered_notices') return native.removeAnswer;
    throw new Error(`unexpected command ${cmd}`);
  },
}));
vi.mock('$lib/utils/appVersion', () => ({
  isMobileTauriRuntime: () => native.mobile,
}));
// The plugin must not be reached for the listing: a call to it fails the test.
vi.mock('@tauri-apps/plugin-notification', () => ({
  active: () => {
    throw new Error('the plugin listing was called');
  },
  removeActive: () => {
    throw new Error('the plugin removal was called');
  },
}));

import { withdrawSeenNoticeBanners } from './noticeShade';

const BOOKINGS = 'fr.emse.canari://bookings';
const CALENDAR = 'fr.emse.canari://calendar';

describe('withdrawSeenNoticeBanners', () => {
  beforeEach(() => {
    native.mobile = true;
    native.standing = [BOOKINGS, CALENDAR];
    native.calls = [];
    native.removeAnswer = true;
  });

  it('lists through the command and removes the seen links only', async () => {
    const gone = await withdrawSeenNoticeBanners((_key, link) => link === BOOKINGS);
    expect(gone).toBe(1);
    expect(native.calls).toEqual([
      { cmd: 'list_delivered_notices', args: undefined },
      { cmd: 'remove_delivered_notices', args: { deepLinks: [BOOKINGS] } },
    ]);
  });

  it('never asks the native side to remove nothing', async () => {
    const gone = await withdrawSeenNoticeBanners(() => false);
    expect(gone).toBe(0);
    expect(native.calls.map((c) => c.cmd)).toEqual(['list_delivered_notices']);
  });

  it('asks nothing where there is no native shade', async () => {
    native.mobile = false;
    expect(await withdrawSeenNoticeBanners(() => true)).toBe(0);
    expect(native.calls).toEqual([]);
  });

  it('says so when the native side refuses the removal', async () => {
    native.removeAnswer = false;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await withdrawSeenNoticeBanners(() => true);
    expect(error).toHaveBeenCalledWith(
      '[noticeShade] the native side refused to remove the notice banners'
    );
    error.mockRestore();
  });
});
