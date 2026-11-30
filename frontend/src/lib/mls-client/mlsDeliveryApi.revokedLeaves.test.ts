import {
  MlsDeliveryApi,
  REVOKED_LEAVES_MAX_IDENTITIES,
  type MlsDeliveryFetch,
} from './mlsDeliveryApi';
import { DEADLINE_MS, RequestDeadlineError } from '$lib/utils/requestDeadline';

/**
 * `fetchRevokedLeaves` is the one revocation read a KEY group has. It feeds a destructive collector,
 * so it is an ALLOWLIST (only an identity it sent can come back) and it THROWS on anything that is
 * not an answer - an unanswered question must never reach the caller looking like "none revoked".
 *
 * It asks `GET` (the revoked devices among the group's members, intersected with the tree HERE, so
 * no tree travels) and falls back to the `POST` of an older server (weak-network audit 4.3).
 */
interface Call {
  method: string;
  url: string;
  body: { identities: string[] } | null;
}

function api(answer: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl: MlsDeliveryFetch = async (input, init) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url: String(input),
      body: init?.body ? (JSON.parse(String(init.body)) as { identities: string[] }) : null,
    };
    calls.push(call);
    return answer(call);
  };
  return {
    api: new MlsDeliveryApi({
      historyUrl: 'https://test.local',
      getToken: async () => 'tok',
      fetchImpl,
    }),
    calls,
  };
}

const json = (v: unknown) =>
  new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });

const URL_OF = 'https://test.local/api/mls/groups/kg-1/revoked-leaves';

describe('fetchRevokedLeaves - the GET', () => {
  it('sends NO tree: one GET, intersected with the leaves it was asked about, user half without case', async () => {
    const { api: a, calls } = api(() =>
      json({
        revoked: [
          { userId: 'bob', deviceId: 'phone-1' },
          { userId: 'mallory', deviceId: 'x' },
          { userId: 7, deviceId: 'y' },
        ],
      })
    );

    await expect(
      a.fetchRevokedLeaves('kg-1', ['BOB:phone-1', 'bob:web-2', 'alice:phone-1'])
    ).resolves.toEqual(['BOB:phone-1']);
    expect(calls).toEqual([{ method: 'GET', url: URL_OF, body: null }]);
  });

  it('answers a tree of any size in ONE request - the cap belongs to the POST body', async () => {
    const ids = Array.from({ length: REVOKED_LEAVES_MAX_IDENTITIES * 3 }, (_, i) => `u:${i}`);
    const { api: a, calls } = api(() => json({ revoked: [{ userId: 'u', deviceId: '4' }] }));

    await expect(a.fetchRevokedLeaves('kg-1', ids)).resolves.toEqual(['u:4']);
    expect(calls).toHaveLength(1);
  });

  it('asks nothing of an empty tree', async () => {
    const { api: a, calls } = api(() => json({ revoked: [] }));

    await expect(a.fetchRevokedLeaves('kg-1', [])).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('throws on a refusal and on an answer that is not a list', async () => {
    const refused = api(() => new Response('{"code":"NOT_A_MEMBER"}', { status: 403 }));
    await expect(refused.api.fetchRevokedLeaves('kg-1', ['bob:x'])).rejects.toThrow('403');
    expect(refused.calls).toHaveLength(1);

    const malformed = api(() => json({ revoked: 'everyone' }));
    await expect(malformed.api.fetchRevokedLeaves('kg-1', ['bob:x'])).rejects.toThrow('no list');
  });

  it('a HUNG read ends on the typed read deadline - it runs inside a lane that must terminate', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl: MlsDeliveryFetch = (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted')));
        });
      const a = new MlsDeliveryApi({
        historyUrl: 'https://test.local',
        getToken: async () => 'tok',
        fetchImpl,
      });
      const asked = a.fetchRevokedLeaves('kg-1', ['bob:x']);
      const settled = asked.catch((e: unknown) => e);

      await vi.advanceTimersByTimeAsync(DEADLINE_MS.read - 1);
      let done = false;
      void settled.then(() => (done = true));
      await Promise.resolve();
      expect(done).toBe(false);

      await vi.advanceTimersByTimeAsync(1_000);
      const error = await settled;
      expect(error).toBeInstanceOf(RequestDeadlineError);
      expect((error as RequestDeadlineError).requestClass).toBe('read');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('fetchRevokedLeaves - a server with no GET (legacy shim)', () => {
  const oldServer = (call: Call) =>
    call.method === 'GET'
      ? new Response('', { status: 404 })
      : json({ revoked: ['bob:phone-1', 'mallory:x', 7] });

  it('falls back to the POST, keeps only identities it sent, and does not ask the GET again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { api: a, calls } = api(oldServer);

      await expect(a.fetchRevokedLeaves('kg-1', ['bob:phone-1', 'bob:web-2'])).resolves.toEqual([
        'bob:phone-1',
      ]);
      await a.fetchRevokedLeaves('kg-2', ['bob:phone-1']);

      expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'POST']);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('[LEGACY]');
    } finally {
      warn.mockRestore();
    }
  });

  it('chunks the POST at the server cap rather than learning it by being refused', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const ids = Array.from({ length: REVOKED_LEAVES_MAX_IDENTITIES + 1 }, (_, i) => `u:${i}`);
      const { api: a, calls } = api((c) =>
        c.method === 'GET' ? new Response('', { status: 404 }) : json({ revoked: [] })
      );

      await a.fetchRevokedLeaves('kg-1', ids);

      expect(
        calls.filter((c) => c.method === 'POST').map((c) => c.body?.identities.length)
      ).toEqual([REVOKED_LEAVES_MAX_IDENTITIES, 1]);
    } finally {
      warn.mockRestore();
    }
  });

  it('a 403 (the guard: NOT_A_MEMBER) throws, sends no POST and leaves the GET in use', async () => {
    const { api: a, calls } = api(() => new Response('{"code":"NOT_A_MEMBER"}', { status: 403 }));

    await expect(a.fetchRevokedLeaves('kg-1', ['bob:x'])).rejects.toThrow('403');
    await expect(a.fetchRevokedLeaves('kg-2', ['bob:x'])).rejects.toThrow('403');

    // Never a POST, and the flag stays unset: the second group asked the GET again.
    expect(calls.map((c) => c.method)).toEqual(['GET', 'GET']);
  });
});
