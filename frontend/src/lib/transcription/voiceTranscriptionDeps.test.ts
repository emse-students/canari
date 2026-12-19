import { describe, expect, it } from 'vitest';
import { memoryAllows, voiceTranscriptionAvailable } from './voiceTranscriptionDeps';

describe('memoryAllows', () => {
  it('refuses a reported amount under the floor and accepts the floor and above', () => {
    expect(memoryAllows(2)).toBe(false);
    expect(memoryAllows(0.5)).toBe(false);
    expect(memoryAllows(4)).toBe(true);
    expect(memoryAllows(8)).toBe(true);
  });

  it('does not refuse on a browser that reports nothing', () => {
    expect(memoryAllows(null)).toBe(true);
  });
});

describe('voiceTranscriptionAvailable', () => {
  const engine = {
    compiled: true,
    native: false,
    hasWorker: true,
    hasWasm: true,
    hasCacheStorage: true,
  };
  it('needs the switch, the web path and every engine part', () => {
    expect(voiceTranscriptionAvailable(engine)).toBe(true);
    expect(voiceTranscriptionAvailable({ ...engine, compiled: false })).toBe(false);
    expect(voiceTranscriptionAvailable({ ...engine, native: true })).toBe(false);
    expect(voiceTranscriptionAvailable({ ...engine, hasWorker: false })).toBe(false);
    expect(voiceTranscriptionAvailable({ ...engine, hasWasm: false })).toBe(false);
    expect(voiceTranscriptionAvailable({ ...engine, hasCacheStorage: false })).toBe(false);
  });
});
