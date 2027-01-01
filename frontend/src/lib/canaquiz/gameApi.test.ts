import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '' }));
vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), w: vi.fn(), e: vi.fn(), i: vi.fn() } }));

import { HostViewStaleError, joinAccess, nextGame } from './gameApi';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('joinAccess', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it('answers what the server says', async () => {
    apiFetch.mockResolvedValue(json(200, { pseudonyms: false }));
    expect(await joinAccess('ABCD')).toEqual({ pseudonyms: false });
  });

  it('asks for the pseudonym as before when the server has no such route (404 with no code)', async () => {
    apiFetch.mockResolvedValue(json(404, { statusCode: 404, message: 'Cannot GET /x' }));
    expect(await joinAccess('ABCD')).toEqual({ pseudonyms: true });
  });

  it('keeps the typed "no such game" refusal: a 404 that carries a code throws', async () => {
    apiFetch.mockResolvedValue(json(404, { code: 'CANAQUIZ_CODE_UNKNOWN', message: 'no' }));
    await expect(joinAccess('ABCD')).rejects.toMatchObject({
      status: 404,
      code: 'CANAQUIZ_CODE_UNKNOWN',
    });
  });

  it('keeps a transport failure a failure', async () => {
    apiFetch.mockImplementation(async () => {
      throw new Error('network down');
    });
    const err = await joinAccess('ABCD').then(
      () => null,
      (e: unknown) => e
    );
    expect(err).toMatchObject({ message: 'network down' });
  });
});

describe('nextGame', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it('classifies a typed bad-state refusal as a stale host view, whatever its prose says', async () => {
    apiFetch.mockResolvedValue(json(409, { code: 'CANAQUIZ_BAD_STATE', message: 'anything' }));
    await expect(nextGame('g1', 'question')).rejects.toBeInstanceOf(HostViewStaleError);
  });

  it('keeps any other refusal a refusal (a 409 with another code, a 404)', async () => {
    apiFetch.mockResolvedValue(json(409, { code: 'CANAQUIZ_REVISION_CONFLICT', message: 'x' }));
    await expect(nextGame('g1', 'question')).rejects.toMatchObject({ status: 409 });
    apiFetch.mockResolvedValue(json(404, { code: 'CANAQUIZ_GAME_UNKNOWN', message: 'x' }));
    const err = await nextGame('g1', 'question').then(
      () => null,
      (e: unknown) => e
    );
    expect(err).not.toBeInstanceOf(HostViewStaleError);
  });

  it('resolves when the server accepted it', async () => {
    apiFetch.mockResolvedValue(json(200, {}));
    await expect(nextGame('g1', 'lobby')).resolves.toBeUndefined();
  });
});

describe('nextGame body', () => {
  it('sends the brainstorm step only when there is one (an old server keeps reading `from`)', async () => {
    apiFetch.mockReset();
    apiFetch.mockImplementation(async () => json(200, {}));
    await nextGame('g1', 'question', 'group');
    await nextGame('g1', 'reveal');
    expect(JSON.parse(apiFetch.mock.calls[0][1].body)).toEqual({
      from: 'question',
      phase: 'group',
    });
    expect(JSON.parse(apiFetch.mock.calls[1][1].body)).toEqual({ from: 'reveal' });
  });
});
