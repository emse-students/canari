// @vitest-environment happy-dom
/**
 * AN EDIT THAT ADDS MEDIA GOES THROUGH THE PUBLISH QUEUE (item 2 of the weak-network entry): the
 * editor hands the edit, the media the post already holds and the new files to `queueEdit`, and
 * closes (`onQueued`) once they are on the device - it uploads nothing and sends no `PATCH` itself.
 * An edit with nothing to upload stays one small request, sent and answered here.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import EditPostForm from './EditPostForm.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { m } from '$lib/paraglide/messages';
import type { PostEntity } from '$lib/posts/api';
import { VideoPrepareError } from '$lib/video/prepareVideoForUpload';

const env = vi.hoisted(() => ({
  updatePost: vi.fn(),
  queueEdit: vi.fn(),
  uploaded: [] as string[],
  /** What `/api/version` says about the edit and comment routes. */
  queuedWrites: true as boolean | null,
  ceiling: 1e9,
  prepareForQueue: vi.fn(),
}));
vi.mock('$lib/posts/publishQueue/prepareForQueue', () => ({
  prepareForQueue: env.prepareForQueue,
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  serverQueuedWrites: () => env.queuedWrites,
}));
// The direct way (an estate without `queuedWrites`) prepares, encrypts and uploads here.
vi.mock('$lib/media', async (orig) => ({
  ...(await orig<typeof import('$lib/media')>()),
  preparePostMedia: (file: File) => Promise.resolve({ file, dims: undefined, loudness: undefined }),
  MediaService: class {
    uploadLimits() {
      return Promise.resolve({ maxPlaintextBytes: env.ceiling });
    }
    encryptAndUpload(file: File) {
      env.uploaded.push(file.name);
      return Promise.resolve({
        type: 'image',
        mediaId: 'uploaded-1',
        key: 'k',
        iv: 'i',
        mimeType: file.type,
        size: file.size,
      });
    }
  },
}));
const pickedDuration = vi.hoisted(() => ({ ms: null as number | null }));
vi.mock('$lib/reels/videoDuration', () => ({
  readVideoMetadata: () =>
    Promise.resolve({ durationMs: pickedDuration.ms, width: null, height: null }),
}));
vi.mock('$lib/reels/reelFirstFrame', () => ({
  preparedMediaPlaceholder: () => Promise.resolve(null),
}));
vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  updatePost: env.updatePost,
  getInstitutionReachOptions: () => Promise.resolve({ spaces: [] }),
}));
// The kept media draw through the media service: the request is not what this test is about.
vi.mock('./PostMedia.svelte', () => ({ default: () => {} }));
vi.mock('$lib/posts/publishQueue/queueWrites', () => ({ queueEdit: env.queueEdit }));
vi.mock('$lib/stores/userState.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/userState.svelte')>()),
  currentUserId: () => 'user-a',
}));
vi.mock('$lib/stores/auth', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/auth')>()),
  getToken: () => Promise.resolve('tok'),
}));
vi.mock('$lib/forms/api', async (orig) => ({
  ...(await orig<typeof import('$lib/forms/api')>()),
  getForms: () => Promise.resolve([]),
  getForm: () => Promise.resolve(null),
}));
vi.mock('$lib/associations/api', async (orig) => ({
  ...(await orig<typeof import('$lib/associations/api')>()),
  listLinkableValidatedCalendarEvents: () => Promise.resolve([]),
}));

vi.mock('$lib/utils/chat/channelCrypto', () => ({}));
vi.mock('$lib/utils/chat/messaging', () => ({ liveSalonSendIds: () => new Set() }));
import { signInForOwedWrites, signOutOfOwedWrites } from '../../../test/owedWritesSignIn';

afterAll(adoptTransitionAnimations());

const mounted: Record<string, unknown>[] = [];
const KEPT = {
  type: 'image',
  mediaId: 'kept-1',
  key: 'k',
  iv: 'i',
  mimeType: 'image/webp',
  size: 5,
};

beforeEach(() => {
  signInForOwedWrites('user-a');
  localStorage.setItem('canari_saved_user', 'user-a');
  URL.createObjectURL = vi.fn(() => 'blob:preview');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  signOutOfOwedWrites();
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
  env.updatePost.mockReset();
  env.queueEdit.mockReset();
  env.uploaded.length = 0;
  env.queuedWrites = true;
  env.ceiling = 1e9;
  pickedDuration.ms = null;
  env.prepareForQueue.mockReset();
  vi.restoreAllMocks();
});

async function open() {
  const post = {
    id: 'p1',
    kind: 'post',
    markdown: 'saved text',
    mentions: [],
    links: [],
    media: [KEPT],
    images: [],
    polls: [],
    createdAt: new Date().toISOString(),
    publishedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as unknown as PostEntity;
  const onSaved = vi.fn();
  const onQueued = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(
    mount(EditPostForm, { target, props: { post, onSaved, onQueued, onCancel: vi.fn() } })
  );
  flushSync();
  for (let i = 0; i < 6; i++) await tick();
  return { target, onSaved, onQueued };
}

async function paste(target: HTMLElement, file: File) {
  const editor = target.querySelector('.mention-composer-editor') as HTMLElement;
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { items: [{ kind: 'file', getAsFile: () => file }], files: [file], getData: () => '' },
  });
  editor.dispatchEvent(event);
  for (let i = 0; i < 6; i++) await tick();
}

async function save(target: HTMLElement) {
  [...target.querySelectorAll<HTMLButtonElement>('button')]
    .find((b) => b.textContent?.trim() === m.post_edit_save_button())!
    .click();
  for (let i = 0; i < 8; i++) await tick();
}

describe('EditPostForm - a media added on edit goes through the queue', () => {
  it('queues the edit with the kept media and the new files, uploads nothing, and closes', async () => {
    env.queueEdit.mockResolvedValue('edit-id');
    const { target, onSaved, onQueued } = await open();
    const photo = new File([new Uint8Array([1, 2])], 'new.jpg', { type: 'image/jpeg' });
    await paste(target, photo);
    await save(target);

    expect(env.queueEdit).toHaveBeenCalledOnce();
    const [userId, edit] = env.queueEdit.mock.calls[0];
    expect(userId).toBe('user-a');
    expect(edit.postId).toBe('p1');
    expect(edit.keep).toEqual([KEPT]);
    // What the edit started from, so the server refuses it over a post that changed since (S1).
    expect(edit.base).toEqual({ markdown: 'saved text', mediaIds: ['kept-1'] });
    expect(edit.payload.markdown).toBe('saved text');
    expect(edit.payload).not.toHaveProperty('media');
    expect(edit.files.map((f: { file: File }) => f.file)).toEqual([photo]);
    expect(onQueued).toHaveBeenCalledOnce();
    // The queue sends the PATCH, never the editor.
    expect(env.updatePost).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('keeps the editor open, and says why, when the edit could not be written to the device', async () => {
    env.queueEdit.mockRejectedValue(new Error('disk'));
    const { target, onQueued } = await open();
    await paste(target, new File([new Uint8Array([1])], 'new.jpg', { type: 'image/jpeg' }));
    await save(target);
    expect(onQueued).not.toHaveBeenCalled();
    expect(target.textContent).toContain(m.publish_queue_enqueue_error());
  });

  it('an edit with nothing to upload is one request, owed to the ledger and sent at once', async () => {
    env.updatePost.mockResolvedValue({ id: 'p1' });
    const { target, onSaved, onQueued } = await open();
    await save(target);
    expect(env.queueEdit).not.toHaveBeenCalled();
    expect(env.updatePost).toHaveBeenCalledOnce();
    expect(env.updatePost.mock.calls[0][1].media).toEqual([KEPT]);
    // The direct path is refused STALE like the queued one, so it names what it started from too.
    expect(env.updatePost.mock.calls[0][1].base).toEqual({
      markdown: 'saved text',
      mediaIds: ['kept-1'],
    });
    // Sent through the owed-writes base: the card hears the answer on the post bus, the editor closes.
    expect(onQueued).toHaveBeenCalledOnce();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('S2: while the estate does not serve queuedWrites, new media upload from the editor and ONE PATCH carries them', async () => {
    for (const known of [false, null]) {
      env.queuedWrites = known;
      env.uploaded.length = 0;
      env.queueEdit.mockReset();
      env.updatePost.mockReset();
      env.updatePost.mockResolvedValue({ id: 'p1' });
      const { target, onSaved, onQueued } = await open();
      const photo = new File([new Uint8Array([1, 2])], `new-${String(known)}.jpg`, {
        type: 'image/jpeg',
      });
      await paste(target, photo);
      await save(target);
      // The queue is never offered an edit the estate cannot take: capability, not a retry.
      expect(env.queueEdit).not.toHaveBeenCalled();
      expect(env.uploaded).toEqual([photo.name]);
      expect(env.updatePost).toHaveBeenCalledOnce();
      expect(
        env.updatePost.mock.calls[0][1].media.map((r: { mediaId: string }) => r.mediaId)
      ).toEqual(['kept-1', 'uploaded-1']);
      expect(onSaved).toHaveBeenCalledOnce();
      expect(onQueued).not.toHaveBeenCalled();
      while (mounted.length) unmount(mounted.pop()!);
      document.body.innerHTML = '';
    }
  });

  it('a new video over the upload ceiling is prepared BEFORE queueEdit, which is handed the prepared bytes, never the raw file', async () => {
    env.ceiling = 10;
    env.queueEdit.mockResolvedValue('edit-id');
    const prepared = new File(['p'], 'clip.mp4', { type: 'video/mp4' });
    env.prepareForQueue.mockResolvedValue({ file: prepared, durationMs: 5000 });
    const { target, onQueued } = await open();
    const raw = new File([new Uint8Array(11)], 'clip.mp4', { type: 'video/mp4' });
    await paste(target, raw);
    await save(target);
    expect(env.prepareForQueue).toHaveBeenCalledTimes(1);
    expect(env.queueEdit).toHaveBeenCalledOnce();
    const [, edit] = env.queueEdit.mock.calls[0];
    expect(edit.files).toHaveLength(1);
    expect(edit.files[0].file).toBe(raw);
    expect(edit.files[0].early.file).toBe(prepared);
    expect(edit.files[0].early.prepared).toMatchObject({ durationMs: 5000 });
    expect(onQueued).toHaveBeenCalledOnce();
  });

  it('a video within the ceiling is handed raw, and nothing is prepared early', async () => {
    env.ceiling = 10;
    env.queueEdit.mockResolvedValue('edit-id');
    const { target } = await open();
    await paste(target, new File([new Uint8Array(10)], 'ok.mp4', { type: 'video/mp4' }));
    await save(target);
    expect(env.prepareForQueue).not.toHaveBeenCalled();
    expect(env.queueEdit.mock.calls[0][1].files[0].early).toBeNull();
  });

  it('the media are frozen while the edit prepares: a pick or a removal during it changes nothing, and the raw file is never queued', async () => {
    env.ceiling = 10;
    env.queueEdit.mockResolvedValue('edit-id');
    const prepared = new File(['p'], 'clip.mp4', { type: 'video/mp4' });
    let release!: () => void;
    env.prepareForQueue.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve({ file: prepared })))
    );
    const { target } = await open();
    const raw = new File([new Uint8Array(11)], 'clip.mp4', { type: 'video/mp4' });
    await paste(target, raw);
    [...target.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.trim() === m.post_edit_save_button())!
      .click();
    for (let i = 0; i < 8; i++) await tick();
    expect(env.prepareForQueue).toHaveBeenCalledTimes(1);
    // While preparing: no remove button is offered, and a pick is ignored.
    expect(
      target.querySelectorAll(`button[aria-label="${m.post_edit_remove_image_aria()}"]`)
    ).toHaveLength(0);
    await paste(target, new File([new Uint8Array([1])], 'late.jpg', { type: 'image/jpeg' }));
    release();
    for (let i = 0; i < 12; i++) await tick();
    expect(env.queueEdit).toHaveBeenCalledOnce();
    const [, edit] = env.queueEdit.mock.calls[0];
    expect(edit.keep).toEqual([KEPT]);
    expect(edit.files.map((f: { file: File }) => f.file)).toEqual([raw]);
    expect(edit.files[0].early.file).toBe(prepared);
  });

  it('a preparation that fails keeps the editor open, queues nothing and says why', async () => {
    env.ceiling = 10;
    env.prepareForQueue.mockRejectedValue(new VideoPrepareError('unsupported', 'no encoder'));
    const { target, onQueued } = await open();
    await paste(target, new File([new Uint8Array(11)], 'clip.mp4', { type: 'video/mp4' }));
    await save(target);
    expect(env.queueEdit).not.toHaveBeenCalled();
    expect(onQueued).not.toHaveBeenCalled();
    expect(target.textContent).toContain(m.video_prepare_unsupported());
  });
  it('an over-long video is refused at pick, from its duration alone, and an in-limit one is kept', async () => {
    env.ceiling = 100 * 1024 * 1024;
    const { target } = await open();
    pickedDuration.ms = 33 * 60_000;
    await paste(target, new File(['v'], 'long.mp4', { type: 'video/mp4' }));
    expect(target.querySelectorAll('[role="listitem"]').length).toBe(1);
    pickedDuration.ms = 30 * 60_000;
    await paste(target, new File(['v'], 'ok.mp4', { type: 'video/mp4' }));
    expect(target.querySelectorAll('[role="listitem"]').length).toBe(2);
  });
});
