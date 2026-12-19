/**
 * Owner web log 1.12.0 (one cold load): `users/batch` x13 and `avatar-presence` x9 in 15 s, because a
 * boot asks for ids in many turns of the event loop and a one-turn window opened a request per turn.
 * Pinned here: the gate itself, then each consumer counted over a simulated boot.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetchMock = vi.fn<(url: string) => Promise<Response>>();
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (url: string) => apiFetchMock(url) }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));

const { createBatchGate } = await import('./batchGate');
const { avatarPhotoPresence } = await import('./avatarPresence');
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
