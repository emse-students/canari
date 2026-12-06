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

const env = vi.hoisted(() => ({ updatePost: vi.fn(), queueEdit: vi.fn() }));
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
  localStorage.clear();
  localStorage.setItem('canari_saved_user', 'user-a');
  URL.createObjectURL = vi.fn(() => 'blob:preview');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
  env.updatePost.mockReset();
  env.queueEdit.mockReset();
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

  it('an edit with nothing to upload is one request, sent and answered here', async () => {
    env.updatePost.mockResolvedValue({ id: 'p1' });
    const { target, onSaved, onQueued } = await open();
    await save(target);
    expect(env.queueEdit).not.toHaveBeenCalled();
    expect(env.updatePost).toHaveBeenCalledOnce();
    expect(env.updatePost.mock.calls[0][1].media).toEqual([KEPT]);
    expect(onSaved).toHaveBeenCalledOnce();
    expect(onQueued).not.toHaveBeenCalled();
  });
});
