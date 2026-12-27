// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Log } from '$lib/utils/Log';

import {
  getPreferredSkinTone,
  getRecentEmojis,
  persistPreferredSkinTone,
  persistRecentEmoji,
} from './emojiPickerShared';

describe('the skin tone, shared between the reaction picker and the composer', () => {
  beforeEach(() => localStorage.clear());

  it('is the default (no tone) with nothing persisted', () => {
    expect(getPreferredSkinTone()).toBe(0);
  });

  it('reads back the tone it just persisted', () => {
    persistPreferredSkinTone(4);
    expect(getPreferredSkinTone()).toBe(4);
  });

  it('answers the default rather than a tone that does not exist', () => {
    localStorage.setItem('canari_emoji_skin_tone', '9');
    expect(getPreferredSkinTone()).toBe(0);
    localStorage.setItem('canari_emoji_skin_tone', 'garbage');
    expect(getPreferredSkinTone()).toBe(0);
  });
});

describe('recent emoji, shared between the reaction picker and the composer', () => {
  beforeEach(() => localStorage.clear());

  it('starts empty with nothing persisted', () => {
    expect(getRecentEmojis()).toEqual([]);
  });

  it('reads back what it just persisted, newest first', () => {
    persistRecentEmoji('😀');
    persistRecentEmoji('🎉');
    expect(getRecentEmojis()).toEqual(['🎉', '😀']);
  });

  it('deduplicates: re-picking an emoji moves it to the front instead of repeating it', () => {
    persistRecentEmoji('😀');
    persistRecentEmoji('🎉');
    persistRecentEmoji('😀');
    expect(getRecentEmojis()).toEqual(['😀', '🎉']);
  });

  it('caps at 12, dropping the oldest', () => {
    const emojis = ['😀', '😁', '😂', '🤣', '😃', '😄', '😅', '😆', '😉', '😊', '😋', '😎', '😍'];
    for (const e of emojis) persistRecentEmoji(e);
    const recent = getRecentEmojis();
    expect(recent).toHaveLength(12);
    expect(recent[0]).toBe('😍');
    expect(recent).not.toContain('😀'); // the 13th pick, and first, pushed out
  });

  it('answers empty rather than throwing when storage holds garbage', () => {
    localStorage.setItem('canari_recent_emojis', 'not json');
    expect(getRecentEmojis()).toEqual([]);
    localStorage.setItem('canari_recent_emojis', JSON.stringify({ not: 'an array' }));
    expect(getRecentEmojis()).toEqual([]);
  });
});

describe('a storage fault is never silent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('warns on every read and write the browser refuses, and still answers', () => {
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    });
    expect(getRecentEmojis()).toEqual([]);
    expect(getPreferredSkinTone()).toBe(0);
    expect(persistRecentEmoji('x')).toEqual(['x']);
    persistPreferredSkinTone(2);
    // two reads, plus the read inside persistRecentEmoji, plus two writes
    expect(warn).toHaveBeenCalledTimes(5);
    expect(warn.mock.calls.every(([tag]) => tag === 'EMOJI')).toBe(true);
  });
});
