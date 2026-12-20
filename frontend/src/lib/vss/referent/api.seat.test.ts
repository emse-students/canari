/**
 * The Menu's seat check: a TRUE is remembered per account for the session, a false never is, and an
 * answer asked before a seat changed (or for another account) is dropped.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  account: 'a',
  schemes: [] as unknown[],
  /** When set, the next request waits for it (an answer in flight). */
  gate: null as null | Promise<void>,
}));
const apiFetch = vi.hoisted(() =>
  vi.fn(async () => {
    const answer = state.schemes;
    if (state.gate) await state.gate;
    return { ok: true, json: async () => answer } as unknown as Response;
  })
);
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '' }));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => state.account }));

const api = await import('./api');

let n = 0;
beforeEach(() => {
  apiFetch.mockClear();
  // A fresh account per test: the memo is module state.
  state.account = `acc-${(n += 1)}`;
  state.schemes = [{ id: 's' }];
  state.gate = null;
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

/** Every call that changes a seat, each of which must forget the memo. */
const seatChanges: [string, () => Promise<unknown>][] = [
  ['appendTeamEntry', () => api.appendTeamEntry('s', 'entry')],
  ['createScheme', () => api.createScheme({ name: 'n', root: 'r', demonstration: false })],
  ['restoreTeamEntries', () => api.restoreTeamEntries('s', ['entry'])],
];

describe('the referent seat memo', () => {
  it('remembers a true, answers the next opens from memory, and never leaks across accounts', async () => {
    expect(await api.hasReferentSeat()).toBe(true);
    expect(await api.hasReferentSeat()).toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    state.account = `${state.account}-other`;
    state.schemes = [];
    expect(await api.hasReferentSeat()).toBe(false);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('never serves a false from memory: a seat granted from another phone shows at the next open', async () => {
    state.schemes = [];
    expect(await api.hasReferentSeat()).toBe(false);
    state.schemes = [{ id: 's' }];
    expect(await api.hasReferentSeat()).toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('is refreshed by the referents pages list', async () => {
    await api.hasReferentSeat();
    state.schemes = [];
    await api.listMySchemes();
    apiFetch.mockClear();
    expect(await api.hasReferentSeat()).toBe(false);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it.each(seatChanges)('%s forgets a remembered seat', async (_name, change) => {
    await api.hasReferentSeat();
    await change();
    apiFetch.mockClear();
    expect(await api.hasReferentSeat()).toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it.each(seatChanges)('%s drops an answer that was in flight', async (_name, change) => {
    let release!: () => void;
    state.gate = new Promise<void>((resolve) => (release = resolve));
    const asking = api.hasReferentSeat();
    state.gate = null;
    await change();
    release();
    expect(await asking).toBe(true);
    apiFetch.mockClear();
    // Nothing was stored by the stale answer: this asks the server again.
    await api.hasReferentSeat();
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('stores an answer under the account that asked, not the one signed in when it arrives', async () => {
    const asker = state.account;
    let release!: () => void;
    state.gate = new Promise<void>((resolve) => (release = resolve));
    const asking = api.hasReferentSeat();
    state.gate = null;
    state.account = `${asker}-switched`;
    release();
    await asking;
    apiFetch.mockClear();
    // The switched account has no memo of its own: it asks.
    await api.hasReferentSeat();
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });
});
