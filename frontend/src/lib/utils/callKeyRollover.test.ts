import { describe, expect, it } from 'vitest';
import { watchCallKeyEpoch, whenGroupMayHaveMoved } from './callKeyRollover';

/**
 * A group whose frame wakes a test drives by hand. `roll` models CallService.rollGroupKeys: it
 * decides from the EXPORT's epoch (`native`), never from the epoch cache (`cache`), which a test
 * can leave lagging behind it.
 */
function harness(startEpoch: number) {
  let native = startEpoch;
  let cache = startEpoch;
  let held = startEpoch;
  let wake: (() => void) | null = null;
  const abort = new AbortController();
  let rolls = 0;
  let probes = 0;
  const cacheAtRoll: number[] = [];
  const loop = watchCallKeyEpoch({
    whenFrameApplied: (signal) =>
      new Promise<void>((resolve, reject) => {
        wake = resolve;
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    roll: async () => {
      probes++;
      if (native === held) return;
      rolls++;
      cacheAtRoll.push(cache);
      held = native;
    },
    onRollFailed: () => undefined,
    signal: abort.signal,
  });
  const frame = async (opts: { native?: number; cache?: number } = {}) => {
    if (opts.native !== undefined) native = opts.native;
    if (opts.cache !== undefined) cache = opts.cache;
    wake!();
    await new Promise((r) => setTimeout(r, 0));
  };
  return {
    loop,
    abort,
    frame,
    rolls: () => rolls,
    probes: () => probes,
    held: () => held,
    cache: () => cache,
    cacheAtRoll: () => cacheAtRoll,
  };
}

describe('watchCallKeyEpoch', () => {
  it('rolls once when the epoch moves, and not for frames that leave it alone', async () => {
    const h = harness(5);
    await h.frame();
    await h.frame();
    expect(h.rolls()).toBe(0);
    await h.frame({ native: 6 });
    expect(h.rolls()).toBe(1);
    await h.frame();
    await h.frame();
    expect(h.rolls()).toBe(1);
    h.abort.abort();
    await h.loop;
  });

  it('rolls once per epoch moved: two commits, two rollovers', async () => {
    const h = harness(5);
    await h.frame({ native: 6 });
    await h.frame({ native: 7 });
    expect(h.rolls()).toBe(2);
    h.abort.abort();
    await h.loop;
  });

  it('probes on EVERY wake: the roll decides from the export, so a lagging epoch cache cannot hide a removal', async () => {
    // Native state is at E+1 after a removal commit while the JS cache still reads E at the wake.
    // The loop used to gate the roll on the cache, so nothing rolled and the member kept sealing
    // under the key the removed member holds.
    const h = harness(5);
    const before = h.probes();
    await h.frame({ native: 6, cache: 5 });
    expect(h.probes()).toBe(before + 1);
    expect(h.rolls()).toBe(1);
    // The roll RAN while the cache still read the old epoch: nothing gated it on the cache.
    expect(h.cacheAtRoll()).toEqual([5]);
    expect(h.held()).toBe(6);
    expect(h.cache()).toBe(5);
    h.abort.abort();
    await h.loop;
  });

  it('rolls at once when the epoch already moved before the loop armed', async () => {
    let native = 9;
    let held = 8;
    const abort = new AbortController();
    const loop = watchCallKeyEpoch({
      whenFrameApplied: (signal) =>
        new Promise<void>((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        ),
      roll: async () => {
        if (native !== held) held = native;
        abort.abort();
      },
      onRollFailed: () => undefined,
      signal: abort.signal,
    });
    await loop;
    expect(held).toBe(9);
  });

  it('ends quietly on abort', async () => {
    const h = harness(1);
    h.abort.abort();
    await expect(h.loop).resolves.toBeUndefined();
  });

  it('a failed roll is reported, never ends the loop, and the next wake retries', async () => {
    let native = 5;
    let held = 5;
    let wake: (() => void) | null = null;
    const abort = new AbortController();
    const failures: unknown[] = [];
    let attempts = 0;
    const loop = watchCallKeyEpoch({
      whenFrameApplied: (signal) =>
        new Promise<void>((resolve, reject) => {
          wake = resolve;
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
      roll: async () => {
        if (native === held) return;
        attempts++;
        if (attempts === 1) throw new Error('export failed');
        held = native;
      },
      onRollFailed: (e) => failures.push(e),
      signal: abort.signal,
    });
    const settle = () => new Promise((r) => setTimeout(r, 0));
    native = 6;
    wake!();
    await settle();
    expect(failures).toHaveLength(1);
    expect(held).toBe(5);
    // Another wake - a frame that leaves the epoch alone - retries, because 6 is still not held.
    wake!();
    await settle();
    expect(attempts).toBe(2);
    expect(held).toBe(6);
    expect(failures).toHaveLength(1);
    abort.abort();
    await loop;
  });

  it('attempts a repeating refusal once per wake, never spinning', async () => {
    let wake: (() => void) | null = null;
    const abort = new AbortController();
    let rolls = 0;
    const loop = watchCallKeyEpoch({
      whenFrameApplied: (signal) =>
        new Promise<void>((resolve, reject) => {
          wake = resolve;
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
      roll: async () => {
        rolls++;
        throw new Error('refused again');
      },
      onRollFailed: () => undefined,
      signal: abort.signal,
    });
    await new Promise((r) => setTimeout(r, 0));
    // Armed on entry: the first round already tried once, and a repeating refusal does not spin.
    expect(rolls).toBe(1);
    // A spinning loop would roll again within these microtask turns, with no clock involved.
    for (let i = 0; i < 50; i++) await Promise.resolve();
    expect(rolls).toBe(1);
    wake!();
    await new Promise((r) => setTimeout(r, 0));
    expect(rolls).toBe(2);
    abort.abort();
    await loop;
  });

  it('rejects when the wake source itself fails: no later roll can come', async () => {
    const abort = new AbortController();
    await expect(
      watchCallKeyEpoch({
        whenFrameApplied: () => Promise.reject(new Error('session ended')),
        roll: async () => undefined,
        onRollFailed: () => undefined,
        signal: abort.signal,
      })
    ).rejects.toThrow('session ended');
  });
});

describe('whenGroupMayHaveMoved', () => {
  const never = () => new Promise<void>(() => undefined);
  const base = {
    frameApplied: never,
    drainedNow: () => false,
    whenDrained: never,
    catchUp: never,
    sessionEnded: () => false,
  };

  it.each(['frameApplied', 'whenDrained', 'catchUp'] as const)('wakes on %s', async (source) => {
    const ac = new AbortController();
    const wake = whenGroupMayHaveMoved({ ...base, [source]: () => Promise.resolve() }, ac.signal);
    await expect(wake).resolves.toBeUndefined();
  });

  it('arms no pull waiter for a drained group (it would resolve at once, for ever)', async () => {
    let armed = false;
    const ac = new AbortController();
    const wake = whenGroupMayHaveMoved(
      {
        ...base,
        drainedNow: () => true,
        whenDrained: () => {
          armed = true;
          return Promise.resolve();
        },
        catchUp: () => Promise.resolve(),
      },
      ac.signal
    );
    await wake;
    expect(armed).toBe(false);
  });

  it('removes every waiter of the round once one fired', async () => {
    const aborted: string[] = [];
    const track = (name: string) => (signal: AbortSignal) =>
      new Promise<void>((_, reject) =>
        signal.addEventListener('abort', () => {
          aborted.push(name);
          reject(new Error('moved on'));
        })
      );
    const ac = new AbortController();
    await whenGroupMayHaveMoved(
      {
        ...base,
        frameApplied: () => Promise.resolve(),
        whenDrained: track('drained'),
        catchUp: track('catchUp'),
      },
      ac.signal
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(aborted.sort()).toEqual(['catchUp', 'drained']);
  });

  it('a pull ending incomplete is a wake; the session ending rejects', async () => {
    const ac = new AbortController();
    await expect(
      whenGroupMayHaveMoved(
        { ...base, whenDrained: () => Promise.reject(new Error('incomplete')) },
        ac.signal
      )
    ).resolves.toBeUndefined();
    await expect(
      whenGroupMayHaveMoved(
        { ...base, whenDrained: () => Promise.reject(new Error('gone')), sessionEnded: () => true },
        ac.signal
      )
    ).rejects.toThrow('gone');
  });

  it('rejects on abort, so the watch can end', async () => {
    const ac = new AbortController();
    // Real sources reject when their signal aborts (`whenGroupFrameApplied`'s contract).
    const abortable = (signal: AbortSignal) =>
      new Promise<void>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      );
    const wake = whenGroupMayHaveMoved({ ...base, frameApplied: abortable }, ac.signal);
    ac.abort(new Error('call ended'));
    await expect(wake).rejects.toThrow('call ended');
  });
});
