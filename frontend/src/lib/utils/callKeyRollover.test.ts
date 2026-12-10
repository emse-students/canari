import { describe, expect, it } from 'vitest';
import { watchCallKeyEpoch } from './callKeyRollover';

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
    whenFrameApplied: (signal) =>
      new Promise<void>((resolve, reject) => {
        wake = resolve;
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    roll: async () => {
      rolls++;
      held = epoch;
    },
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
      whenFrameApplied: (signal) =>
        new Promise<void>((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        ),
      roll: async () => {
        held = epoch;
        abort.abort();
      },
      signal: abort.signal,
    });
    await loop;
    expect(held).toBe(9);
  });

  it('ends quietly on abort and surfaces a failed rollover', async () => {
    const h = harness(1);
    h.abort.abort();
    await expect(h.loop).resolves.toBeUndefined();
    const abort = new AbortController();
    await expect(
      watchCallKeyEpoch({
        epochNow: () => 2,
        heldEpoch: () => 1,
        whenFrameApplied: () => new Promise<void>(() => undefined),
        roll: async () => {
          throw new Error('export failed');
        },
        signal: abort.signal,
      })
    ).rejects.toThrow('export failed');
  });
});
