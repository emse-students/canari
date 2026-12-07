/**
 * The spans the asker was not entitled to leave the state key on both sides, so a withheld message
 * no longer makes the keys differ on every connection (the entitlement floor).
 */
import type { StoredMessage } from '$lib/db';
import {
  cachedHistoryStateKey,
  encodeUnentitledWindows,
  historyStateKey,
  invalidateAllHistoryStateKeys,
  parseUnentitledWindows,
  UNENTITLED_WINDOWS_MAX,
} from './historyStateKey';

const T = 1_700_000_000_000;
const msg = (id: string, serverTimestamp: number): StoredMessage =>
  ({
    id,
    conversationId: 'g',
    senderId: 'u',
    content: 'x',
    timestamp: serverTimestamp,
    serverTimestamp,
  }) as StoredMessage;

const window = [{ from: T + 100, until: T + 200 }];

beforeEach(() => {
  invalidateAllHistoryStateKeys();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('historyStateKey with unentitled windows', () => {
  it('a peer holding the withheld message agrees with an asker that does not, once the window is stated', async () => {
    const asker = [msg('a', T + 10), msg('c', T + 300)];
    const peer = [msg('a', T + 10), msg('w', T + 150), msg('c', T + 300)];

    expect(await historyStateKey(asker, 0)).not.toBe(await historyStateKey(peer, 0));
    expect(await historyStateKey(asker, 0, window)).toBe(await historyStateKey(peer, 0, window));
  });

  it('still differs when a message OUTSIDE the window is missing', async () => {
    const asker = [msg('a', T + 10)];
    const peer = [msg('a', T + 10), msg('c', T + 300)];
    expect(await historyStateKey(asker, 0, window)).not.toBe(
      await historyStateKey(peer, 0, window)
    );
  });

  it('keys the cache on the windows: a key over other windows is not reused', async () => {
    const rows = [msg('a', T + 10), msg('w', T + 150)];
    const load = vi.fn().mockResolvedValue(rows);
    const none = await cachedHistoryStateKey('g', 0, load);
    const stated = await cachedHistoryStateKey('g', 0, load, window);
    expect(stated).not.toBe(none);
    expect(load).toHaveBeenCalledTimes(2);
    expect(await cachedHistoryStateKey('g', 0, load, window)).toBe(stated);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('the unentitled wire form', () => {
  it('round-trips', () => {
    const wire = encodeUnentitledWindows([
      { from: 5, until: 9 },
      { from: 20, until: null },
    ]);
    expect(parseUnentitledWindows(wire)).toEqual([
      { from: 5, until: 9 },
      { from: 20, until: null },
    ]);
  });

  it('reads absent as none, and malformed as none (said)', () => {
    expect(parseUnentitledWindows(undefined)).toEqual([]);
    expect(parseUnentitledWindows('x')).toEqual([]);
    expect(
      parseUnentitledWindows([
        [1, 2],
        ['a', 3],
      ])
    ).toEqual([]);
    expect(parseUnentitledWindows([[5, 5]])).toEqual([]);
    expect(console.warn).toHaveBeenCalled();
  });

  it('states none, said, when there are more windows than the cap', () => {
    const many = Array.from({ length: UNENTITLED_WINDOWS_MAX + 1 }, (_, i) => ({
      from: i * 10,
      until: i * 10 + 5,
    }));
    expect(encodeUnentitledWindows(many)).toBeNull();
    expect(console.warn).toHaveBeenCalled();
  });
});
