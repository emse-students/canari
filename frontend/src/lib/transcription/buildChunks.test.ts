import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compiledIn, problemsOf } from '../../../scripts/check-transcription-chunks.mjs';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function build(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'chunks-'));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

describe('the build says what the transcription switch says', () => {
  it('reads the switch from features.ts, and refuses a switch it cannot read', () => {
    expect(compiledIn('export const VOICE_TRANSCRIPTION_COMPILED = false;')).toBe(false);
    expect(compiledIn('export const VOICE_TRANSCRIPTION_COMPILED = true;')).toBe(true);
    expect(() => compiledIn('export const OTHER = true;')).toThrow();
  });

  it('is clean when the switch is off and nothing of the feature is in the build', () => {
    const dir = build({ 'a/app.js': 'console.log("hello")' });
    expect(problemsOf(dir, false)).toEqual([]);
  });

  it('flags a worker chunk, the library and our own code when the switch is off', () => {
    const dir = build({
      'workers/voiceTranscribe.worker-x.js': 'x',
      'chunks/lib.js': 'pipeline("automatic-speech-recognition")',
      'chunks/ours.js': 'console.debug("[transcription] kit")',
    });
    expect(problemsOf(dir, false)).toHaveLength(3);
  });

  it('wants the worker chunk when the switch is on', () => {
    expect(problemsOf(build({ 'a.js': 'x' }), true)).toHaveLength(1);
    expect(problemsOf(build({ 'workers/voiceTranscribe.worker-x.js': 'x' }), true)).toEqual([]);
  });

  it('never accepts the ONNX WebAssembly in a bundle, switch on or off', () => {
    const dir = build({
      'workers/voiceTranscribe.worker-x.js': 'x',
      'assets/ort-wasm-simd-threaded.asyncify-abc.wasm': 'w',
    });
    expect(problemsOf(dir, true)).toHaveLength(1);
    expect(problemsOf(dir, false).length).toBeGreaterThan(1);
  });
});
