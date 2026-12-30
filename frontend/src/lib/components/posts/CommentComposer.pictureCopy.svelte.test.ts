// @vitest-environment happy-dom
/**
 * THE PICTURE OF A COMMENT BEING WRITTEN, KEPT ON THE DEVICE (offline entry): restored at the next
 * open, never over a newer pick or after a send, forgotten only once the picture went, and no object
 * URL left behind by an unmount. Over a real IndexedDB (fake-indexeddb).
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import {
  eraseComposerMedia,
  loadCommentPicture,
  saveCommentPicture,
} from '$lib/posts/composerMediaStore';
import CommentComposer from './CommentComposer.svelte';
import type { CommentOutcome } from '$lib/posts/postCommentThread.svelte';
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
afterEach(async () => {
  await eraseComposerMedia('u1', 'test');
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
  const stop = () => void unmount(app);
  mounted.push(stop);
  flushSync();
  return { target, onSubmit, stop };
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

const kept = () => loadCommentPicture('u1', 'p1');
/**
 * Everything the component already asked of IndexedDB has run: transactions on one store are
 * ordered, so a read issued now resolves after every earlier read or write. No duration guessed.
 */
const idbCaughtUp = async () => {
  await kept();
  await settle();
};
const copyOf = (name: string) =>
  saveCommentPicture('u1', 'p1', { file: new File(['x'], name, { type: 'image/jpeg' }) });

describe('the comment picture device copy', () => {
  it('brings the kept picture back into a fresh box', async () => {
    await copyOf('kept.jpg');
    const { target } = mountComposer();
    await vi.waitFor(() => {
      flushSync();
      expect(sendButton(target).disabled).toBe(false);
    });
  });

  it('never lets the older copy overwrite a picture picked meanwhile', async () => {
    await copyOf('old.jpg');
    const { target, onSubmit } = mountComposer();
    await pick(target, photo());
    await idbCaughtUp();
    sendButton(target).click();
    await settle();
    const sent = onSubmit.mock.calls[0][0] as { picture?: { file: File } };
    expect(sent.picture?.file.name).toBe('p.jpg');
  });

  it('does not put the old picture back after a send that beat the read', async () => {
    await copyOf('old.jpg');
    const { target } = mountComposer();
    await pick(target, photo());
    sendButton(target).click();
    await settle();
    await idbCaughtUp();
    expect(sendButton(target).disabled).toBe(true);
  });

  it('forgets the copy once the picture was queued', async () => {
    const { target } = mountComposer('queued');
    await pick(target, photo());
    await vi.waitFor(async () => expect((await kept())?.file.name).toBe('p.jpg'));
    sendButton(target).click();
    await settle();
    await vi.waitFor(async () => expect(await kept()).toBeUndefined());
  });

  it('keeps the copy through a send that failed, and stages the picture again', async () => {
    const { target } = mountComposer('failed');
    await pick(target, photo());
    await vi.waitFor(async () => expect((await kept())?.file.name).toBe('p.jpg'));
    sendButton(target).click();
    await settle();
    await idbCaughtUp();
    expect((await kept())?.file.name).toBe('p.jpg');
    expect(sendButton(target).disabled).toBe(false);
  });

  it('revokes the preview URL at unmount', async () => {
    const { target, stop } = mountComposer();
    await pick(target, photo());
    stop();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
  });

  it('makes no preview URL for a restore that resolves after unmount', async () => {
    await copyOf('old.jpg');
    const { stop } = mountComposer();
    stop();
    await idbCaughtUp();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
