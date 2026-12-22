// @vitest-environment happy-dom
/**
 * A QUOTED PHOTO IS DRAWN SMALL AND DIMMED, NOT NAMED (owner, 2026-11-27). The thumbnail comes only
 * from what this device already holds - a decrypted blob in memory, else the sender's embedded
 * ThumbHash - and an original not held keeps today's text label without a warning.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const warm = vi.fn<(ref: unknown) => string | null>();
const release = vi.fn();
let arrival: (() => void) | null = null;
const cancelArrival = vi.fn();
vi.mock('$lib/utils/mediaBlobCache', () => ({
  onDecryptedMediaHeld: (_ref: unknown, cb: () => void) => {
    arrival = cb;
    return cancelArrival;
  },
  retainWarmDecryptedMediaBlobUrl: (ref: unknown) => warm(ref),
  releaseDecryptedMediaBlobUrl: (ref: unknown) => release(ref),
}));
vi.mock('$lib/utils/mediaPlaceholder', () => ({
  placeholderDataUrl: (p?: string) => (p ? 'data:image/png;base64,HASH' : null),
}));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: () => 'Leon',
  resolveUserDisplayName: () => Promise.resolve('Leon'),
}));

vi.mock('$lib/utils/previewTicket.svelte', () => ({
  ensurePreviewTicket: () => Promise.resolve(),
}));
vi.mock('$lib/utils/gifMediaProxy', () => ({ proxiedGifUrl: (u: string) => u }));

import MessageReplyQuote from './MessageReplyQuote.svelte';
import type { MediaRef } from '$lib/media';
import { m } from '$lib/paraglide/messages';
import { readFileSync } from 'node:fs';
import { MEDIA_CORNER_CLASS, isPictureQuote } from '$lib/utils/chat/messageDisplay';

const mounted: (() => void)[] = [];
beforeEach(() => {
  warm.mockReset();
  release.mockReset();
  cancelArrival.mockReset();
  arrival = null;
});
afterEach(() => {
  while (mounted.length) mounted.pop()?.();
  document.body.innerHTML = '';
});

const photo: MediaRef = {
  type: 'image',
  mediaId: 'media-1234567890',
  key: 'k',
  iv: 'i',
  mimeType: 'image/jpeg',
  size: 10,
};

function render(quotedMedia: { ref: MediaRef; caption: string } | null) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MessageReplyQuote, {
    target,
    props: {
      content: m.chat_preview_photo(),
      isOwn: true,
      replierDisplayName: 'Jeanne',
      quotedMedia,
    },
  });
  flushSync();
  mounted.push(() => unmount(app, { outro: false }));
  return target;
}

describe('MessageReplyQuote - the quoted photo', () => {
  it('draws the decrypted photo held in memory, dimmed, with the kind as its accessible name', () => {
    warm.mockReturnValue('blob:held');
    const t = render({ ref: photo, caption: '' });
    const img = t.querySelector('img[data-testid="reply-media-thumb"]')!;
    expect(img.getAttribute('src')).toBe('blob:held');
    expect(img.getAttribute('alt')).toBe(m.chat_preview_photo());
    expect(img.className).toContain('opacity-60');
    expect(t.querySelector('button')!.textContent).not.toContain(m.chat_preview_photo());
  });

  it('draws a video from its placeholder and never holds its blob', () => {
    warm.mockReturnValue('blob:vid');
    const t = render({
      ref: { ...photo, type: 'video', mimeType: 'video/mp4', placeholder: 'abc' },
      caption: '',
    });
    expect(t.querySelector('img[data-testid="reply-media-thumb"]')!.getAttribute('src')).toBe(
      'data:image/png;base64,HASH'
    );
    expect(warm).not.toHaveBeenCalled();
    expect(arrival).toBeNull();
  });

  it('falls back to the embedded placeholder when nothing is held', () => {
    warm.mockReturnValue(null);
    const t = render({ ref: { ...photo, placeholder: 'abc' }, caption: '' });
    expect(t.querySelector('img[data-testid="reply-media-thumb"]')!.getAttribute('src')).toBe(
      'data:image/png;base64,HASH'
    );
  });

  it('keeps the text label when the original is not held at all', () => {
    warm.mockReturnValue(null);
    const t = render({ ref: photo, caption: '' });
    expect(t.querySelector('[data-testid="reply-media-thumb"]')).toBeNull();
    expect(t.querySelector('button')!.textContent).toContain(m.chat_preview_photo());
  });

  it('keeps the caption next to the thumbnail and releases the blob on teardown', () => {
    warm.mockReturnValue('blob:held');
    const t = render({ ref: photo, caption: 'coucou' });
    expect(t.querySelector('button')!.textContent).toContain('coucou');
    while (mounted.length) mounted.pop()?.();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('switches from the placeholder to the photo when the blob lands after mount, no remount', () => {
    warm.mockReturnValue(null);
    const t = render({ ref: { ...photo, placeholder: 'abc' }, caption: '' });
    const before = t.querySelector('img[data-testid="reply-media-thumb"]')!;
    expect(before.getAttribute('src')).toBe('data:image/png;base64,HASH');
    warm.mockReturnValue('blob:late');
    arrival!();
    flushSync();
    const after = t.querySelector('img[data-testid="reply-media-thumb"]')!;
    expect(after.getAttribute('src')).toBe('blob:late');
    while (mounted.length) mounted.pop()?.();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('switches from the text label to the photo when the blob lands after mount', () => {
    warm.mockReturnValue(null);
    const t = render({ ref: photo, caption: '' });
    expect(t.querySelector('[data-testid="reply-media-thumb"]')).toBeNull();
    warm.mockReturnValue('blob:late');
    arrival!();
    flushSync();
    expect(t.querySelector('img[data-testid="reply-media-thumb"]')!.getAttribute('src')).toBe(
      'blob:late'
    );
  });

  it('stops waiting when the quote goes away before the blob lands', () => {
    warm.mockReturnValue(null);
    render({ ref: photo, caption: '' });
    while (mounted.length) mounted.pop()?.();
    expect(cancelArrival).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
  });
});

describe('MessageReplyQuote - no own-colour frame around a quoted picture (owner, 2026-12-22)', () => {
  const FRAME = /bg-bubble-(out|in)|rounded-bubble|px-3|py-2/;

  function renderWith(props: Record<string, unknown>) {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(MessageReplyQuote, {
      target,
      props: {
        content: m.chat_preview_photo(),
        replierDisplayName: 'Jeanne',
        isOwn: false,
        ...props,
      },
    });
    flushSync();
    mounted.push(() => unmount(app, { outro: false }));
    return target.querySelector('[data-testid="reply-quote"]')!;
  }

  it.each([true, false])(
    'draws the photo alone, no bubble fill, media corner (isOwn=%s)',
    (isOwn) => {
      warm.mockReturnValue('blob:held');
      const quote = renderWith({ isOwn, quotedMedia: { ref: photo, caption: '' } });
      expect(quote.getAttribute('data-quote-kind')).toBe('picture');
      expect(quote.className).not.toMatch(FRAME);
      expect(quote.className).toContain('text-text-muted');
      expect(quote.className).toContain('hover:opacity-100');
      const img = quote.querySelector('img[data-testid="reply-media-thumb"]')!;
      expect(img.className).toContain(MEDIA_CORNER_CLASS);
    }
  );

  it('draws a GIF quote as a picture too', () => {
    const quote = renderWith({
      isOwn: true,
      content: 'https://static.klipy.com/ii/abc/def.gif',
    });
    expect(quote.getAttribute('data-quote-kind')).toBe('picture');
    expect(quote.className).not.toMatch(FRAME);
  });

  it('keeps the caption beside an own-side photo, still with no frame', () => {
    warm.mockReturnValue('blob:held');
    const quote = renderWith({ isOwn: true, quotedMedia: { ref: photo, caption: 'coucou' } });
    expect(quote.getAttribute('data-quote-kind')).toBe('picture');
    expect(quote.className).not.toMatch(FRAME);
    expect(quote.textContent).toContain('coucou');
  });

  it('keeps the bubble fill and the dimming hover for a text quote', () => {
    const quote = renderWith({ isOwn: true, content: 'salut' });
    expect(quote.getAttribute('data-quote-kind')).toBe('text');
    expect(quote.className).toContain('bg-bubble-out/65');
    expect(quote.className).toContain('hover:opacity-80');
  });

  it('is one predicate for the quote and the reply bubble', () => {
    expect(isPictureQuote('salut', false)).toBe(false);
    expect(isPictureQuote('salut', true)).toBe(true);
    expect(isPictureQuote('https://static.klipy.com/ii/abc/def.gif', false)).toBe(true);
  });

  it('ties the original media corner to the same constant', () => {
    const src = readFileSync('src/lib/components/messages/MessageMediaRenderer.svelte', 'utf8');
    expect(src).toContain('MEDIA_CORNER_CLASS');
    expect(src).toContain("import { MEDIA_CORNER_CLASS } from '$lib/utils/chat/messageDisplay'");
  });
});
