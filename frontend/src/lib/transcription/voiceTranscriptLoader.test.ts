import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compiledIn } from '../../../scripts/check-transcription-chunks.mjs';
import { loadTranscriptErasure, loadVoiceTranscript } from './voiceTranscriptLoader';

describe('the lazy transcription parts follow the switch in features.ts', () => {
  const compiled = compiledIn(readFileSync(resolve(__dirname, '../features.ts'), 'utf8'));

  it('loads the transcript block exactly when VOICE_TRANSCRIPTION_COMPILED is true (the define reads the same file)', () => {
    expect(loadVoiceTranscript === null).toBe(!compiled);
  });

  it('loads the erasure at the app start exactly when the feature is compiled in', () => {
    expect(loadTranscriptErasure === null).toBe(!compiled);
  });
});
