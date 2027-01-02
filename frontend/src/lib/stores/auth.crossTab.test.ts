import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Two tabs, one refresh cookie: their refreshes are serialized across realms by a Web Lock.
 *
 * The server answers the PREVIOUS refresh token only until the current one is proven received - the
 * first use of the access token minted beside it (docs/wiki/sessions.md). Two tabs that refreshed side
 * by side presented the same cookie; if the winner had already used its answer, the loser was read as
 * a second holder and the session revoked. Under the lock the second tab's request leaves only after
 * the first one's `Set-Cookie` reached the shared jar, so it presents the CURRENT token.
 *
 * Each tab is its own module instance of the auth store (`vi.resetModules`), sharing what a browser
 * profile shares: one cookie jar, one lock manager.
 */

vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'user-1',
  getSavedUserId: () => 'user-1',
  saveUserLocally: vi.fn(),
  clearUserLocally: vi.fn(),
}));

// The cookie transport: the jar, not the store, carries the credential.
vi.mock('$lib/stores/nativeRefreshToken', () => ({
  REFRESH_HEADER: 'X-Canari-Refresh',
  usesBodyRefreshTransport: () => false,
  onlyCarriedCredentialCanExist: () => false,
  readNativeRefreshToken: async () => null,
  writeNativeRefreshToken: vi.fn(async () => {}),
  parkNativeRefreshTokenForRevocation: vi.fn(async () => null),
}));

/**
 * A FIFO lock manager with the shapes `withRefreshLock` uses: plain, `ifAvailable`, and `signal` -
 * an aborted waiter leaves the queue and rejects, as the platform's does.
 */
class FakeLockManager {
  held = false;
  private queue: Array<() => void> = [];
  async request<T>(
    _name: string,
    optionsOrCb:
      | { ifAvailable?: boolean; signal?: AbortSignal }
      | ((lock: unknown) => Promise<T> | T),
    maybeCb?: (lock: unknown) => Promise<T> | T
  ): Promise<T> {
    const cb = (typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb)!;
    const options = typeof optionsOrCb === 'object' ? optionsOrCb : {};
    if (this.held) {
      if (options.ifAvailable) return cb(null);
      await new Promise<void>((resolve, reject) => {
        const turn = (): void => resolve();
        this.queue.push(turn);
        options.signal?.addEventListener('abort', () => {
          this.queue = this.queue.filter((t) => t !== turn);
          reject(new DOMException('The request was aborted.', 'AbortError'));
        });
      });
    }
    this.held = true;
    try {
      return await cb({ name: _name });
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.held = false;
    }
  }
}

function liveToken(n: number): string {
  return (
    'h.' +
    btoa(JSON.stringify({ sub: 'user-1', n, exp: Math.floor(Date.now() / 1000) + 3600 })) +
    '.s'
  );
}

/**
 * The server and the jar. A request presents the jar's cookie AT SEND TIME, and the answer sets the
 * next one when it arrives - which is exactly where two unlocked tabs diverge.
 */
let jar = 'gen-0';
const presented: string[] = [];
let generation = 0;
let release: Array<() => void> = [];

function server(): Promise<Response> {
  const sent = jar;
  presented.push(sent);
  return new Promise((resolve) => {
    release.push(() => {
      generation += 1;
      jar = `gen-${generation}`;
      resolve(
        new Response(JSON.stringify({ access_token: liveToken(generation) }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });
  });
}

async function openTab(): Promise<typeof import('$lib/stores/auth')> {
  vi.resetModules();
  return import('$lib/stores/auth');
}

/** Lets every pending microtask and lock hand-off run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

const ORIGINAL_LOCKS = Object.getOwnPropertyDescriptor(navigator, 'locks');

beforeEach(() => {
  jar = 'gen-0';
  generation = 0;
  presented.length = 0;
  release = [];
  vi.stubGlobal('fetch', vi.fn(server));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  // Put back what the runtime had (own property or the prototype's getter), never a stand-in.
  if (ORIGINAL_LOCKS) Object.defineProperty(navigator, 'locks', ORIGINAL_LOCKS);
  else delete (navigator as unknown as Record<string, unknown>).locks;
});

describe('two tabs refreshing at once', () => {
  it('serializes them: the second presents the cookie the first one left, never the previous one', async () => {
    Object.defineProperty(navigator, 'locks', { value: new FakeLockManager(), configurable: true });
    const tabA = await openTab();
    const tabB = await openTab();

    const a = tabA.refresh();
    const b = tabB.refresh();
    await settle();
    // Only tab A's request has left; tab B waits on the lock.
    expect(presented).toEqual(['gen-0']);

    release.shift()!();
    await a;
    await vi.waitFor(() => expect(presented).toHaveLength(2));
    release.shift()!();
    await b;

    expect(presented).toEqual(['gen-0', 'gen-1']);
  });

  // The control: without the lock both requests leave with one cookie - the race the lock removes.
  it('without navigator.locks each realm refreshes on its own, and both present the same cookie', async () => {
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    const tabA = await openTab();
    const tabB = await openTab();

    const a = tabA.refresh();
    const b = tabB.refresh();
    await settle();
    expect(presented).toEqual(['gen-0', 'gen-0']);
    release.shift()!();
    release.shift()!();
    await Promise.all([a, b]);
  });
});

describe('the lock is bounded on both sides', () => {
  // THE HOLD: the head deadline stops at the head, so a body that never finishes used to hold the
  // lock - and every other tab - for ever. It is a deadline now, a transport failure.
  it('a body that never arrives fails the holder with a deadline, and the waiting tab then refreshes', async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, 'locks', { value: new FakeLockManager(), configurable: true });
    const tabA = await openTab();
    const tabB = await openTab();
    const fetchMock = vi.fn(async () => {
      presented.push(jar);
      if (presented.length === 1) {
        // A head, then a body that never comes.
        return new Response(new ReadableStream({ start() {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ access_token: liveToken(1) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const a = tabA.refresh();
    const aFailed = a.catch((e: unknown) => e);
    const b = tabB.refresh();
    await vi.advanceTimersByTimeAsync(tabA.REFRESH_BODY_DEADLINE_MS + 1);

    // Each tab is its own module graph, so the class is matched by its name.
    expect(((await aFailed) as Error).name).toBe('RequestDeadlineError');
    await expect(b).resolves.toContain('.');
    expect(presented).toHaveLength(2);
  });

  // THE WAIT: a holder stuck past every bound a refresh has (a frozen tab) leaves the waiter with a
  // typed deadline - a transport failure, never a sign-out - and its next caller asks again.
  it('a waiter gives up with a deadline when the holder outlives every bound of a refresh', async () => {
    vi.useFakeTimers();
    const manager = new FakeLockManager();
    manager.held = true; // another realm holds it and never lets go
    Object.defineProperty(navigator, 'locks', { value: manager, configurable: true });
    const tab = await openTab();

    const waited = tab.refresh().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(tab.REFRESH_LOCK_WAIT_MS + 1);

    const failure = await waited;
    expect((failure as Error).name).toBe('RequestDeadlineError');
    expect(presented).toEqual([]);
    expect(tab.isRefreshCredentialProvenDead()).toBe(false);
  });
});
