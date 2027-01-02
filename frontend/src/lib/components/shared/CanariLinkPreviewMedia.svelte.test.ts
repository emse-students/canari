// @vitest-environment happy-dom
/** The link card thumbnail: placeholder with no image, and on an image load error (logged, not silent). */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const log = vi.hoisted(() => ({ d: vi.fn() }));
vi.mock('$lib/utils/Log', () => ({ Log: log }));

import CanariLinkPreviewMedia from './CanariLinkPreviewMedia.svelte';
import { setAvatarToken } from '$lib/utils/avatarUrl';

let component: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
  log.d.mockReset();
  setAvatarToken(null);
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

  it('asks a photo drawn before a token again, signed, when one is adopted', async () => {
    render({ avatarUserId: 'user-9', placeholder: { seed: 't', name: 'Camille D' } });
    const img = () => document.querySelector('img');
    expect(img()?.getAttribute('src')).toMatch(/\/api\/users\/user-9\/avatar$/);
    // The server refuses the unsigned request: the placeholder is drawn meanwhile.
    img()!.dispatchEvent(new Event('error'));
    flushSync();
    expect(img()).toBeNull();

    const token = `0f8fad5b-d9cb-469f-a165-70867728950e.${Math.floor(Date.now() / 86_400_000)}.mac`;
    setAvatarToken(token);
    await Promise.resolve();
    flushSync();
    expect(img()?.getAttribute('src')).toContain(`/api/users/user-9/avatar?t=${token}`);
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
