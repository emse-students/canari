import { describe, expect, it } from 'vitest';
import {
  AUTO_VIDEO_BYTES,
  mediaLoadHint,
  shouldAutoLoadMedia,
  verticalDistance,
} from './mediaLoadPolicy';
import { LARGE_BODY_BYTES } from './requestGate';

describe('shouldAutoLoadMedia', () => {
  it('does not fetch a big video before it is played', () => {
    expect(shouldAutoLoadMedia({ type: 'video', size: AUTO_VIDEO_BYTES + 1 }, false)).toBe(false);
  });

  it('loads a small video, and every picture, audio or file, by itself', () => {
    expect(shouldAutoLoadMedia({ type: 'video', size: AUTO_VIDEO_BYTES }, false)).toBe(true);
    expect(shouldAutoLoadMedia({ type: 'image', size: 80 * 1024 * 1024 }, false)).toBe(true);
    expect(shouldAutoLoadMedia({ type: 'audio', size: 9 * 1024 * 1024 }, false)).toBe(true);
    expect(shouldAutoLoadMedia({ type: 'file', size: 50 * 1024 * 1024 }, false)).toBe(true);
  });

  it('loads a big video the device already holds, which costs no transfer', () => {
    expect(shouldAutoLoadMedia({ type: 'video', size: 90 * 1024 * 1024 }, true)).toBe(true);
  });
});

describe('mediaLoadHint', () => {
  it('reads a video, or anything past the large size, as a large body', () => {
    expect(mediaLoadHint({ type: 'video', size: 10 }).large).toBe(true);
    expect(mediaLoadHint({ type: 'file', size: LARGE_BODY_BYTES }).large).toBe(true);
    expect(mediaLoadHint({ type: 'image', size: LARGE_BODY_BYTES - 1 }).large).toBe(false);
  });

  it('carries the size and the distance reader', () => {
    const distance = () => 7;
    const hint = mediaLoadHint({ type: 'image', size: 42 }, distance);
    expect(hint.bytes).toBe(42);
    expect(hint.distance?.()).toBe(7);
  });
});

describe('verticalDistance', () => {
  const root = { top: 100, bottom: 700 };
  it('is 0 when any part of the row is visible', () => {
    expect(verticalDistance({ top: 650, bottom: 900 }, root)).toBe(0);
    expect(verticalDistance({ top: 0, bottom: 150 }, root)).toBe(0);
    expect(verticalDistance({ top: 0, bottom: 900 }, root)).toBe(0);
  });
  it('is the gap above or below the visible area', () => {
    expect(verticalDistance({ top: 0, bottom: 60 }, root)).toBe(40);
    expect(verticalDistance({ top: 1000, bottom: 1100 }, root)).toBe(300);
  });
});
