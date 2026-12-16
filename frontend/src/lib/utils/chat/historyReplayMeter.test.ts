/**
 * The boot history replay took 17-112 s in the owner's web log and the log said only the total. The
 * meter says where it went; its stopwatch is injected so no test reads a wall clock.
 */
import { describe, expect, it } from 'vitest';
import type { VisibleStopwatch } from '$lib/utils/visibleClock';
import { HistoryReplayMeter } from './historyReplayMeter';

/** A stopwatch whose every reading is the next value of `readings`. */
function stopwatches(readings: number[]): () => VisibleStopwatch {
  let i = 0;
  return () => {
    const spent = readings[i++] ?? 0;
    return { visibleMs: () => spent, hiddenMs: () => 0 };
  };
}

describe('HistoryReplayMeter', () => {
  it('names each phase, the walk phases inside the replay, the remainder and the slowest rows', async () => {
    const meter = new HistoryReplayMeter(stopwatches([100, 300, 5000, 40]));
    await meter.time('groups', async () => undefined);
    await meter.time('stored', async () => undefined, 'aaaaaaaa-1');
    await meter.time('replay', async () => undefined, 'bbbbbbbb-2');
    await meter.time('replay', async () => undefined, 'cccccccc-3');
    meter.addWalkPhase('queue', 1000);
    meter.addWalkPhase('session', 2000);
    meter.addWalkPhase('fetch', 1500);
    meter.noteWalked(true);
    meter.noteWalked(false);
    meter.noteFailed();
    meter.noteKind('bbbbbbbb-2', 'direct');
    meter.noteKind('aaaaaaaa-1', 'group');

    const line = meter.summary();

    expect(line).toContain('groups 100');
    expect(line).toContain('stored 300');
    expect(line).toContain(
      'replay 5040 (queue 1000, session 2000, fetch 1500, decrypt and writes 540)'
    );
    expect(line).toContain('2 walked, 1 with something new, 1 with nothing, 1 failed');
    expect(line).not.toMatch(/[0-9a-f]{8}-/);
    expect(line).toContain('slowest: #1 direct 5000 ms, #2 group 300 ms, #3 unknown 40 ms');
  });

  it('counts a phase that throws, and rethrows', async () => {
    const meter = new HistoryReplayMeter(stopwatches([70]));

    await expect(
      meter.time('batch', async () => {
        throw new Error('no answer');
      })
    ).rejects.toThrow('no answer');

    expect(meter.summary()).toContain('batch 70');
  });

  it('says nothing about the slowest when no conversation was timed', () => {
    expect(new HistoryReplayMeter().summary()).not.toContain('slowest');
  });
});
