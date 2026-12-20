/** The Menu's seat check asks the server once per account and session, and forgets on a seat change. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ account: 'a', schemes: [] as unknown[] }));
const apiFetch = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true, json: async () => state.schemes }) as unknown as Response)
);
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '' }));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => state.account }));

const api = await import('./api');

beforeEach(() => {
  apiFetch.mockClear();
  state.account = 'a';
  state.schemes = [{ id: 's' }];
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

describe('the referent seat memo', () => {
  it('asks once per account, answers the next opens from memory, and never leaks across accounts', async () => {
    state.account = 'once';
    expect(await api.hasReferentSeat()).toBe(true);
    expect(await api.hasReferentSeat()).toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    state.account = 'other';
    state.schemes = [];
    expect(await api.hasReferentSeat()).toBe(false);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('is refreshed by the referents pages list and forgotten by a call that changes a seat', async () => {
    state.account = 'b';
    await api.hasReferentSeat();
    state.schemes = [];
    await api.listMySchemes();
    expect(await api.hasReferentSeat()).toBe(false);
    apiFetch.mockClear();
    state.schemes = [{ id: 's' }];
    await api.appendTeamEntry('s', 'entry');
    apiFetch.mockClear();
    expect(await api.hasReferentSeat()).toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });
});
