// @vitest-environment happy-dom
/**
 * THE FOLLOW REQUEST INBOX (WP-F4): an answer takes the row off the list on the server's word, and a
 * request already answered or withdrawn (404) re-reads the list and says so - never a silent no-op.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { flushMacrotask } from '../../../test/flush';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  accept: vi.fn(),
  refuse: vi.fn(),
  statuses: vi.fn(),
  ask: vi.fn(),
}));

vi.mock('$lib/follows/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/follows/api')>()),
  listFollowRequests: api.list,
  acceptFollowRequest: api.accept,
  refuseFollowRequest: api.refuse,
  getFollowStatuses: api.statuses,
  askToFollow: api.ask,
}));
vi.mock('$lib/users/blocks', () => ({
  listBlockedUsers: vi.fn(async () => []),
  onBlocksChanged: () => () => {},
}));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'me' }));
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { resetOwedWritesForTest } from '$lib/utils/chat/owedWrites';
import { registerOwedWriteHandlers } from '$lib/utils/chat/owedWriteHandlers';
vi.mock('$lib/utils/chat/channelCrypto', () => ({}));
vi.mock('$lib/utils/chat/messaging', () => ({ liveSalonSendIds: () => new Set() }));
vi.mock('$lib/utils/graine/salonSendGate', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/graine/salonSendGate')>()),
  whenSalonSendable: vi.fn(),
}));
vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  peekUserDisplayName: (id: string) => `Name ${id}`,
}));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: vi.fn() }));
vi.mock('$lib/components/shared/Avatar.svelte', () => ({ default: () => {} }));

import Page from './+page.svelte';

const mounted: (() => void)[] = [];
beforeEach(() => {
  // A tap on a person is an owed write now: the handler must be bound, and the account signed in.
  setCurrentUserId('me');
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
});
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  api.list.mockReset();
  api.accept.mockReset();
  api.refuse.mockReset();
  api.statuses.mockReset();
  api.ask.mockReset();
});

async function render(): Promise<HTMLElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Page, { target });
  mounted.push(() => void unmount(app));
  await flushMacrotask();
  flushSync();
  return target;
}

const row = (userId: string) => ({ userId, createdAt: new Date().toISOString() });
const buttonOf = (target: HTMLElement, label: string): HTMLButtonElement =>
  [...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;

describe('/notifications/follow-requests', () => {
  it('lists the people asking, and an acceptance turns the row into Suivre en retour', async () => {
    api.statuses.mockResolvedValue({});
    api.ask.mockResolvedValue('pending');
    api.list.mockResolvedValue([row('ann'), row('cid')]);
    api.accept.mockResolvedValue(undefined);
    const target = await render();
    expect(target.textContent).toContain('Name ann');
    expect(target.textContent).toContain('Name cid');
    buttonOf(target, m.follow_requests_accept()).click();
    await flushMacrotask();
    flushSync();
    expect(api.accept).toHaveBeenCalledWith('ann');
    expect(target.textContent).toContain('Name ann');
    expect(target.textContent).toContain('Name cid');
    // The accepted row has no answer buttons left, only the follow-back offer.
    expect(target.querySelectorAll(`button`)).toHaveLength(3);
    const back = target.querySelector<HTMLButtonElement>('[data-follow-back]')!;
    expect(back.textContent).toContain(m.follow_back_btn());
    back.click();
    await flushMacrotask();
    flushSync();
    expect(api.ask).toHaveBeenCalledWith('ann');
    expect(target.querySelector('[data-follow-back]')!.textContent).toContain(
      m.profile_follow_requested_btn()
    );
  });

  it('a refusal takes the row off', async () => {
    api.list.mockResolvedValue([row('ann'), row('cid')]);
    api.refuse.mockResolvedValue(undefined);
    const target = await render();
    buttonOf(target, m.follow_requests_refuse()).click();
    await flushMacrotask();
    flushSync();
    expect(target.textContent).not.toContain('Name ann');
    expect(target.textContent).toContain('Name cid');
  });

  it('re-reads the list and says so when the request was already answered or withdrawn', async () => {
    api.list.mockResolvedValueOnce([row('ann')]).mockResolvedValueOnce([]);
    api.refuse.mockRejectedValue(new ApiRefusalError(404, null, 'gone'));
    const target = await render();
    buttonOf(target, m.follow_requests_refuse()).click();
    await flushMacrotask();
    flushSync();
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(target.textContent).toContain(m.follow_requests_gone());
    expect(target.textContent).toContain(m.follow_requests_empty());
  });

  it('pages past the first 100 requests with "Voir plus", until the last page', async () => {
    const page = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...row('p' + (from + i)), cursor: 'c' + (from + i) }));
    api.list.mockResolvedValueOnce(page(0, 100)).mockResolvedValueOnce(page(100, 30));
    const target = await render();
    expect(target.querySelectorAll('li')).toHaveLength(100);
    (target.querySelector('[data-follow-requests-more]') as HTMLButtonElement).click();
    await flushMacrotask();
    flushSync();
    expect(api.list).toHaveBeenLastCalledWith('c99');
    expect(target.querySelectorAll('li')).toHaveLength(130);
    // A short page is the last: the button goes.
    expect(target.querySelector('[data-follow-requests-more]')).toBeNull();
  });
});
