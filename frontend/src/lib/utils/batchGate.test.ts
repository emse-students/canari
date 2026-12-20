/**
 * Owner web log 1.12.0 (one cold load): `users/batch` x13 and `avatar-presence` x9 in 15 s, because a
 * boot asks for ids in many turns of the event loop and a one-turn window opened a request per turn.
 * Pinned here: the gate itself, then each consumer counted over a simulated boot.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetchMock = vi.fn<(url: string, init?: { signal?: AbortSignal }) => Promise<Response>>();
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: (url: string, init?: { signal?: AbortSignal }) => apiFetchMock(url, init),
}));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));

const { createBatchGate } = await import('./batchGate');
const { avatarPhotoPresence, forgetAvatarPresence, knownAvatarPresence } =
  await import('./avatarPresence');
const { fetchUserProfile } = await import('$lib/stores/user');
const { forgetReaderCaches } = await import('./sharedCache');

/** A request the test answers by hand, so "while a round is out" is a state, not a timing. */
function deferred() {
  let resolve!: (r: Response) => void;
  const promise = new Promise<Response>((r) => (resolve = r));
  return { promise, resolve };
}

const turn = () => new Promise<void>((r) => setTimeout(r, 0));

beforeEach(() => {
  apiFetchMock.mockReset();
  forgetReaderCaches();
});

describe('createBatchGate', () => {
  it('sends ids of one turn together, then everything queued meanwhile in ONE next round', async () => {
    const rounds: string[][] = [];
    let release!: () => void;
    const gate = createBatchGate<() => void>({
      name: 'test',
      flush: async (batch) => {
        rounds.push([...batch.keys()]);
        if (rounds.length === 1) await new Promise<void>((r) => (release = r));
        for (const ws of batch.values()) for (const w of ws) w();
      },
      onFlushFailure: () => {},
    });
    gate.enqueue('a', () => {});
    gate.enqueue('b', () => {});
    await turn();
    expect(rounds).toEqual([['a', 'b']]);
    // Three more turns while round 1 is out: no request of their own.
    gate.enqueue('c', () => {});
    await turn();
    gate.enqueue('d', () => {});
    await turn();
    gate.enqueue('c', () => {});
    expect(rounds).toHaveLength(1);
    release();
    await turn();
    expect(rounds).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('a round that throws settles its waiters as failed and frees the gate', async () => {
    const failed: unknown[] = [];
    const rounds: string[][] = [];
    const gate = createBatchGate<number>({
      name: 'test',
      flush: async (batch) => {
        rounds.push([...batch.keys()]);
        if (rounds.length === 1) throw new Error('boom');
      },
      onFlushFailure: (w, e) => failed.push([w, String(e)]),
    });
    gate.enqueue('a', 1);
    await turn();
    gate.enqueue('b', 2);
    await turn();
    expect(failed).toEqual([[1, 'Error: boom']]);
    expect(rounds).toEqual([['a'], ['b']]);
  });
});

describe('a simulated boot: many consumers, many turns', () => {
  it('avatar-presence: 9 turns of tiles send 2 requests, not 9, and every face is answered', async () => {
    const first = deferred();
    apiFetchMock.mockReturnValueOnce(first.promise);
    apiFetchMock.mockImplementation(async () => new Response(JSON.stringify({ withPhoto: [] })));
    const answers: Promise<boolean | null>[] = [];
    for (let t = 0; t < 9; t++) {
      answers.push(avatarPhotoPresence(`p${String(t)}a`), avatarPhotoPresence(`p${String(t)}b`));
      await turn();
    }
    first.resolve(new Response(JSON.stringify({ withPhoto: [] })));
    const settled = await Promise.all(answers);
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    expect(apiFetchMock.mock.calls[0][0]).toContain('ids=p0a,p0b');
    expect(apiFetchMock.mock.calls[1][0]).toContain('p8b');
    expect(settled.every((a) => a === false)).toBe(true);
  });

  it('users/batch: 13 turns of profile asks send 2 requests, and each caller gets ITS profile', async () => {
    const first = deferred();
    const body = (url: string) => {
      const ids = new URL(url).searchParams.get('ids')!.split(',');
      return new Response(JSON.stringify({ users: ids.map((id) => ({ id })), deleted: [] }));
    };
    apiFetchMock.mockReturnValueOnce(first.promise);
    apiFetchMock.mockImplementation(async (url) => body(url));
    const asks: Promise<{ id: string }>[] = [];
    for (let t = 0; t < 13; t++) {
      asks.push(fetchUserProfile(`boot-${String(t)}`) as Promise<{ id: string }>);
      await turn();
    }
    first.resolve(body(apiFetchMock.mock.calls[0][0]));
    const profiles = await Promise.all(asks);
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    expect(profiles.map((p) => p.id)).toEqual(
      Array.from({ length: 13 }, (_, t) => `boot-${String(t)}`)
    );
  });
});

/** A response whose head is in but whose body never ends, until the request's signal aborts. */
function stalledBody(signal?: AbortSignal): Response {
  const res = new Response('{}');
  res.json = () =>
    new Promise((_, reject) =>
      signal?.addEventListener('abort', () => reject(new Error('aborted')))
    );
  return res;
}

describe('a body that stalls never blocks a later round', () => {
  it('the gate frees at the head: the next round leaves while the first body is still unread', async () => {
    const rounds: string[][] = [];
    const gate = createBatchGate<number>({
      name: 'test',
      flush: async (batch, round) => {
        rounds.push([...batch.keys()]);
        round.release();
        if (rounds.length === 1) await new Promise(() => {}); // the body never ends
      },
      onFlushFailure: () => {},
    });
    gate.enqueue('a', 1);
    await turn();
    gate.enqueue('b', 2);
    await turn();
    expect(rounds).toEqual([['a'], ['b']]);
  });

  it('reset aborts the stalled body, so only its own waiters fail', async () => {
    let signal!: AbortSignal;
    const failed: string[] = [];
    const gate = createBatchGate<string>({
      name: 'test',
      flush: async (batch, round) => {
        signal = round.signal;
        round.release();
        await new Promise<void>((_, reject) =>
          round.signal.addEventListener('abort', () => reject(new Error('aborted')))
        );
        void batch;
      },
      onFlushFailure: (w) => failed.push(w),
    });
    gate.enqueue('a', 'wa');
    await turn();
    gate.reset();
    await turn();
    expect(signal.aborted).toBe(true);
    expect(failed).toEqual(['wa']);
  });

  it('avatar-presence: a stalled body does not hold the next ask, and a reader change settles it', async () => {
    apiFetchMock.mockImplementationOnce(async (_u, init) => stalledBody(init?.signal));
    apiFetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ withPhoto: ['n1'] }))
    );
    const stuck = avatarPhotoPresence('s1');
    await turn();
    expect(await avatarPhotoPresence('n1')).toBe(true);
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    forgetReaderCaches();
    expect(await stuck).toBeNull();
  });

  it('users/batch: a stalled body does not hold the next ask, and a reader change rejects it', async () => {
    apiFetchMock.mockImplementationOnce(async (_u, init) => stalledBody(init?.signal));
    apiFetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ users: [{ id: 'ok1' }], deleted: [] }))
    );
    const stuck = fetchUserProfile('stuck1');
    const stuckSettled = stuck.then(
      () => 'resolved',
      () => 'rejected'
    );
    await turn();
    expect(((await fetchUserProfile('ok1')) as { id: string }).id).toBe('ok1');
    forgetReaderCaches();
    expect(await stuckSettled).toBe('rejected');
  });
});

describe('merged batches and changes made while a round is out', () => {
  it('ids that queued behind a round are chunked at 100 like any batch', async () => {
    const first = deferred();
    apiFetchMock.mockReturnValueOnce(first.promise);
    apiFetchMock.mockImplementation(async () => new Response(JSON.stringify({ withPhoto: [] })));
    const answers = [avatarPhotoPresence('x0')];
    await turn();
    for (let i = 1; i <= 150; i++) answers.push(avatarPhotoPresence(`x${String(i)}`));
    first.resolve(new Response(JSON.stringify({ withPhoto: [] })));
    await Promise.all(answers);
    // 1 for the first round, 2 chunks (100 + 50) for the merged one.
    expect(apiFetchMock).toHaveBeenCalledTimes(3);
  });

  it('a reader change while a presence round is out does not write its answer for the next reader', async () => {
    const first = deferred();
    apiFetchMock.mockReturnValueOnce(first.promise);
    const answer = avatarPhotoPresence('r1');
    await turn();
    forgetReaderCaches();
    first.resolve(new Response(JSON.stringify({ withPhoto: ['r1'] })));
    expect(await answer).toBe(true);
    expect(knownAvatarPresence('r1')).toBeUndefined();
  });

  it('forgetting a face while its round is out keeps the old answer from overwriting the change', async () => {
    const first = deferred();
    apiFetchMock.mockReturnValueOnce(first.promise);
    const answer = avatarPhotoPresence('me1');
    await turn();
    forgetAvatarPresence('me1');
    first.resolve(new Response(JSON.stringify({ withPhoto: [] })));
    expect(await answer).toBe(false);
    expect(knownAvatarPresence('me1')).toBeUndefined();
  });
});
