// @vitest-environment happy-dom
/**
 * THE PROFILE PHOTO SCREEN (owner, 2026-12-06): the photo is chosen at MiGallery, so this screen opens
 * MiGallery's picker and watches for the return; and it offers the one thing MiGallery cannot say,
 * "Aucune photo", and the way back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({
  loadAvatarChoice: vi.fn(),
  chooseNoPhoto: vi.fn(),
  resetAvatarChoice: vi.fn(),
}));
vi.mock('$lib/avatarChoice/api', () => api);
const openGallery = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/profilePhotoLink', () => ({ openProfilePhotoPage: openGallery }));
vi.mock('$lib/navigation/openEcosystemSite', () => ({ openEcosystemSite: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: vi.fn() }));
vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: () => {}, w: () => {}, e: () => {} } }));

import AvatarChoiceModal from './AvatarChoiceModal.svelte';

let component: ReturnType<typeof mount> | null = null;

async function settle() {
  for (let i = 0; i < 10; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

async function render() {
  const fns = { onClose: vi.fn(), onChanged: vi.fn(), onGalleryOpened: vi.fn() };
  component = mount(AvatarChoiceModal, { target: document.body, props: { open: true, ...fns } });
  await settle();
  return fns;
}

const button = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

beforeEach(() => {
  vi.clearAllMocks();
  api.loadAvatarChoice.mockResolvedValue({ mode: 'auto' });
  api.chooseNoPhoto.mockResolvedValue({ mode: 'none' });
  api.resetAvatarChoice.mockResolvedValue({ mode: 'auto' });
});
afterEach(() => {
  if (component) void unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('AvatarChoiceModal', () => {
  it('"Choisir sur MiGallery" opens MiGallery, arms the return watch and closes', async () => {
    const fns = await render();
    button('avatar-choice-gallery')!.click();
    await settle();
    expect(openGallery).toHaveBeenCalledTimes(1);
    expect(fns.onGalleryOpened).toHaveBeenCalledTimes(1);
    expect(fns.onClose).toHaveBeenCalledTimes(1);
  });

  it('"Aucune photo" is saved, the caller told, and the way back is not offered meanwhile', async () => {
    const fns = await render();
    expect(button('avatar-choice-auto')).toBeNull();
    button('avatar-choice-none')!.click();
    await settle();
    expect(api.chooseNoPhoto).toHaveBeenCalledTimes(1);
    expect(fns.onChanged).toHaveBeenCalledTimes(1);
  });

  it('a member who chose no photo is offered the way back instead, and it is saved', async () => {
    api.loadAvatarChoice.mockResolvedValue({ mode: 'none' });
    const fns = await render();
    expect(button('avatar-choice-none')).toBeNull();
    button('avatar-choice-auto')!.click();
    await settle();
    expect(api.resetAvatarChoice).toHaveBeenCalledTimes(1);
    expect(fns.onChanged).toHaveBeenCalledTimes(1);
  });

  it('a refused save changes nothing on screen: no change reported, still open', async () => {
    api.chooseNoPhoto.mockRejectedValue(new Error('503'));
    const fns = await render();
    button('avatar-choice-none')!.click();
    await settle();
    expect(fns.onChanged).not.toHaveBeenCalled();
    expect(fns.onClose).not.toHaveBeenCalled();
  });
});
