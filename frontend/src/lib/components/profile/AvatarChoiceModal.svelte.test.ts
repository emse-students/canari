// @vitest-environment happy-dom
/**
 * THE PROFILE PHOTO CHOOSER (owner, 2026-12-06): the member's own MiGallery photos in a grid, a crop
 * that always holds their face, an explicit "Aucune photo" that sticks, a way back to the automatic
 * photo, and a way on to MiGallery. The server decides what may be offered; this proves the screen
 * asks for, sends and words exactly that.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({
  loadAvatarChoice: vi.fn(),
  loadAvatarCandidates: vi.fn(),
  loadCandidateImage: vi.fn(),
  saveAvatarChoice: vi.fn(),
  resetAvatarChoice: vi.fn(),
}));
vi.mock('$lib/avatarChoice/api', () => api);
const openGallery = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/profilePhotoLink', () => ({ openProfilePhotoPage: openGallery }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: toast }));
vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: () => {}, w: () => {}, e: () => {} } }));

import { m } from '$lib/paraglide/messages';
import { squareIsLegal } from '$lib/avatarChoice/crop';
import AvatarChoiceModal from './AvatarChoiceModal.svelte';

const FACE = { x: 0.55, y: 0.2, w: 0.12, h: 0.18 };
let component: ReturnType<typeof mount> | null = null;

async function settle() {
  for (let i = 0; i < 12; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

async function render(props: { onClose?: () => void; onChanged?: () => void } = {}) {
  component = mount(AvatarChoiceModal, {
    target: document.body,
    props: {
      open: true,
      onClose: props.onClose ?? (() => {}),
      onChanged: props.onChanged ?? (() => {}),
    },
  });
  await settle();
}

const button = (testid: string) =>
  document.body.querySelector<HTMLElement>(`[data-testid="${testid}"]`);

beforeEach(() => {
  vi.clearAllMocks();
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  api.loadAvatarChoice.mockResolvedValue({ mode: 'auto' });
  api.loadAvatarCandidates.mockResolvedValue([
    { assetId: 'a1', face: FACE },
    { assetId: 'a2', face: FACE },
  ]);
  api.loadCandidateImage.mockResolvedValue('blob:x');
  api.saveAvatarChoice.mockResolvedValue({ mode: 'none' });
  api.resetAvatarChoice.mockResolvedValue({ mode: 'auto' });
});

afterEach(() => {
  if (component) void unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('AvatarChoiceModal', () => {
  it('offers the member own photos, one tile each, and the way on to MiGallery', async () => {
    await render();

    expect(document.body.querySelectorAll('[data-asset]')).toHaveLength(2);
    expect(document.body.textContent).toContain(m.avatar_choice_migallery());
  });

  it('"Aucune photo" sends the explicit choice, tells the caller and closes', async () => {
    const onChanged = vi.fn();
    const onClose = vi.fn();
    await render({ onChanged, onClose });

    button('avatar-choice-none')!.click();
    await settle();

    expect(api.saveAvatarChoice).toHaveBeenCalledWith({ mode: 'none' });
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a member with no recognised photo reads why, and is pointed at MiGallery', async () => {
    api.loadAvatarCandidates.mockResolvedValue([]);
    await render();

    expect(button('avatar-choice-empty')).not.toBeNull();
    expect(document.body.textContent).toContain(m.avatar_choice_migallery_see());
  });

  it('a gallery that cannot answer is said so, never shown as "no photo"', async () => {
    api.loadAvatarCandidates.mockRejectedValue(new Error('503'));
    await render();

    expect(document.body.textContent).toContain(m.avatar_choice_load_error());
    expect(button('avatar-choice-empty')).toBeNull();
  });

  it('the way back to the automatic photo is offered only to a member who chose something', async () => {
    await render();
    expect(button('avatar-choice-auto')).toBeNull();
    void unmount(component!);
    component = null;
    document.body.innerHTML = '';

    api.loadAvatarChoice.mockResolvedValue({ mode: 'none' });
    await render();
    button('avatar-choice-auto')!.click();
    await settle();

    expect(api.resetAvatarChoice).toHaveBeenCalledTimes(1);
  });

  it('says so when the chosen photo is gone from MiGallery', async () => {
    api.loadAvatarChoice.mockResolvedValue({
      mode: 'photo',
      assetId: 'gone',
      crop: { x: 0, y: 0, s: 500 },
      lapsed: true,
    });
    await render();

    expect(document.body.textContent).toContain(m.avatar_choice_lapsed());
  });

  it('a picked photo opens the crop, and what is saved is a square that holds the face', async () => {
    await render();
    document.body.querySelector<HTMLElement>('[data-asset="a1"]')!.click();
    await settle();
    // happy-dom loads no image: hand the cropper a 1600 x 1200 photo and fire its load.
    const img = document.body.querySelector<HTMLImageElement>('img[draggable="false"]')!;
    Object.defineProperty(img, 'naturalWidth', { value: 1600 });
    Object.defineProperty(img, 'naturalHeight', { value: 1200 });
    img.dispatchEvent(new Event('load'));
    await settle();

    button('avatar-choice-save')!.click();
    await settle();

    expect(api.saveAvatarChoice).toHaveBeenCalledTimes(1);
    const sent = api.saveAvatarChoice.mock.calls[0][0] as {
      mode: string;
      assetId: string;
      crop: { x: number; y: number; s: number };
    };
    expect(sent.mode).toBe('photo');
    expect(sent.assetId).toBe('a1');
    expect(squareIsLegal(sent.crop, FACE, 1600, 1200)).toBe(true);
  });
});
