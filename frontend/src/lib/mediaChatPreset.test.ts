import { describe, it, expect } from 'vitest';
import { IMAGE_COMPRESS_PRESETS, chatPhotoPreset } from '$lib/media';

describe('the chat photo presets (owner, 2026-11-29)', () => {
  it('sends at 1600 px / 0.85 by default, matching the post preset', () => {
    expect(chatPhotoPreset(false)).toEqual({ maxWidth: 1600, maxHeight: 1600, quality: 0.85 });
    expect(IMAGE_COMPRESS_PRESETS.chat).toEqual(IMAGE_COMPRESS_PRESETS.post);
  });

  it('keeps the large format, 2560 px / 0.92, when HD is on', () => {
    expect(chatPhotoPreset(true)).toEqual({ maxWidth: 2560, maxHeight: 2560, quality: 0.92 });
  });
});
