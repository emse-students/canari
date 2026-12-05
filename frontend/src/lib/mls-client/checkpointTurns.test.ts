import { describe, expect, it, vi } from 'vitest';
import { CheckpointTurns } from './checkpointTurns';

/**
 * The turns that keep a checkpoint holding the OLD device key from landing after a re-seal (review of
 * #4375). Checkpoints overlap one another; a re-seal overlaps nothing.
 */

/** Lets every queued microtask and the promise chains they start run. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('CheckpointTurns', () => {
  it('checkpoints overlap one another', async () => {
    const turns = new CheckpointTurns();
    const a = await turns.shared();
    const b = await turns.shared();
    a();
    b();
  });

  it('a re-seal waits for the checkpoints in flight, and a checkpoint asked meanwhile waits for it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const turns = new CheckpointTurns();
    const order: string[] = [];
    const first = await turns.shared();
    const reseal = turns.exclusiveTurn().then((end) => {
      order.push('reseal');
      return end;
    });
    const late = turns.shared().then((end) => {
      order.push('late checkpoint');
      return end;
    });
    await settle();
    expect(order).toEqual([]);
    first();
    const endReseal = await reseal;
    await settle();
    expect(order).toEqual(['reseal']);
    endReseal();
    (await late)();
    expect(order).toEqual(['reseal', 'late checkpoint']);
  });

  it('two queued re-seals run one after the other, never together', async () => {
    const turns = new CheckpointTurns();
    const order: string[] = [];
    const one = turns.exclusiveTurn().then((end) => {
      order.push('one');
      return end;
    });
    const two = turns.exclusiveTurn().then((end) => {
      order.push('two');
      return end;
    });
    const endOne = await one;
    await settle();
    expect(order).toEqual(['one']);
    endOne();
    (await two)();
    expect(order).toEqual(['one', 'two']);
  });

  // ONE RELEASE WAKES BOTH A CHECKPOINT AND A SECOND RE-SEAL: whichever runs first, they never overlap,
  // and the checkpoint never runs while the second re-seal holds its turn.
  it('a checkpoint and a re-seal woken by the same release never overlap', async () => {
    const turns = new CheckpointTurns();
    let resealsRunning = 0;
    let checkpointsRunning = 0;
    const overlaps: string[] = [];
    const endFirst = await turns.exclusiveTurn();
    const second = turns.exclusiveTurn().then(async (end) => {
      resealsRunning += 1;
      if (checkpointsRunning > 0) overlaps.push('reseal over checkpoint');
      await settle();
      resealsRunning -= 1;
      end();
    });
    const checkpoint = turns.shared().then(async (end) => {
      checkpointsRunning += 1;
      if (resealsRunning > 0) overlaps.push('checkpoint over reseal');
      await settle();
      checkpointsRunning -= 1;
      end();
    });
    await settle();
    endFirst();
    await Promise.all([second, checkpoint]);
    expect(overlaps).toEqual([]);
  });
});
