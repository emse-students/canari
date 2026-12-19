import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compiledIn } from '../../../scripts/check-transcription-chunks.mjs';
import { loadVoiceTranscript } from './voiceTranscriptLoader';

describe('the lazy transcript block follows the switch in features.ts', () => {
  it('is null exactly when VOICE_TRANSCRIPTION_COMPILED is false (the define reads the same file)', () => {
    const compiled = compiledIn(readFileSync(resolve(__dirname, '../features.ts'), 'utf8'));
    expect(loadVoiceTranscript === null).toBe(!compiled);
  });
});
