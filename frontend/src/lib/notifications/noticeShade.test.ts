import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The shade's native half: both platforms answer the same two commands, and what the listing gave
 * is handed back UNCHANGED to the removal - on Android its `postedAt` is what keeps a banner posted
 * after the listing (a notice whose row is not seen yet) in the shade.
 */
type Listed = { deepLink: string; postedAt: number | null };

const native = vi.hoisted(() => ({
  mobile: true,
  standing: [] as Listed[],
  listingFails: false,
  calls: [] as { cmd: string; args?: unknown }[],
  removeAnswer: true,
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args?: unknown) => {
    native.calls.push({ cmd, args });
    if (cmd === 'list_delivered_notices') {
      if (native.listingFails) throw new Error('shade unreadable');
      return native.standing;
    }
    if (cmd === 'remove_delivered_notices') return native.removeAnswer;
    throw new Error(`unexpected command ${cmd}`);
  },
}));
vi.mock('$lib/utils/appVersion', () => ({
  isMobileTauriRuntime: () => native.mobile,
}));

import { withdrawSeenNoticeBanners } from './noticeShade';

const BOOKINGS: Listed = { deepLink: 'fr.emse.canari://bookings', postedAt: 1000 };
const CALENDAR: Listed = { deepLink: 'fr.emse.canari://calendar', postedAt: 2000 };

describe('withdrawSeenNoticeBanners', () => {
  beforeEach(() => {
    native.mobile = true;
    native.standing = [BOOKINGS, CALENDAR];
    native.listingFails = false;
    native.calls = [];
    native.removeAnswer = true;
  });

  it('hands the seen entries back as listed, post time included, and only those', async () => {
    const gone = await withdrawSeenNoticeBanners((_key, link) => link === BOOKINGS.deepLink);
    expect(gone).toBe(1);
    expect(native.calls).toEqual([
      { cmd: 'list_delivered_notices', args: undefined },
      { cmd: 'remove_delivered_notices', args: { notices: [BOOKINGS] } },
    ]);
  });

  it('never asks the native side to remove nothing', async () => {
    expect(await withdrawSeenNoticeBanners(() => false)).toBe(0);
    expect(native.calls.map((c) => c.cmd)).toEqual(['list_delivered_notices']);
  });

  it('reads a listing that throws as nothing standing, says so, and asks no removal', async () => {
    native.listingFails = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await withdrawSeenNoticeBanners(() => true)).toBe(0);
    expect(native.calls.map((c) => c.cmd)).toEqual(['list_delivered_notices']);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[noticeShade] listing the notice banners failed')
    );
    warn.mockRestore();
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
