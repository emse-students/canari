import {
  MlsDeliveryApi,
  REVOKED_LEAVES_MAX_IDENTITIES,
  type MlsDeliveryFetch,
} from './mlsDeliveryApi';
import { DEADLINE_MS, RequestDeadlineError } from '$lib/utils/requestDeadline';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * `fetchRevokedLeaves` is the one revocation read a KEY group has. It feeds a destructive collector,
 * so it is an ALLOWLIST (only an identity it sent can come back) and it THROWS on anything that is
 * not an answer - an unanswered question must never reach the caller looking like "none revoked".
 *
 * It asks `GET` (the group's device keys and the revoked ones among them, intersected with the tree
 * HERE, so no tree travels) and the `POST` about the leaves outside those keys only; the whole tree
 * goes by `POST` to a server with no `GET` (`404`) or for a group it refuses to list (`413`)
 * (weak-network audit 4.3). The server-side twin of the equivalence is
 * `members.controller.revoked-leaves.spec.ts`.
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
      environment: testServiceEnvironment(),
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
  it('sends NO tree when every leaf has a row: one GET, intersected here, user half ASCII-folded', async () => {
    const { api: a, calls } = api(() =>
      json({
        revoked: [
          { userId: 'bob', deviceId: 'phone-1' },
          { userId: 'mallory', deviceId: 'x' },
        ],
        held: ['bob:phone-1', 'bob:web-2', 'alice:phone-1'],
      })
    );

    await expect(
      a.fetchRevokedLeaves('kg-1', ['BOB:phone-1', 'bob:web-2', 'alice:phone-1'])
    ).resolves.toEqual(['BOB:phone-1']);
    expect(calls).toEqual([{ method: 'GET', url: URL_OF, body: null }]);
  });

  it('the POST goes to another URL than the GET, so it never invalidates the GET cache entry', async () => {
    const { api: a, calls } = api((c) =>
      c.method === 'GET' ? json({ revoked: [], held: ['alice:a-1'] }) : json({ revoked: [] })
    );

    await a.fetchRevokedLeaves('kg-1', ['alice:a-1', 'bob:b-live']);

    const get = calls.find((c) => c.method === 'GET');
    const post = calls.find((c) => c.method === 'POST');
    expect(get?.url).toBe(URL_OF);
    expect(post?.url).toBeDefined();
    // RFC 9111 4.4: an unsafe method invalidates the stored entry of the SAME effective URL.
    expect(post?.url).not.toBe(get?.url);
    expect(new URL(post!.url).pathname).toBe(new URL(URL_OF).pathname);
  });

  it('a malformed `revoked` entry refuses the whole answer - never skipped into "not revoked"', async () => {
    for (const bad of [
      { userId: 7, deviceId: 'y' },
      null,
      { userId: 'bob' },
      { userId: 'a:b', deviceId: 'c' },
    ]) {
      const { api: a, calls } = api(() =>
        json({ revoked: [{ userId: 'bob', deviceId: 'phone-1' }, bad], held: ['bob:phone-1'] })
      );
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        await expect(a.fetchRevokedLeaves('kg-1', ['bob:phone-1'])).rejects.toThrow('malformed');
      } finally {
        error.mockRestore();
      }
      // Nothing more is asked: the pass removes nobody and asks again next time.
      expect(calls).toHaveLength(1);
    }
  });

  it('a malformed `held` entry is skipped and said - its leaf only goes to the POST', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { api: a, calls } = api((c) =>
        c.method === 'GET'
          ? json({ revoked: [], held: ['bob:phone-1', 42, ''] })
          : json({ revoked: [] })
      );

      await expect(a.fetchRevokedLeaves('kg-1', ['bob:phone-1', 'bob:web-2'])).resolves.toEqual([]);

      expect(calls[1]?.body?.identities).toEqual(['bob:web-2']);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('2 malformed held');
    } finally {
      warn.mockRestore();
    }
  });

  it('asks the POST about the leaves the GET does not cover - those only - and merges, in tree order', async () => {
    const { api: a, calls } = api((c) =>
      c.method === 'GET'
        ? json({ revoked: [{ userId: 'bob', deviceId: 'b-1' }], held: ['bob:b-1', 'alice:a-1'] })
        : // The POST binds Bob through b-1's row and names b-old; it may not name what it was not sent.
          json({ revoked: ['bob:b-old', 'alice:a-1'] })
    );

    await expect(
      a.fetchRevokedLeaves('kg-1', ['bob:b-old', 'alice:a-1', 'bob:b-1', 'bob:b-live'])
    ).resolves.toEqual(['bob:b-old', 'bob:b-1']);
    expect(calls.map((c) => [c.method, c.body?.identities ?? null])).toEqual([
      ['GET', null],
      ['POST', ['bob:b-old', 'bob:b-live']],
    ]);
  });

  it('a leaf the GET names revoked is covered even with no row (held when revoked): no POST', async () => {
    const { api: a, calls } = api(() =>
      json({ revoked: [{ userId: 'dave', deviceId: 'd-1' }], held: [] })
    );

    await expect(a.fetchRevokedLeaves('kg-1', ['Dave:d-1'])).resolves.toEqual(['Dave:d-1']);
    expect(calls).toHaveLength(1);
  });

  it('folds only ASCII, like the server and mls-core: a non-ASCII capital is another user', async () => {
    const { api: a, calls } = api((c) =>
      c.method === 'GET' ? json({ revoked: [], held: ['Änne:x-1'] }) : json({ revoked: [] })
    );

    await a.fetchRevokedLeaves('kg-1', ['ÄNNE:x-1', 'änne:x-1']);

    // 'ÄNNE' folds to 'Änne' (held); 'änne' is not it, so only that leaf is asked by POST.
    expect(calls[1]?.body?.identities).toEqual(['änne:x-1']);
  });

  it('answers a tree of any size in ONE request when the rows cover it', async () => {
    const ids = Array.from({ length: REVOKED_LEAVES_MAX_IDENTITIES * 3 }, (_, i) => `u:${i}`);
    const { api: a, calls } = api(() =>
      json({ revoked: [{ userId: 'u', deviceId: '4' }], held: ids })
    );

    await expect(a.fetchRevokedLeaves('kg-1', ids)).resolves.toEqual(['u:4']);
    expect(calls).toHaveLength(1);
  });

  it('asks nothing of an empty tree', async () => {
    const { api: a, calls } = api(() => json({ revoked: [], held: [] }));

    await expect(a.fetchRevokedLeaves('kg-1', [])).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('throws on a refusal and on an answer that is not a list - `held` included', async () => {
    const refused = api(() => new Response('{"code":"NOT_A_MEMBER"}', { status: 403 }));
    await expect(refused.api.fetchRevokedLeaves('kg-1', ['bob:x'])).rejects.toThrow('403');
    expect(refused.calls).toHaveLength(1);

    const malformed = api(() => json({ revoked: 'everyone', held: [] }));
    await expect(malformed.api.fetchRevokedLeaves('kg-1', ['bob:x'])).rejects.toThrow('no list');

    const noHeld = api(() => json({ revoked: [] }));
    await expect(noHeld.api.fetchRevokedLeaves('kg-1', ['bob:x'])).rejects.toThrow('no list');
    expect(noHeld.calls).toHaveLength(1);
  });

  it('a 413 (a group past the list bound) asks the whole tree by chunked POST, says so once, keeps the GET', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const ids = Array.from({ length: REVOKED_LEAVES_MAX_IDENTITIES + 1 }, (_, i) => `u:${i}`);
      const { api: a, calls } = api((c) =>
        c.method === 'GET'
          ? new Response('{"statusCode":413}', { status: 413 })
          : json({ revoked: ['u:7'] })
      );

      await expect(a.fetchRevokedLeaves('kg-1', ids)).resolves.toEqual(['u:7']);
      await a.fetchRevokedLeaves('kg-1', ['u:1']);

      expect(calls.map((c) => [c.method, c.body?.identities.length ?? 0])).toEqual([
        ['GET', 0],
        ['POST', REVOKED_LEAVES_MAX_IDENTITIES],
        ['POST', 1],
        // The GET is asked again: a 413 is this group's size, not a missing route.
        ['GET', 0],
        ['POST', 1],
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('413');
    } finally {
      warn.mockRestore();
    }
  });

  it('a HUNG read ends on the typed read deadline - it runs inside a lane that must terminate', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl: MlsDeliveryFetch = (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted')));
        });
      const a = new MlsDeliveryApi({
        environment: testServiceEnvironment(),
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

/**
 * THE REAL CLIENT AGAINST THE SERVER SPEC'S FIXTURE. A model of the two routes over the same rows as
 * `members.controller.revoked-leaves.spec.ts` (`world()` plus its extras): the GET answers the
 * ACTIVE rows as `held` and the revoked devices among them and the held-when-revoked records; the
 * POST binds a whole user through any device row or seat. The real `fetchRevokedLeaves` (and its
 * `canonicalIdentity`) must answer exactly what the POST of the whole tree answers.
 */
describe('fetchRevokedLeaves - the real client against the server fixture', () => {
  interface DeviceRow {
    userId: string;
    deviceId: string;
    status: 'active' | 'pending';
  }
  const ascii = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const key = (u: string, d: string) => `${ascii(u)}:${d}`;

  const devices: DeviceRow[] = [
    { userId: 'alice', deviceId: 'a-1', status: 'active' },
    { userId: 'bob', deviceId: 'b-1', status: 'active' },
    { userId: 'Bob', deviceId: 'b-9', status: 'active' },
    { userId: 'erin', deviceId: 'e-new', status: 'pending' },
  ];
  const seats = ['sam'];
  const heldWhenRevoked = [{ userId: 'dave', deviceId: 'd-1' }];
  // Stored as the revoke route writes them: under the lowercased caller.
  const revocations = [
    { userId: 'bob', deviceId: 'b-1' },
    { userId: 'bob', deviceId: 'b-old' },
    { userId: 'bob', deviceId: 'b-9' },
    { userId: 'carol', deviceId: 'c-1' },
    { userId: 'dave', deviceId: 'd-1' },
    { userId: 'sam', deviceId: 's-1' },
    { userId: 'erin', deviceId: 'e-new' },
  ];
  const revokedKeys = new Set(revocations.map((r) => key(r.userId, r.deviceId)));

  function serverPost(identities: string[]): string[] {
    const bound = new Set([...devices.map((d) => ascii(d.userId)), ...seats]);
    const held = new Set(heldWhenRevoked.map((h) => key(h.userId, h.deviceId)));
    return identities.filter((id) => {
      const [user, device] = id.split(':');
      const k = key(user, device);
      return (bound.has(ascii(user)) || held.has(k)) && revokedKeys.has(k);
    });
  }

  function serverGet() {
    const active = devices.filter((d) => d.status === 'active');
    const candidates = [...active, ...heldWhenRevoked];
    const revoked = candidates
      .filter((c) => revokedKeys.has(key(c.userId, c.deviceId)))
      .map((c) => ({ userId: ascii(c.userId), deviceId: c.deviceId }));
    return { revoked, held: active.map((d) => key(d.userId, d.deviceId)) };
  }

  it('answers, leaf for leaf, what the POST of the whole tree answers', async () => {
    const tree = [
      'alice:a-1',
      'BOB:b-1',
      'bob:b-old',
      'bob:b-9',
      'dave:d-1',
      'bob:b-live',
      'sam:s-1',
      'erin:e-new',
      'nobody:n-1',
      'carol:c-1',
    ];
    const { api: a, calls } = api((c) =>
      c.method === 'GET' ? json(serverGet()) : json({ revoked: serverPost(c.body!.identities) })
    );

    const got = await a.fetchRevokedLeaves('kg-1', tree);

    expect(got).toEqual(serverPost(tree));
    expect(got).toEqual(['BOB:b-1', 'bob:b-old', 'bob:b-9', 'dave:d-1', 'sam:s-1', 'erin:e-new']);
    // The pending device's id never came down in `held`, and its leaf went to the POST.
    expect(calls[1]?.body?.identities).toEqual([
      'bob:b-old',
      'bob:b-live',
      'sam:s-1',
      'erin:e-new',
      'nobody:n-1',
      'carol:c-1',
    ]);
  });
});

describe('fetchRevokedLeaves - a listing the bulk key-group read already carried', () => {
  it('sends no GET: the carried listing is intersected exactly as the GET answer would be', async () => {
    const { api: a, calls } = api(() => json({ revoked: [], held: [] }));
    const listing = {
      revoked: [{ userId: 'bob', deviceId: 'phone-1' }],
      held: ['bob:phone-1', 'alice:phone-1'],
    };

    await expect(
      a.fetchRevokedLeaves('kg-1', ['BOB:phone-1', 'alice:phone-1'], listing)
    ).resolves.toEqual(['BOB:phone-1']);

    expect(calls).toEqual([]);
  });

  it('still asks the POST about the leaves outside the carried listing, and only them', async () => {
    const { api: a, calls } = api(() => json({ revoked: ['erin:e-new'] }));

    await expect(
      a.fetchRevokedLeaves('kg-1', ['alice:a-1', 'erin:e-new'], {
        revoked: [],
        held: ['alice:a-1'],
      })
    ).resolves.toEqual(['erin:e-new']);

    expect(calls.map((c) => c.method)).toEqual(['POST']);
    expect(calls[0].body).toEqual({ identities: ['erin:e-new'] });
  });

  it('a carried listing that does not parse is said and the GET is asked - never "none revoked"', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { api: a, calls } = api(() =>
      json({ revoked: [{ userId: 'bob', deviceId: 'phone-1' }], held: ['bob:phone-1'] })
    );

    await expect(
      a.fetchRevokedLeaves('kg-1', ['bob:phone-1'], { revoked: 'nope', held: [] })
    ).resolves.toEqual(['bob:phone-1']);

    expect(calls.map((c) => c.method)).toEqual(['GET']);
    expect(warn.mock.calls.join(' ')).toContain('did not parse');
    warn.mockRestore();
  });

  it('a carried listing is used even after the session learnt the server has no GET', async () => {
    const { api: a, calls } = api((c) =>
      c.method === 'GET' ? new Response('', { status: 404 }) : json({ revoked: [] })
    );
    await a.fetchRevokedLeaves('kg-1', ['bob:phone-1']);
    calls.length = 0;

    await a.fetchRevokedLeaves('kg-1', ['bob:phone-1'], { revoked: [], held: ['bob:phone-1'] });

    expect(calls).toEqual([]);
  });
});
