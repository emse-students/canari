import { describe, expect, it } from 'vitest';
import { CHUNK_MAX_SECONDS, planChunks, WHISPER_SAMPLE_RATE } from './chunking';

const RATE = WHISPER_SAMPLE_RATE;

/** `seconds` of a constant tone, with `quietAt` (second) given a 0.3 s silence. */
function tone(seconds: number, quietAt: number[] = []): Float32Array {
  const out = new Float32Array(Math.floor(seconds * RATE)).fill(0.5);
  for (const at of quietAt) out.fill(0, Math.floor(at * RATE), Math.floor((at + 0.3) * RATE));
  return out;
}

describe('planChunks', () => {
  it('returns nothing for an empty recording and one chunk for a short one', () => {
    expect(planChunks(new Float32Array(0))).toEqual([]);
    expect(planChunks(tone(5))).toEqual([{ start: 0, end: 5 * RATE }]);
    expect(planChunks(tone(CHUNK_MAX_SECONDS))).toHaveLength(1);
  });

  it('cuts a long recording in the quiet stretch near the end of each window', () => {
    // A silence at 24.0 s: inside the search stretch of the first window (22 s to 28 s).
    const chunks = planChunks(tone(50, [24]));
    expect(chunks).toHaveLength(2);
    expect(chunks[0].start).toBe(0);
    expect(chunks[0].end / RATE).toBeGreaterThan(24);
    expect(chunks[0].end / RATE).toBeLessThan(24.4);
    expect(chunks[1].start).toBe(chunks[0].end);
    expect(chunks[1].end).toBe(50 * RATE);
  });

  it('never leaves a gap or an overlap and never exceeds the window', () => {
    const samples = tone(200);
    const chunks = planChunks(samples);
    expect(chunks[0].start).toBe(0);
    expect(chunks[chunks.length - 1].end).toBe(samples.length);
    for (let i = 0; i < chunks.length; i++) {
      expect(chunks[i].end - chunks[i].start).toBeLessThanOrEqual(CHUNK_MAX_SECONDS * RATE);
      if (i > 0) expect(chunks[i].start).toBe(chunks[i - 1].end);
    }
  });

  it('plans the same cuts for the same samples', () => {
    const samples = tone(90, [25, 52]);
    expect(planChunks(samples)).toEqual(planChunks(samples));
  });
});
