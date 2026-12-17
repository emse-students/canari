import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { replayDurationMs } from './live-replay-duration';
import { LIVE_REPLAY_SEGMENT_MS } from './live.constants';

describe('the length a replay card shows', () => {
  it('counts the media of a burst start: 35 segments of 2 s, 58.6 s of arrival -> 70 s (was 58.6 s)', () => {
    // The first segments reach the server together after the recorder's start-up: arrival span is
    // short of the media by that burst.
    expect(replayDurationMs(58_600, 35)).toBe(35 * LIVE_REPLAY_SEGMENT_MS);
  });

  it('keeps the arrival span when the broadcaster stalled and caught up (it spans more than its media)', () => {
    expect(replayDurationMs(50_000, 2)).toBe(50_000);
  });

  it('is never negative or NaN-prone on an empty count', () => {
    expect(replayDurationMs(0, 0)).toBe(0);
    expect(replayDurationMs(1_000, -3)).toBe(1_000);
  });
});

describe('the segment length the server counts', () => {
  it("is the client's recorder time slice: one constant per side, tied by reading both", () => {
    const client = readFileSync(
      resolve(process.cwd(), '../../frontend/src/lib/live/constants.ts'),
      'utf8'
    );
    const m = /export const LIVE_SEGMENT_MS = ([\d_]+);/.exec(client);
    expect(m).not.toBeNull();
    expect(Number(m![1].replaceAll('_', ''))).toBe(LIVE_REPLAY_SEGMENT_MS);
  });
});
