// @vitest-environment happy-dom
/**
 * WHAT WAS TYPED IN A POST EDIT SURVIVES A FAILED SAVE AND A KILL (owner, 2026-11-30, offline rule):
 * the device keeps the text, the next open puts it back, and the save that lands clears it.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import EditPostForm from './EditPostForm.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { m } from '$lib/paraglide/messages';
import type { PostEntity } from '$lib/posts/api';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

const updatePost = vi.hoisted(() => vi.fn());
vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  updatePost,
  getInstitutionReachOptions: () => Promise.resolve({ spaces: [] }),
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
const DRAFT_KEY = ACCOUNT_KEY.localDraft('user-a', 'post-edit:p1');

beforeEach(() => {
  signInForOwedWrites('user-a');
  localStorage.setItem('canari_saved_user', 'user-a');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  signOutOfOwedWrites();
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
  updatePost.mockReset();
  vi.restoreAllMocks();
});

async function open(onSaved = vi.fn(), onQueued = vi.fn()) {
  const post = {
    id: 'p1',
    kind: 'post',
    markdown: 'saved text',
    mentions: [],
    links: [],
    media: [],
    images: [],
    polls: [],
    createdAt: new Date().toISOString(),
    publishedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as unknown as PostEntity;
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(
    mount(EditPostForm, { target, props: { post, onSaved, onQueued, onCancel: vi.fn() } })
  );
  flushSync();
  for (let i = 0; i < 6; i++) await tick();
  return target;
}

const body = (target: HTMLElement) =>
  target.querySelector<HTMLElement>('[contenteditable="true"]')!;

async function type(target: HTMLElement, text: string) {
  body(target).textContent = text;
  body(target).dispatchEvent(new InputEvent('input', { bubbles: true }));
  flushSync();
  await tick();
}

async function save(target: HTMLElement) {
  [...target.querySelectorAll<HTMLButtonElement>('button')]
    .find((b) => b.textContent?.trim() === m.post_edit_save_button())!
    .click();
  for (let i = 0; i < 6; i++) await tick();
}

describe('EditPostForm - the device copy of an edit', () => {
  it('a failed save keeps the text, a reload restores it, the save that lands clears it', async () => {
    const first = await open();
    expect(body(first).textContent).toBe('saved text');
    await type(first, 'edited while offline');
    expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull();

    // The server's verdict (not a link that is down): the editor stays on the text, the draft is kept.
    updatePost.mockRejectedValueOnce(new ApiRefusalError(400, null, 'refused'));
    await save(first);
    expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull();

    // The app is killed and reopened: only the device remains.
    unmount(mounted.pop()!);
    document.body.innerHTML = '';
    const onSaved = vi.fn();
    const second = await open(onSaved);
    expect(body(second).textContent).toBe('edited while offline');

    updatePost.mockResolvedValueOnce({ id: 'p1' });
    await save(second);
    expect(updatePost).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('a save with no network is OWED: the device draft is cleared, the ledger holds the edit', async () => {
    const onQueued = vi.fn();
    const target = await open(vi.fn(), onQueued);
    await type(target, 'edited while offline');
    updatePost.mockRejectedValueOnce(new TransportFailureError(new TypeError('Failed to fetch')));
    await save(target);
    expect(onQueued).toHaveBeenCalledOnce();
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(localStorage.getItem(ACCOUNT_KEY.owedWrites('user-a'))).toContain(
      'edited while offline'
    );
  });

  it('text equal to the saved post leaves no draft', async () => {
    const target = await open();
    await type(target, 'changed');
    expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull();
    await type(target, 'saved text');
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('a draft typed against a post the server has since changed is dropped, never laid over it', async () => {
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ markdown: 'typed on a stale post', base: 'an older saved text' })
    );
    const target = await open();
    expect(body(target).textContent).toBe('saved text');
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });
});
