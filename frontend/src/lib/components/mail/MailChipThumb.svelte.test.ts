// @vitest-environment happy-dom
/** A composer chip draws a thumbnail only for a small raster picture whose bytes the composer holds. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { CHIP_THUMB_MAX_BYTES, chipThumbEligible } from '$lib/mail/mailFormat';
import MailChipThumb from './MailChipThumb.svelte';

const mounted: (() => void)[] = [];
let created: string[];
let revoked: string[];

beforeEach(() => {
  created = [];
  revoked = [];
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:test/${created.length}`;
    created.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function render(props: { bytes?: Uint8Array; contentType: string; size: number }): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailChipThumb, { target, props });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

describe('chipThumbEligible', () => {
  it('a raster picture within the bound only', () => {
    expect(chipThumbEligible('image/png', 10)).toBe(true);
    expect(chipThumbEligible('image/JPEG; name=a.jpg', 10)).toBe(true);
    expect(chipThumbEligible('image/svg+xml', 10)).toBe(false);
    expect(chipThumbEligible('application/pdf', 10)).toBe(false);
    expect(chipThumbEligible('image/png', 0)).toBe(false);
    expect(chipThumbEligible('image/png', CHIP_THUMB_MAX_BYTES + 1)).toBe(false);
  });
});

describe('MailChipThumb', () => {
  it('draws the picture from the bytes it holds, and frees the URL with the chip', () => {
    const root = render({ bytes: new Uint8Array([1, 2, 3]), contentType: 'image/png', size: 3 });
    expect(root.querySelector('[data-mail-chip-thumb]')?.getAttribute('src')).toBe('blob:test/0');
    mounted.pop()!();
    expect(revoked).toEqual(['blob:test/0']);
  });

  it('draws nothing for a file that is not a small picture, or one whose bytes are not held', () => {
    expect(
      render({ bytes: new Uint8Array([1]), contentType: 'application/pdf', size: 1 }).querySelector(
        '[data-mail-chip-thumb]'
      )
    ).toBeNull();
    expect(
      render({ contentType: 'image/png', size: 3 }).querySelector('[data-mail-chip-thumb]')
    ).toBeNull();
    expect(created).toEqual([]);
  });

  it('a picture that does not decode falls back to the bare chip', () => {
    const root = render({ bytes: new Uint8Array([1]), contentType: 'image/png', size: 1 });
    root.querySelector('[data-mail-chip-thumb]')!.dispatchEvent(new Event('error'));
    flushSync();
    expect(root.querySelector('[data-mail-chip-thumb]')).toBeNull();
  });
});
