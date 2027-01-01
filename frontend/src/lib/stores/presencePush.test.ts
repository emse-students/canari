// @vitest-environment happy-dom
import { get } from 'svelte/store';
import {
  PUSH_RESYNC_TICKS,
  detachPresencePush,
  presenceMap,
  presencePushProven,
  resetPresenceForTests,
  unwatchUsers,
  watchUsers,
  whenOwnDeviceComesOnline,
} from './presenceStore';
import { handlePresencePushFrame, isPresencePushFrame } from './presencePush';

vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ gatewayUrl: () => 'https://gw.test' }));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({ serverPresencePost: () => true }));

const { apiFetch } = await import('$lib/utils/apiFetch');
const fetchMock = apiFetch as unknown as ReturnType<typeof vi.fn>;

const HELLO = { type: 'gateway.hello', capabilities: ['presence-push-1'] };

/** A socket stub: records the frames the store sends. */
function socket(accept = true) {
  const sent: Record<string, unknown>[] = [];
  const send = (frame: string) => {
    if (!accept) return false;
    sent.push(JSON.parse(frame));
    return true;
  };
  return { sent, send };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.useRealTimers();
  resetPresenceForTests();
  fetchMock.mockReset();
  fetchMock.mockImplementation(() =>
    Promise.resolve(
      new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    )
  );
});

describe('presence push frames', () => {
  it('names the five frames and nothing else', () => {
    for (const t of [
      'gateway.hello',
      'presence.snapshot',
      'presence.edge',
      'presence.own.snapshot',
      'presence.own.edge',
    ]) {
      expect(isPresencePushFrame(t)).toBe(true);
    }
    expect(isPresencePushFrame('typing')).toBe(false);
    expect(isPresencePushFrame('')).toBe(false);
  });

  it('a hello naming the capability sends the watch, and the first ok snapshot proves push', async () => {
    watchUsers(['bob']);
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    await flush();
    expect(s.sent[0]).toEqual({ type: 'presence.watch', users: ['bob'] });
    expect(presencePushProven()).toBe(false);
    handlePresencePushFrame(
      { type: 'presence.snapshot', ok: true, asked: ['bob'], users: { bob: true } },
      s.send
    );
    expect(presencePushProven()).toBe(true);
    expect(get(presenceMap)).toEqual({ bob: true });
  });

  it('an edge flips a watched user and is ignored for one nobody watches', async () => {
    watchUsers(['bob']);
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    handlePresencePushFrame(
      { type: 'presence.snapshot', ok: true, asked: ['bob'], users: { bob: true } },
      s.send
    );
    handlePresencePushFrame({ type: 'presence.edge', userId: 'bob', online: false }, s.send);
    expect(get(presenceMap).bob).toBe(false);
    handlePresencePushFrame({ type: 'presence.edge', userId: 'zed', online: true }, s.send);
    expect(get(presenceMap).zed).toBeUndefined();
  });

  it('an edge before push is PROVEN is ignored: the poll is the truth until a snapshot answers', async () => {
    watchUsers(['bob']);
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    handlePresencePushFrame({ type: 'presence.edge', userId: 'bob', online: true, at: 1 }, s.send);
    expect(get(presenceMap).bob).toBeUndefined();
  });

  it('an offline edge older than a newer online one never overwrites it (stamped by the gateway)', () => {
    watchUsers(['bob']);
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    handlePresencePushFrame(
      { type: 'presence.snapshot', ok: true, asked: ['bob'], users: { bob: false } },
      s.send
    );
    handlePresencePushFrame(
      { type: 'presence.edge', userId: 'bob', online: true, at: 200 },
      s.send
    );
    // The offline edge was decided earlier (at 100) and arrived late.
    handlePresencePushFrame(
      { type: 'presence.edge', userId: 'bob', online: false, at: 100 },
      s.send
    );
    expect(get(presenceMap).bob).toBe(true);
    // A genuinely newer offline edge still applies, and an unstamped one applies as it arrives.
    handlePresencePushFrame(
      { type: 'presence.edge', userId: 'bob', online: false, at: 300 },
      s.send
    );
    expect(get(presenceMap).bob).toBe(false);
    handlePresencePushFrame({ type: 'presence.edge', userId: 'bob', online: true }, s.send);
    expect(get(presenceMap).bob).toBe(true);
  });

  it('a snapshot resets the edge ordering: a stamp below the kept one applies after it (clock stepped back)', () => {
    watchUsers(['bob']);
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    const snap = (online: boolean) =>
      handlePresencePushFrame(
        { type: 'presence.snapshot', ok: true, asked: ['bob'], users: { bob: online } },
        s.send
      );
    snap(true);
    handlePresencePushFrame(
      { type: 'presence.edge', userId: 'bob', online: true, at: 900 },
      s.send
    );
    snap(true);
    handlePresencePushFrame(
      { type: 'presence.edge', userId: 'bob', online: false, at: 10 },
      s.send
    );
    expect(get(presenceMap).bob).toBe(false);
  });

  it('a socket that closed detaches push at once: edges are ignored and the poll answers again', async () => {
    watchUsers(['bob']);
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    handlePresencePushFrame(
      { type: 'presence.snapshot', ok: true, asked: ['bob'], users: { bob: true } },
      s.send
    );
    expect(presencePushProven()).toBe(true);
    detachPresencePush('the gateway socket went');
    expect(presencePushProven()).toBe(false);
    handlePresencePushFrame({ type: 'presence.edge', userId: 'bob', online: false, at: 9 }, s.send);
    expect(get(presenceMap).bob).toBe(true);
  });

  it('a snapshot that hides an asked id drops its dot, never says offline', () => {
    watchUsers(['bob', 'eve']);
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    handlePresencePushFrame(
      {
        type: 'presence.snapshot',
        ok: true,
        asked: ['bob', 'eve'],
        users: { bob: true, eve: true },
      },
      s.send
    );
    handlePresencePushFrame(
      { type: 'presence.snapshot', ok: true, asked: ['bob', 'eve'], users: { bob: true } },
      s.send
    );
    expect('eve' in get(presenceMap)).toBe(false);
  });

  it('an ok:false snapshot asks over HTTP and proves nothing', async () => {
    watchUsers(['bob']);
    await flush();
    fetchMock.mockClear();
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    handlePresencePushFrame({ type: 'presence.snapshot', ok: false, asked: [], users: {} }, s.send);
    await flush();
    expect(presencePushProven()).toBe(false);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('a hello WITHOUT the capability leaves the poll alone', async () => {
    watchUsers(['bob']);
    const s = socket();
    handlePresencePushFrame({ type: 'gateway.hello', capabilities: [] }, s.send);
    await flush();
    expect(s.sent).toHaveLength(0);
    expect(presencePushProven()).toBe(false);
  });

  it('a socket that refuses the watch detaches push', async () => {
    watchUsers(['bob']);
    let open = true;
    const send = (): boolean => open;
    handlePresencePushFrame(HELLO, send);
    await flush();
    handlePresencePushFrame(
      { type: 'presence.snapshot', ok: true, asked: ['bob'], users: { bob: true } },
      send
    );
    expect(presencePushProven()).toBe(true);
    // The socket closes; the next watch (a new id) is refused: back to polling.
    open = false;
    watchUsers(['carol']);
    await flush();
    expect(presencePushProven()).toBe(false);
  });

  it('a long watchlist is cut under the gateway frame limit: first replaces, the rest add', async () => {
    const ids = Array.from({ length: 170 }, (_, i) => `user-${i}`);
    watchUsers(ids);
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    await flush();
    expect(s.sent.map((f) => (f.users as string[]).length)).toEqual([80, 80, 10]);
    expect(s.sent[0].add).toBeUndefined();
    expect(s.sent[1].add).toBe(true);
    expect(s.sent[2].add).toBe(true);
    for (const f of s.sent) expect(JSON.stringify(f).length).toBeLessThan(4096);
  });

  it('a watchlist past the gateway cap is never pushed', async () => {
    watchUsers(Array.from({ length: 1000 }, (_, i) => `user-${i}`));
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    await flush();
    expect(s.sent).toHaveLength(0);
  });

  it('a proven socket skips the HTTP poll and re-sends the watch every few ticks', async () => {
    vi.useFakeTimers();
    watchUsers(['bob']);
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    handlePresencePushFrame(
      { type: 'presence.snapshot', ok: true, asked: ['bob'], users: { bob: true } },
      s.send
    );
    await vi.advanceTimersByTimeAsync(0);
    fetchMock.mockClear();
    s.sent.length = 0;
    await vi.advanceTimersByTimeAsync(10_000 * (PUSH_RESYNC_TICKS - 1));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(s.sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.sent).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
    unwatchUsers(['bob']);
  });
});

describe('a server-supplied id is data, never a property write', () => {
  it('keeps a "__proto__" id out of the prototype and an unknown frame type log-safe', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    handlePresencePushFrame({ type: 'weird\nforged line' }, () => true);
    expect(warn.mock.calls[0]?.[0]).not.toMatch(/\n/);
    warn.mockRestore();
    handlePresencePushFrame(
      { type: 'presence.edge', userId: '__proto__', online: true },
      () => true
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('a wait for our own other device (push, never a poll)', () => {
  it('sends the own watch on attach and wakes on an UP edge of ANOTHER device, once', async () => {
    const woke = vi.fn();
    whenOwnDeviceComesOnline('phone', woke);
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    await flush();
    expect(s.sent).toContainEqual({ type: 'presence.own.watch' });

    // Our own device's edge, and an offline edge, wake nobody.
    handlePresencePushFrame({ type: 'presence.own.edge', deviceId: 'phone', online: true }, s.send);
    handlePresencePushFrame(
      { type: 'presence.own.edge', deviceId: 'tablet', online: false },
      s.send
    );
    expect(woke).not.toHaveBeenCalled();

    handlePresencePushFrame(
      { type: 'presence.own.edge', deviceId: 'tablet', online: true },
      s.send
    );
    handlePresencePushFrame(
      { type: 'presence.own.edge', deviceId: 'tablet', online: true },
      s.send
    );
    expect(woke).toHaveBeenCalledTimes(1);
  });

  it('wakes at once when the snapshot says another device is already online', async () => {
    const woke = vi.fn();
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    whenOwnDeviceComesOnline('phone', woke);
    await flush();
    expect(s.sent).toContainEqual({ type: 'presence.own.watch' });
    handlePresencePushFrame({ type: 'presence.own.snapshot', ok: false, devices: [] }, s.send);
    handlePresencePushFrame({ type: 'presence.own.snapshot', ok: true, devices: [] }, s.send);
    expect(woke).not.toHaveBeenCalled();
    handlePresencePushFrame(
      { type: 'presence.own.snapshot', ok: true, devices: ['tablet'] },
      s.send
    );
    expect(woke).toHaveBeenCalledTimes(1);
  });

  it('an edge-only wait ignores every snapshot and wakes on a NEW up edge, once', async () => {
    const woke = vi.fn();
    const s = socket();
    handlePresencePushFrame(HELLO, s.send);
    whenOwnDeviceComesOnline('phone', woke, { edgeOnly: true });
    await flush();
    // A resync snapshot that still shows the device up is the loop this prevents.
    for (let i = 0; i < 3; i++) {
      handlePresencePushFrame(
        { type: 'presence.own.snapshot', ok: true, devices: ['tablet'] },
        s.send
      );
    }
    expect(woke).not.toHaveBeenCalled();
    handlePresencePushFrame(
      { type: 'presence.own.edge', deviceId: 'tablet', online: true },
      s.send
    );
    expect(woke).toHaveBeenCalledTimes(1);
  });

  it('sends nothing without a push socket, keeps the wait, and sends the watch when one attaches', async () => {
    const woke = vi.fn();
    const cancel = whenOwnDeviceComesOnline('phone', woke);
    const s = socket();
    expect(s.sent).toEqual([]);
    handlePresencePushFrame(HELLO, s.send);
    await flush();
    expect(s.sent).toContainEqual({ type: 'presence.own.watch' });
    cancel();
    handlePresencePushFrame(
      { type: 'presence.own.edge', deviceId: 'tablet', online: true },
      s.send
    );
    expect(woke).not.toHaveBeenCalled();
  });

  it('ignores a malformed own-device frame', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    handlePresencePushFrame(HELLO, socket().send);
    handlePresencePushFrame(
      { type: 'presence.own.edge', deviceId: 3, online: true },
      socket().send
    );
    handlePresencePushFrame({ type: 'presence.own.snapshot', ok: 'yes' }, socket().send);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
