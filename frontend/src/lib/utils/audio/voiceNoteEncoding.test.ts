import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VOICE_NOTE_AUDIO_BPS, voiceNoteRecorderOptions } from './voiceNoteEncoding';

describe('voiceNoteRecorderOptions', () => {
  it('asks 48 kb/s, a speech rate and not the engine default of 128 kb/s', () => {
    expect(VOICE_NOTE_AUDIO_BPS).toBe(48_000);
  });

  it('carries the picked container and the speech bitrate', () => {
    expect(voiceNoteRecorderOptions('audio/mp4')).toEqual({
      mimeType: 'audio/mp4',
      audioBitsPerSecond: 48_000,
    });
  });

  it('leaves the container to the engine when the page found no candidate, still asking the rate', () => {
    expect(voiceNoteRecorderOptions(undefined)).toEqual({ audioBitsPerSecond: 48_000 });
  });
});

describe('the recorder', () => {
  it('builds its MediaRecorder from the speech options, never from the bare engine default', () => {
    const source = readFileSync('src/lib/components/chat/VoiceRecorder.svelte', 'utf8');
    expect(source).toContain(
      'new MediaRecorder(toRecord.stream, voiceNoteRecorderOptions(mimeType))'
    );
    expect(source).not.toMatch(/new MediaRecorder\(toRecord\.stream\)/);
  });
});
