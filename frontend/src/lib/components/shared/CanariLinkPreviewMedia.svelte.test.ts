// @vitest-environment happy-dom
/** The link card thumbnail: placeholder with no image, and on an image load error (logged, not silent). */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const log = vi.hoisted(() => ({ d: vi.fn() }));
vi.mock('$lib/utils/Log', () => ({ Log: log }));

import CanariLinkPreviewMedia from './CanariLinkPreviewMedia.svelte';

let component: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
  log.d.mockReset();
});

function render(preview: Parameters<typeof mount<any, any>>[1]['props']['preview']) {
  component = mount(CanariLinkPreviewMedia, { target: document.body, props: { preview } });
  flushSync();
}

describe('CanariLinkPreviewMedia', () => {
  it('draws the community initials placeholder when there is no image', () => {
    render({ imageUrl: null, placeholder: { seed: 't', name: 'Mineurchestre' } });
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('.avatar-placeholder')?.textContent?.trim()).toBe('MI');
  });

  it('logs and swaps to the placeholder when the image fails to load', () => {
    render({
      imageUrl: 'https://media.native.example/api/media/public/x',
      placeholder: { seed: 't', name: 'Mineurchestre' },
    });
    document.querySelector('img')!.dispatchEvent(new Event('error'));
    flushSync();
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('.avatar-placeholder')).not.toBeNull();
    expect(log.d).toHaveBeenCalledWith('LINK_PREVIEW', expect.stringContaining('absolute url'));
  });
});
