import { describe, expect, it } from 'vitest';
import { watchCallKeyEpoch, whenGroupMayHaveMoved } from './callKeyRollover';

/** A group whose epoch and frame wakes a test drives by hand. */
function harness(startEpoch: number) {
  let epoch = startEpoch;
  let held = startEpoch;
  let wake: (() => void) | null = null;
  const abort = new AbortController();
  let rolls = 0;
  const loop = watchCallKeyEpoch({
    epochNow: () => epoch,
    heldEpoch: () => held,
    sendHeld: () => false,
    whenFrameApplied: (signal) =>
      new Promise<void>((resolve, reject) => {
        wake = resolve;
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    roll: async () => {
      rolls++;
      held = epoch;
    },
    onRollFailed: () => undefined,
    signal: abort.signal,
  });
  const frame = async (newEpoch?: number) => {
    if (newEpoch !== undefined) epoch = newEpoch;
    wake!();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { loop, abort, frame, rolls: () => rolls };
}

describe('watchCallKeyEpoch', () => {
  it('rolls once when the epoch moves, and not for frames that leave it alone', async () => {
    const h = harness(5);
    await h.frame();
    await h.frame();
    expect(h.rolls()).toBe(0);
    await h.frame(6);
    expect(h.rolls()).toBe(1);
    await h.frame();
    await h.frame();
    expect(h.rolls()).toBe(1);
    h.abort.abort();
    await h.loop;
  });

  it('rolls once per epoch moved: two commits, two rollovers', async () => {
    const h = harness(5);
    await h.frame(6);
    await h.frame(7);
    expect(h.rolls()).toBe(2);
    h.abort.abort();
    await h.loop;
  });

  it('rolls at once when the epoch already moved before the loop armed', async () => {
    let epoch = 9;
    let held = 8;
    const abort = new AbortController();
    const loop = watchCallKeyEpoch({
      epochNow: () => epoch,
      heldEpoch: () => held,
      sendHeld: () => false,
      whenFrameApplied: (signal) =>
        new Promise<void>((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        ),
      roll: async () => {
        held = epoch;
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
    let epoch = 5;
    let held = 5;
    let wake: (() => void) | null = null;
    const abort = new AbortController();
    const failures: unknown[] = [];
    let attempts = 0;
    const loop = watchCallKeyEpoch({
      epochNow: () => epoch,
      heldEpoch: () => held,
      sendHeld: () => false,
      whenFrameApplied: (signal) =>
        new Promise<void>((resolve, reject) => {
          wake = resolve;
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
      roll: async () => {
        attempts++;
        if (attempts === 1) throw new Error('export failed');
        held = epoch;
      },
      onRollFailed: (e) => failures.push(e),
      signal: abort.signal,
    });
    const settle = () => new Promise((r) => setTimeout(r, 0));
    epoch = 6;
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

  it('retries a withdrawn send on the next wake even when the epoch reads equal, once per wake', async () => {
    let wake: (() => void) | null = null;
    const abort = new AbortController();
    let rolls = 0;
    let held = true;
    const loop = watchCallKeyEpoch({
      epochNow: () => 5,
      heldEpoch: () => 5,
      sendHeld: () => held,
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
    await new Promise((r) => setTimeout(r, 5));
    expect(rolls).toBe(1);
    wake!();
    await new Promise((r) => setTimeout(r, 0));
    expect(rolls).toBe(2);
    held = false;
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
        epochNow: () => 1,
        heldEpoch: () => 1,
        sendHeld: () => false,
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
