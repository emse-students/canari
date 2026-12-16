// @vitest-environment happy-dom
/**
 * REPLYING WITH AN IMPORTED IMAGE (owner, 2026-11-09: "comme un gif, mais importe"). The image
 * button picks ONE image from the library and feeds the SAME staging path as a paste or a GIF:
 * compressed like a post photo and kept on the device - NOT uploaded here: the PREPARED file is handed
 * to `onSubmit` and the publish queue sends it (`queueComment`) - a failure to prepare it said with
 * a retry that needs no second pick, and a send that did not go keeps the picture.
 */
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import CommentComposer from './CommentComposer.svelte';
import type { CommentOutcome } from '$lib/posts/postCommentThread.svelte';
import { dropFiles } from '../../../test/dropFiles';
import { m } from '$lib/paraglide/messages';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

afterAll(adoptTransitionAnimations());

const env = vi.hoisted(() => ({
  compressImage: vi.fn(),
  readImageDimensions: vi.fn(),
}));

vi.mock('$lib/media', () => ({
  compressImage: env.compressImage,
  // The gate is the bytes, not the label: a test file counts as a picture by its declared type.
  looksLikeImage: async (f: File) => f.type.startsWith('image/'),
  readImageDimensions: env.readImageDimensions,
  IMAGE_COMPRESS_PRESETS: { comment: { maxWidth: 1280, maxHeight: 1280, quality: 0.9 } },
}));
vi.mock('$lib/stores/user', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/user')>()),
  getSavedUserId: () => 'u1',
  getSavedDisplayName: () => 'Ada Lovelace',
  isGlobalAdmin: () => false,
}));
vi.mock('$lib/associations/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/associations/api')>()),
  listMyAssociations: vi.fn().mockResolvedValue([]),
  listAssociations: vi.fn().mockResolvedValue([]),
}));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => `User ${id}`,
  resolveUserDisplayName: async (id: string) => `User ${id}`,
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: async () => ({ kind: 'none' as const }),
  releaseUserAvatarDisplay: () => {},
}));

const mounted: (() => void)[] = [];
beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  URL.createObjectURL = vi.fn(() => 'blob:preview');
  URL.revokeObjectURL = vi.fn();
  env.compressImage.mockReset();
  env.compressImage.mockImplementation(async (file: File) => ({ file, width: 800, height: 600 }));
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function mountComposer(outcome: CommentOutcome = 'queued') {
  const onSubmit = vi.fn(async (_send: unknown) => outcome);
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(CommentComposer, {
    target,
    props: {
      postId: 'p1',
      value: '',
      onChange: vi.fn(),
      placeholder: 'Write',
      submitting: false,
      currentUserId: 'u1',
      replyTo: null,
      onCancelReply: vi.fn(),
      onSubmit,
    },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return { target, onSubmit };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
    flushSync();
  }
  await tick();
};
const sendButton = (t: HTMLElement) =>
  t.querySelector<HTMLButtonElement>(`button[aria-label="${m.post_send_comment_label()}"]`)!;
const pick = async (t: HTMLElement, file: File) => {
  const input = t.querySelector<HTMLInputElement>('[data-testid="comment-image-input"]')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
};
const photo = () => new File([new Uint8Array([1, 2, 3])], 'p.jpg', { type: 'image/jpeg' });

describe('the image button', () => {
  it('sits beside the GIF button, labelled, and opens an image-only input', () => {
    const { target } = mountComposer();
    const button = target.querySelector<HTMLButtonElement>('[data-testid="comment-image-button"]')!;
    expect(button.getAttribute('aria-label')).toBe(m.post_comment_add_image_label());
    expect(target.querySelector(`button[aria-label="${m.chat_send_gif_label()}"]`)).not.toBeNull();
    expect(
      target.querySelector<HTMLInputElement>('[data-testid="comment-image-input"]')!.accept
    ).toBe('image/*');
  });

  it('takes an image dropped on the composer through the same staging as a pick', async () => {
    const { target, onSubmit } = mountComposer();
    dropFiles(target.querySelector('[role="group"]')!, [photo()]);
    await settle();
    expect(env.compressImage).toHaveBeenCalledOnce();
    expect(sendButton(target).disabled).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('refuses a dropped non-image like a picked one', async () => {
    const { target } = mountComposer();
    dropFiles(target.querySelector('[role="group"]')!, [
      new File(['x'], 'a.pdf', { type: 'application/pdf' }),
    ]);
    await settle();
    expect(env.compressImage).not.toHaveBeenCalled();
    expect(sendButton(target).disabled).toBe(true);
  });

  it('compresses the pick and hands the PREPARED file to onSubmit, with nothing uploaded here', async () => {
    const { target, onSubmit } = mountComposer();
    expect(sendButton(target).disabled).toBe(true);

    await pick(target, photo());

    expect(env.compressImage).toHaveBeenCalledOnce();
    expect(sendButton(target).disabled).toBe(false);
    sendButton(target).click();
    await settle();
    const sent = onSubmit.mock.calls[0][0] as {
      picture?: { file: File; dims?: { width: number; height: number } };
    };
    expect(sent.picture?.file.name).toBe('p.jpg');
    expect(sent.picture?.dims).toEqual({ width: 800, height: 600 });
  });

  it('hands a GIF to the compressor like any picture, which keeps it as it is with its own size', async () => {
    // The compressor SNIFFS the bytes (a label is only a guess) and returns a GIF untouched, size read.
    env.compressImage.mockImplementation(async (file: File) => ({
      file,
      width: 480,
      height: 270,
    }));
    const { target, onSubmit } = mountComposer();
    const gif = new File([new Uint8Array([1])], 'a.gif', { type: 'image/gif' });
    await pick(target, gif);
    expect(env.compressImage).toHaveBeenCalledOnce();
    sendButton(target).click();
    await settle();
    const sent = onSubmit.mock.calls[0][0] as { picture?: { file: File; dims: unknown } };
    expect(sent.picture?.file).toBe(gif);
    expect(sent.picture?.dims).toEqual({ width: 480, height: 270 });
  });

  it('refuses a file that is not an image, and stages nothing', async () => {
    const { target } = mountComposer();
    await pick(target, new File([new Uint8Array([1])], 'v.mp4', { type: 'video/mp4' }));
    expect(env.compressImage).not.toHaveBeenCalled();
    expect(sendButton(target).disabled).toBe(true);
  });

  it('says a picture that could not be prepared, with a retry that re-prepares the SAME file', async () => {
    env.compressImage.mockRejectedValueOnce(new Error('decode'));
    const { target } = mountComposer();
    await pick(target, photo());

    expect(target.querySelector('[data-testid="comment-media-failed"]')).not.toBeNull();
    expect(sendButton(target).disabled).toBe(true);

    target.querySelector<HTMLButtonElement>('[data-testid="comment-media-retry"]')!.click();
    await settle();

    expect(env.compressImage).toHaveBeenCalledTimes(2);
    expect(target.querySelector('[data-testid="comment-media-failed"]')).toBeNull();
    expect(sendButton(target).disabled).toBe(false);
  });

  it('a send that did not go KEEPS the picture: it was never uploaded, so nothing is lost', async () => {
    const { target, onSubmit } = mountComposer('failed');
    await pick(target, photo());
    sendButton(target).click();
    await settle();
    expect(onSubmit).toHaveBeenCalledOnce();
    // The picture is back, ready for another press.
    expect(sendButton(target).disabled).toBe(false);
    sendButton(target).click();
    await settle();
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect((onSubmit.mock.calls[1][0] as { picture?: unknown }).picture).toBeDefined();
  });

  it('a queued comment clears the picture: the next press sends none', async () => {
    const { target, onSubmit } = mountComposer('queued');
    await pick(target, photo());
    sendButton(target).click();
    await settle();
    expect(sendButton(target).disabled).toBe(true);
    expect(onSubmit).toHaveBeenCalledOnce();
  });
});
