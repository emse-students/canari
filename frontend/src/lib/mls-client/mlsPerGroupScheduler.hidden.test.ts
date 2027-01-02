// @vitest-environment happy-dom
import { noteCheckpointPhases } from './checkpointPhases';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MlsPerGroupScheduler } from '$lib/mls-client/mlsPerGroupScheduler';
import type { MlsQueuedMessage } from '$lib/mls-client/mlsPerGroupScheduler';

const STUCK_MS = 60_000;

function msg(groupId: string): MlsQueuedMessage {
  return {
    senderId: 'u1',
    ciphertext: new Uint8Array([1]),
    groupId,
    isWelcome: false,
    isCommit: false,
  };
}

/** Sets `document.visibilityState` and fires the event the page hears. */
function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

/**
 * THE STUCK ALARM COUNTS ON-SCREEN TIME (owner web log `1.8.3`, 2026-11-27 18:02:05): a page hidden
 * from 17:56:18 started a `processMessage` at 18:00:24, ran nothing until it was shown at 18:02:05,
 * and reported `STUCK ... for 101s` the instant it came back - then finished.
 */
describe('a phase that spent its time hidden is not stuck', () => {
  let errors: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    errors = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });
  });

  afterEach(() => {
    setVisibility('visible');
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const stuck = () => errors.filter((e) => e.includes('[QUEUE] STUCK'));

  it('says nothing for the log shape: a phase begun hidden and shown 101 s later', async () => {
    setVisibility('hidden');
    const scheduler = new MlsPerGroupScheduler('web');
    scheduler.enqueue(msg('group-a'));
    let finish = () => {};
    void scheduler.drain(() => new Promise<void>((r) => (finish = r)));
    await vi.advanceTimersByTimeAsync(101_000);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(1_000);
    finish();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(stuck()).toHaveLength(0);
  });

  it('still reports a phase hung on screen, naming the hidden time it does not count', async () => {
    setVisibility('hidden');
    const scheduler = new MlsPerGroupScheduler('web');
    scheduler.enqueue(msg('group-a'));
    void scheduler.drain(() => new Promise<void>(() => {}));
    await vi.advanceTimersByTimeAsync(30_000);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(STUCK_MS - 1_000);
    expect(stuck()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(stuck()).toHaveLength(1);
    expect(stuck()[0]).toContain('60s on screen (+30s hidden)');
  });

  it('books a hidden drain per await, so a log names the one that was slow', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    setVisibility('hidden');
    const scheduler = new MlsPerGroupScheduler('web');
    scheduler.enqueue(msg('group-a'));
    let finish = () => {};
    // A checkpoint before the drain is not the drain's.
    noteCheckpointPhases(1_000, 1_000);
    const drained = scheduler.drain(() => new Promise<void>((r) => (finish = r)), {
      onDrainEnd: async () => noteCheckpointPhases(11, 22),
    });
    await vi.advanceTimersByTimeAsync(40_000);
    finish();
    await vi.advanceTimersByTimeAsync(10_000);
    await drained;
    const line = info.mock.calls.map(String).find((l) => l.includes('Drain complete'));
    expect(line).toMatch(/hidden 40000 ms; .*handling frames 40000 ms/);
    expect(line).toContain('export and seal 11 ms, IndexedDB transaction 22 ms');
  });
});
