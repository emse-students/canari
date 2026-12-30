// @vitest-environment happy-dom
/**
 * AN ENCRYPTED GROUP PICTURE IS OPENED WITH ITS KEY, NEVER REQUESTED BY ITS ID (owner, 2026-12-30):
 * the server serves such a picture to nobody, so an `<img>` on the public route would be a broken
 * image. A picture the session holds no key for is a public one an older client set.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'me' }));
vi.mock('$lib/utils/apiUrl', () => ({
  publicMediaSrc: (id: string) => `https://api.example.test/api/media/public/${id}.webp`,
  mediaUrl: () => 'https://media.example.test',
}));
const acquire = vi.fn<(...a: unknown[]) => Promise<string>>();
const release = vi.fn();
vi.mock('$lib/utils/mediaBlobCache', () => ({
  acquireDecryptedMediaBlobUrl: (...a: unknown[]) => acquire(...a),
  releaseDecryptedMediaBlobUrl: (...a: unknown[]) => release(...a),
}));

import GroupAvatar from './GroupAvatar.svelte';
import {
  forgetGroupImageRefs,
  rememberGroupImageRef,
  syncGroupImageRefs,
} from '$lib/utils/chat/groupImageRefs.svelte';

const REF = { key: 'a'.repeat(64), iv: 'b'.repeat(24), mimeType: 'image/jpeg', size: 3 };
let component: ReturnType<typeof mount> | null = null;

async function settle() {
  for (let i = 0; i < 8; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

beforeEach(() => {
  acquire.mockReset();
  release.mockReset();
  forgetGroupImageRefs();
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
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('GroupAvatar - an encrypted picture', () => {
  it('draws the decrypted blob and never the public route', async () => {
    acquire.mockResolvedValue('blob:decrypted');
    rememberGroupImageRef('g1', 'm1', REF);
    component = mount(GroupAvatar, {
      target: document.body,
      props: { id: 'g1', imageMediaId: 'm1', name: 'Les Canaris' },
    });
    await settle();
    expect(document.querySelector('img')?.getAttribute('src')).toBe('blob:decrypted');
    expect(acquire).toHaveBeenCalledTimes(1);
    unmount(component);
    component = null;
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('falls back to the initials when it cannot be opened, with no broken image', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    acquire.mockRejectedValue(new Error('tag mismatch'));
    rememberGroupImageRef('g1', 'm1', REF);
    component = mount(GroupAvatar, {
      target: document.body,
      props: { id: 'g1', imageMediaId: 'm1', name: 'Les Canaris' },
    });
    await settle();
    expect(document.querySelector('img')).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('requests NOTHING on the public route before the rows were read into the registry', async () => {
    forgetGroupImageRefs();
    component = mount(GroupAvatar, {
      target: document.body,
      props: { id: 'g1', imageMediaId: 'm9', name: 'Les Canaris' },
    });
    await settle();
    expect(document.querySelector('img')).toBeNull();
  });

  it('a picture with no key is a public one and is requested by id', async () => {
    syncGroupImageRefs([]);
    component = mount(GroupAvatar, {
      target: document.body,
      props: { id: 'g1', imageMediaId: 'm9', name: 'Les Canaris' },
    });
    await settle();
    expect(document.querySelector('img')?.getAttribute('src')).toContain('/api/media/public/m9');
    expect(acquire).not.toHaveBeenCalled();
  });
});
