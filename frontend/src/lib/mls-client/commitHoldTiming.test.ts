import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  describeCommitHold,
  markCommitGranted,
  startCommitHoldTiming,
  timeCommitStep,
  timeSharedCommitStep,
} from './commitHoldTiming';

describe('commitHoldTiming', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Drives the module's clock by hand: each read returns the next value. */
  function clock(...reads: number[]) {
    const spy = vi.spyOn(performance, 'now');
    for (const r of reads) spy.mockReturnValueOnce(r);
  }

  it('splits the wait for the mutex from the hold, and names the checkpoint and the request', async () => {
    clock(100, 900, 910, 1000, 1000, 1300);
    const t = startCommitHoldTiming(); // asked 100
    markCommitGranted(t); // granted 900
    t.attempts += 1;
    await timeCommitStep(t, 'checkpointMs', async () => 'ok'); // 910 -> 1000
    await timeCommitStep(t, 'requestMs', async () => 'ok'); // 1000 -> 1300
    expect(describeCommitHold(t, 1331)).toBe(
      'waited 800 ms for the MLS mutex, held 431 ms (checkpoint 90 ms, request 300 ms, 1 attempt)'
    );
  });

  it('a second grant mark keeps the first, and a throwing step is still timed', async () => {
    clock(0, 10, 20, 70);
    const t = startCommitHoldTiming();
    markCommitGranted(t);
    markCommitGranted(t);
    await expect(
      timeCommitStep(t, 'requestMs', async () => {
        throw new Error('no answer');
      })
    ).rejects.toThrow('no answer');
    t.attempts = 2;
    expect(describeCommitHold(t, 110)).toBe(
      'waited 10 ms for the MLS mutex, held 100 ms (checkpoint 0 ms, request 50 ms, 2 attempts)'
    );
  });

  it('a step SHARED by a batch is run once and counted whole on every member, and the line says so', async () => {
    clock(0, 0, 0, 0, 0, 40);
    const a = startCommitHoldTiming();
    const b = startCommitHoldTiming();
    markCommitGranted(a);
    markCommitGranted(b);
    const work = vi.fn(async () => 'ok');
    await timeSharedCommitStep([a, b], 'checkpointMs', work); // 0 -> 40
    expect(work).toHaveBeenCalledTimes(1);
    a.attempts = 1;
    a.batch = 2;
    expect(b.checkpointMs).toBe(40);
    expect(describeCommitHold(a, 100)).toBe(
      'waited 0 ms for the MLS mutex, held 100 ms (checkpoint 40 ms, request 0 ms, 1 attempt, shared by a batch of 2 commits)'
    );
  });
});
