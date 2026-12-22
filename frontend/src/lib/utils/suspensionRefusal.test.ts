import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSuspendedError } from '$lib/stores/authErrors';
import { clearAccountSuspension, getAccountSuspension } from '$lib/stores/accountSuspension.svelte';
import { raiseIfSuspended, refusingSuspension, suspensionBodyOf } from './suspensionRefusal';
import { trackedFetch } from './trackedFetch';

const json = (body: unknown, status = 403): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  clearAccountSuspension();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  clearAccountSuspension();
  vi.restoreAllMocks();
});

describe('raiseIfSuspended', () => {
  it('throws the typed error for the suspension 403 and notes it, with the details when given', async () => {
    const body = {
      statusCode: 403,
      code: 'ACCOUNT_SUSPENDED',
      suspendedAt: '2026-12-20T10:00:00Z',
    };

    await expect(raiseIfSuspended(json(body))).rejects.toBeInstanceOf(AccountSuspendedError);

    expect(getAccountSuspension()).toEqual({ suspendedAt: '2026-12-20T10:00:00Z', reason: null });
  });

  it.each([
    ['another 403 of ours', json({ statusCode: 403, message: 'Forbidden' })],
    ['a 403 with a coded refusal', json({ code: 'NOT_A_MEMBER', message: 'x' })],
    [
      'an edge page',
      new Response('<html>ban</html>', { status: 403, headers: { 'content-type': 'text/html' } }),
    ],
    ['a 401 with the code (not a 403)', json({ code: 'ACCOUNT_SUSPENDED' }, 401)],
    ['a 200', json({ ok: true }, 200)],
    [
      'a 403 whose JSON does not parse',
      new Response('{', { status: 403, headers: { 'content-type': 'application/json' } }),
    ],
  ])('returns %s untouched and notes nothing', async (_name, res) => {
    expect(await raiseIfSuspended(res)).toBe(res);
    expect(getAccountSuspension()).toBeNull();
  });

  it('leaves the caller its own body to read', async () => {
    const res = json({ statusCode: 403, message: 'Forbidden' });
    await raiseIfSuspended(res);
    expect(await res.json()).toEqual({ statusCode: 403, message: 'Forbidden' });
  });

  it('refusingSuspension wraps a fetch', async () => {
    const f = refusingSuspension(vi.fn(async () => json({ code: 'ACCOUNT_SUSPENDED' })) as never);
    await expect(f('https://x/')).rejects.toBeInstanceOf(AccountSuspendedError);
  });

  it('suspensionBodyOf reads from a clone', async () => {
    const res = json({ code: 'ACCOUNT_SUSPENDED' });
    expect(await suspensionBodyOf(res)).not.toBeNull();
    expect(res.bodyUsed).toBe(false);
  });
});

describe('trackedFetch, the seam every first-party request passes', () => {
  const suspended = () => json({ statusCode: 403, code: 'ACCOUNT_SUSPENDED' });

  it('throws AccountSuspendedError for a suspended answer, so no reader sees a 403', async () => {
    await expect(
      trackedFetch(vi.fn(async () => suspended()) as never, 'https://x/api/a', { method: 'GET' })
    ).rejects.toBeInstanceOf(AccountSuspendedError);
    expect(getAccountSuspension()).not.toBeNull();
  });

  it('returns it when the caller reads the answer itself (the refresh carries the details)', async () => {
    const res = await trackedFetch(
      vi.fn(async () => suspended()) as never,
      'https://x/api/auth/refresh',
      { method: 'POST' },
      { readsSuspension: true }
    );
    expect(res.status).toBe(403);
    expect(getAccountSuspension()).toBeNull();
  });
});
