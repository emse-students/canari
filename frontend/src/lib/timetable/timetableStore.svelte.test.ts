// @vitest-environment happy-dom
/**
 * The timetable's state on the device: the navigation entry follows the account's switch, the last
 * read shows at once and offline, a fresh read replaces it, an old answer never overwrites a newer
 * one, and the hide/show of "Mes liens" is applied at once and restored when refused.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  fetchTimetableAccount: vi.fn(),
  fetchTimetableEvents: vi.fn(),
  setTimetableEnabled: vi.fn(),
  updateTimetableLink: vi.fn(),
  addTimetableLink: vi.fn(),
  removeTimetableLink: vi.fn(),
}));
vi.mock('./api', () => api);

import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import {
  loadTimetableAccount,
  openTimetable,
  patchLink,
  resetTimetableForTests,
  switchTimetable,
  activateTimetable,
  timetableFromCache,
  timetableRead,
  timetableStatus,
  timetableTabVisible,
} from './timetableStore.svelte';
import type { TimetableAccount, TimetableRead } from './api';

const link = {
  id: 'l1',
  name: 'EDT',
  color: '#2f6fed',
  hidden: false,
  maskedUrl: 'https://p.example.org/...',
};
const account = (enabled: boolean): TimetableAccount => ({ enabled, links: [{ ...link }] });
const readOf = (title: string): TimetableRead => ({
  from: '2026-09-01T00:00:00.000Z',
  to: '2027-05-01T00:00:00.000Z',
  links: [
    {
      linkId: 'l1',
      status: 'ok',
      truncated: false,
      events: [
        {
          uid: title,
          occ: '',
          title,
          start: '2026-11-09T08:00:00.000Z',
          end: '2026-11-09T09:00:00.000Z',
          allDay: false,
          room: null,
          description: null,
          teacher: null,
        },
      ],
    },
  ],
});

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  resetTimetableForTests();
  setCurrentUserId('u1');
});

describe('the navigation entry', () => {
  it('is hidden until the account says the section is on, and follows the switch', async () => {
    api.fetchTimetableAccount.mockResolvedValue(account(false));
    await loadTimetableAccount();
    expect(timetableTabVisible()).toBe(false);

    api.setTimetableEnabled.mockResolvedValue(account(true));
    await switchTimetable(true);
    expect(timetableTabVisible()).toBe(true);

    api.setTimetableEnabled.mockResolvedValue(account(false));
    await switchTimetable(false);
    expect(timetableTabVisible()).toBe(false);
  });

  it('shows from the kept copy at once, and keeps showing when the server cannot be asked', async () => {
    localStorage.setItem(
      ACCOUNT_KEY.timetableSnapshot('u1'),
      JSON.stringify({ account: account(true), read: null, readAt: null })
    );
    api.fetchTimetableAccount.mockRejectedValue(new Error('offline'));
    const loading = loadTimetableAccount();
    expect(timetableTabVisible()).toBe(true);
    await loading;
    expect(timetableTabVisible()).toBe(true);
  });

  it('is hidden for another account and when signed out', async () => {
    api.fetchTimetableAccount.mockResolvedValue(account(true));
    await loadTimetableAccount();
    expect(timetableTabVisible()).toBe(true);
    setCurrentUserId('u2');
    expect(timetableTabVisible()).toBe(false);
    setCurrentUserId(null);
    expect(timetableTabVisible()).toBe(false);
  });
});

describe('the shared activation', () => {
  beforeEach(async () => {
    api.fetchTimetableAccount.mockResolvedValue(account(false));
    await loadTimetableAccount();
    api.setTimetableEnabled.mockResolvedValue(account(true));
    api.fetchTimetableEvents.mockResolvedValue(readOf('Algebre'));
  });

  it('with an anchor, switches on then reads exactly once (the open page)', async () => {
    await activateTimetable(new Date(2026, 10, 9));
    expect(timetableTabVisible()).toBe(true);
    expect(api.setTimetableEnabled).toHaveBeenCalledWith(true);
    expect(api.fetchTimetableEvents).toHaveBeenCalledTimes(1);
  });

  it('with null, switches on and reads nothing (the card; the page reads on mount)', async () => {
    await activateTimetable(null);
    expect(timetableTabVisible()).toBe(true);
    expect(api.fetchTimetableEvents).not.toHaveBeenCalled();
  });

  it('a refused switch throws and reads nothing', async () => {
    api.setTimetableEnabled.mockRejectedValue(new Error('503'));
    await expect(activateTimetable(new Date(2026, 10, 9))).rejects.toThrow('503');
    expect(api.fetchTimetableEvents).not.toHaveBeenCalled();
  });
});

describe('reading at every opening', () => {
  beforeEach(async () => {
    api.fetchTimetableAccount.mockResolvedValue(account(true));
    await loadTimetableAccount();
  });

  it('asks the server at each opening and keeps the answer for the next, offline one', async () => {
    api.fetchTimetableEvents.mockResolvedValue(readOf('Algebre'));
    await openTimetable(new Date(2026, 10, 9));
    await openTimetable(new Date(2026, 10, 9));
    expect(api.fetchTimetableEvents).toHaveBeenCalledTimes(2);
    expect(timetableStatus()).toBe('ready');
    expect(
      JSON.parse(localStorage.getItem(ACCOUNT_KEY.timetableSnapshot('u1'))!).read.links[0].events[0]
        .title
    ).toBe('Algebre');
  });

  it('shows the kept read while the new one is on its way, and keeps it when the read fails', async () => {
    api.fetchTimetableEvents.mockResolvedValueOnce(readOf('Ancien'));
    await openTimetable(new Date(2026, 10, 9));

    let release!: (r: TimetableRead) => void;
    api.fetchTimetableEvents.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const reading = openTimetable(new Date(2026, 10, 9));
    expect(timetableStatus()).toBe('reading');
    expect(timetableRead()?.links[0].events[0].title).toBe('Ancien');
    release(readOf('Nouveau'));
    await reading;
    expect(timetableRead()?.links[0].events[0].title).toBe('Nouveau');
    expect(timetableFromCache()).toBe(false);

    api.fetchTimetableEvents.mockRejectedValueOnce(new Error('offline'));
    await openTimetable(new Date(2026, 10, 9));
    expect(timetableStatus()).toBe('failed');
    expect(timetableRead()?.links[0].events[0].title).toBe('Nouveau');
  });

  it('ends the parse of the previous account when the account switches, and of an older opening', async () => {
    api.fetchTimetableEvents.mockReturnValueOnce(new Promise(() => undefined));
    void openTimetable(new Date(2026, 10, 9));
    const first = api.fetchTimetableEvents.mock.calls[0][2] as AbortSignal;
    expect(first.aborted).toBe(false);
    // The account switch alone (no new opening) ends it: the adoption, not the next read, does it.
    setCurrentUserId('u2');
    api.fetchTimetableAccount.mockResolvedValue(account(true));
    await loadTimetableAccount();
    expect(first.aborted).toBe(true);

    api.fetchTimetableEvents.mockReturnValueOnce(new Promise(() => undefined));
    void openTimetable(new Date(2026, 10, 9));
    const older = api.fetchTimetableEvents.mock.calls[1][2] as AbortSignal;
    api.fetchTimetableEvents.mockResolvedValueOnce(readOf('Recent'));
    await openTimetable(new Date(2026, 10, 9));
    expect(older.aborted).toBe(true);
  });

  it('drops an answer older than the newest request', async () => {
    let releaseOld!: (r: TimetableRead) => void;
    api.fetchTimetableEvents.mockReturnValueOnce(new Promise((resolve) => (releaseOld = resolve)));
    const old = openTimetable(new Date(2026, 10, 9));
    api.fetchTimetableEvents.mockResolvedValueOnce(readOf('Recent'));
    await openTimetable(new Date(2026, 10, 9));
    releaseOld(readOf('Perime'));
    await old;
    expect(timetableRead()?.links[0].events[0].title).toBe('Recent');
  });
});

describe('"Mes liens" is remembered', () => {
  beforeEach(async () => {
    api.fetchTimetableAccount.mockResolvedValue(account(true));
    await loadTimetableAccount();
  });

  it('hides a link at once, writes it to the account and keeps it in the device copy', async () => {
    api.updateTimetableLink.mockResolvedValue({
      enabled: true,
      links: [{ ...link, hidden: true }],
    });
    await patchLink('l1', { hidden: true });
    expect(api.updateTimetableLink).toHaveBeenCalledWith('l1', { hidden: true });
    expect(
      JSON.parse(localStorage.getItem(ACCOUNT_KEY.timetableSnapshot('u1'))!).account.links[0].hidden
    ).toBe(true);
  });

  it('restores the previous state when the server refuses', async () => {
    api.updateTimetableLink.mockRejectedValue(new Error('refused'));
    await expect(patchLink('l1', { hidden: true })).rejects.toThrow('refused');
    api.fetchTimetableAccount.mockRejectedValue(new Error('x'));
    expect(
      JSON.parse(localStorage.getItem(ACCOUNT_KEY.timetableSnapshot('u1'))!).account.links[0].hidden
    ).toBe(false);
  });
});
