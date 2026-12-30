// @vitest-environment happy-dom
/**
 * THE NAMED GROUP'S PICTURE IS LOADED IN CORS MODE, so the native glass pill may rasterise it
 * (`avatarBitmap.ts`): without `crossorigin` the `<img>` of another origin taints the canvas and
 * the pill drew only the name on iOS (1.11.2-alpha.1).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'me' }));
vi.mock('$lib/utils/apiUrl', () => ({
  publicMediaSrc: (id: string) => `https://api.example.test/api/media/public/${id}.webp`,
}));

import GroupAvatar from './GroupAvatar.svelte';
import { syncGroupImageRefs } from '$lib/utils/chat/groupImageRefs.svelte';

let component: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('GroupAvatar picture', () => {
  it('is requested in anonymous CORS mode', async () => {
    // The image is requested once the avatar is near the screen; the placeholder says so.
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (e: { isIntersecting: boolean }[]) => void) {
          queueMicrotask(() => cb([{ isIntersecting: true }]));
        }
        observe() {}
        disconnect() {}
        unobserve() {}
      }
    );
    // The rows were read: no encrypted picture is held, so this one is a public picture.
    syncGroupImageRefs([]);
    component = mount(GroupAvatar, {
      target: document.body,
      props: { id: 'g1', imageMediaId: 'm1', name: 'Les Canaris' },
    });
    for (let i = 0; i < 6; i++) {
      await tick();
      await Promise.resolve();
      flushSync();
    }
    const img = document.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('crossorigin')).toBe('anonymous');
    vi.unstubAllGlobals();
  });
});
