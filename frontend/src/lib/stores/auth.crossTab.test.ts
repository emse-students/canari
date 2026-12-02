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
  saveUserLocally: vi.fn(),
  clearUserLocally: vi.fn(),
}));

// The cookie transport: the jar, not the store, carries the credential.
vi.mock('$lib/stores/nativeRefreshToken', () => ({
  REFRESH_HEADER: 'X-Canari-Refresh',
  usesBodyRefreshTransport: () => false,
  readNativeRefreshToken: async () => null,
  writeNativeRefreshToken: vi.fn(async () => {}),
  clearNativeRefreshToken: vi.fn(async () => {}),
}));

/** A FIFO lock manager with the two shapes `withRefreshLock` uses: plain, and `ifAvailable`. */
class FakeLockManager {
  private held = false;
  private queue: Array<() => void> = [];
  async request<T>(
    _name: string,
    optionsOrCb: { ifAvailable?: boolean } | ((lock: unknown) => Promise<T> | T),
    maybeCb?: (lock: unknown) => Promise<T> | T
  ): Promise<T> {
    const cb = (typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb)!;
    const ifAvailable = typeof optionsOrCb === 'object' && optionsOrCb.ifAvailable;
    if (this.held) {
      if (ifAvailable) return cb(null);
      await new Promise<void>((resolve) => this.queue.push(resolve));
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

beforeEach(() => {
  jar = 'gen-0';
  generation = 0;
  presented.length = 0;
  release = [];
  vi.stubGlobal('fetch', vi.fn(server));
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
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
