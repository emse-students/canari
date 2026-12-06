// @vitest-environment happy-dom
/**
 * THE REASON DIALOG OF A HIDE AND A DELETE, AS THE PAGE WIRES IT (decision 14): a refused act keeps
 * the dialog open with the refusal INSIDE it, an act that landed closes it before the report is
 * reviewed (a failing review can never offer a second confirm), a delete answered 404 is an answer
 * and counts as done, and "delete and mute" carries the reason to the mute, remembers a mute that
 * landed and never mutes twice.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { ModerationApiError } from '$lib/moderation/api';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import type { ContentReport } from '$lib/moderation/api';
import type { HiddenPost } from '$lib/posts/api';

const tabQuery = vi.hoisted(() => ({ tab: 'reports' }));
vi.mock('$app/state', () => ({
  page: {
    get url() {
      return new URL(`https://canari.test/admin/moderation?tab=${tabQuery.tab}`);
    },
    params: {},
    state: {},
  },
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$lib/stores/auth', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/auth')>()),
  getToken: () => Promise.resolve('token'),
}));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  isGlobalAdmin: () => true,
}));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => id,
  resolveUserDisplayName: (id: string) => Promise.resolve(id),
}));
vi.mock('$lib/components/shared/Avatar.svelte', () => ({ default: () => {} }));
vi.mock('$lib/live/api', async (orig) => ({
  ...(await orig<typeof import('$lib/live/api')>()),
  fetchWithdrawnBroadcasters: () => Promise.resolve([]),
}));
vi.mock('$lib/admin/adminQueueCounts.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/admin/adminQueueCounts.svelte')>()),
  loadAdminQueueCounts: vi.fn(() => Promise.resolve()),
  markQueueSeen: vi.fn(),
}));
const api = vi.hoisted(() => ({
  listReports: vi.fn(),
  reviewReport: vi.fn(),
  muteUser: vi.fn(),
  listHiddenPosts: vi.fn(),
  hidePost: vi.fn(),
  deletePost: vi.fn(),
  deleteReportedComment: vi.fn(),
}));
vi.mock('$lib/moderation/api', async (orig) => ({
  ...(await orig<typeof import('$lib/moderation/api')>()),
  listReports: api.listReports,
  reviewReport: api.reviewReport,
  muteUser: api.muteUser,
  deleteReportedComment: api.deleteReportedComment,
}));
vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  listHiddenPosts: api.listHiddenPosts,
  hidePost: api.hidePost,
  deletePost: api.deletePost,
}));

import Page from './+page.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

// The reason dialog's outro plays when a test ends with it open.
afterAll(adoptTransitionAnimations());

const report = (): ContentReport => ({
  id: 'rep-1',
  reporterId: 'reporter',
  contentType: 'post',
  contentId: 'post-1',
  reason: 'spam',
  details: null,
  status: 'pending',
  reviewedBy: null,
  reportedUserId: 'author-1',
  createdAt: '2026-12-01T10:00:00.000Z',
  contentPreview: 'A reported post body',
  postId: null,
  canMuteReporter: false,
  canMuteReportedUser: false,
});

const hiddenPost = (): HiddenPost => ({
  id: 'post-1',
  authorId: 'author-1',
  associationId: null,
  markdown: 'A hidden post body',
  createdAt: '2026-11-18T10:00:00.000Z',
  pendingReportCount: 0,
  canMuteAuthor: true,
});

const mounted: (() => void)[] = [];
beforeEach(() => {
  for (const spy of ['debug', 'info', 'warn', 'log'] as const) {
    vi.spyOn(console, spy).mockImplementation(() => {});
  }
  for (const fn of Object.values(api)) fn.mockReset();
  api.listReports.mockResolvedValue([report()]);
  api.listHiddenPosts.mockResolvedValue([hiddenPost()]);
  api.reviewReport.mockResolvedValue({ ...report(), status: 'reviewed' });
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function settle() {
  for (let i = 0; i < 8; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

async function open(tab: 'reports' | 'hidden', marker: string) {
  tabQuery.tab = tab;
  const app = mount(Page, { target: document.body });
  mounted.push(() => unmount(app));
  await vi.waitFor(() => expect(document.body.textContent).toContain(marker));
  await settle();
}

const button = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
const dialog = () => document.querySelector('[data-act-reason-dialog]');
const confirm = async () => {
  await settle();
  document.querySelector<HTMLButtonElement>('[data-act-reason-confirm]')!.click();
  await settle();
};

describe('the reason dialog of a hide', () => {
  it('a refused hide keeps the dialog open with the refusal inside it', async () => {
    api.hidePost.mockRejectedValue(
      new ModerationApiError(403, 'MODERATION_OUT_OF_SCOPE', 'moderation 403')
    );
    await open('reports', 'A reported post body');
    button(m.moderation_masquer_post())!.click();
    await confirm();
    expect(dialog()).not.toBeNull();
    expect(dialog()!.querySelector('[role="alert"]')?.textContent?.trim()).not.toBe('');
    expect(api.reviewReport).not.toHaveBeenCalled();
  });

  it('a hide that landed closes the dialog BEFORE the review is answered, and hides exactly once', async () => {
    api.hidePost.mockResolvedValue({ ok: true });
    // The review stays pending: only an order that closes the dialog first passes.
    let answerReview: (r: unknown) => void = () => {};
    api.reviewReport.mockReturnValue(new Promise((resolve) => (answerReview = resolve)));
    await open('reports', 'A reported post body');
    button(m.moderation_masquer_post())!.click();
    await confirm();
    expect(api.reviewReport).toHaveBeenCalled();
    expect(dialog()).toBeNull();
    answerReview({ ...report(), status: 'reviewed' });
    await settle();
    expect(api.hidePost).toHaveBeenCalledTimes(1);
    expect(api.hidePost).toHaveBeenCalledWith('post-1', undefined);
  });

  it('a hide answered 404 stays an error: only a delete takes "already gone" as done', async () => {
    api.hidePost.mockRejectedValue(new ApiRefusalError(404, null, 'gone'));
    await open('reports', 'A reported post body');
    button(m.moderation_masquer_post())!.click();
    await confirm();
    expect(dialog()).not.toBeNull();
    expect(dialog()!.querySelector('[role="alert"]')?.textContent?.trim()).not.toBe('');
    expect(api.reviewReport).not.toHaveBeenCalled();
  });
});

describe('the reason dialog of a delete from the hidden tab', () => {
  const rowDelete = () => button(m.common_delete_button())!;

  it('a refused delete keeps the dialog open with the refusal inside it', async () => {
    api.deletePost.mockRejectedValue(
      new ModerationApiError(403, 'MODERATION_OUT_OF_SCOPE', 'moderation 403')
    );
    await open('hidden', 'A hidden post body');
    rowDelete().click();
    await confirm();
    expect(dialog()).not.toBeNull();
    expect(dialog()!.querySelector('[role="alert"]')?.textContent?.trim()).not.toBe('');
    expect(document.body.textContent).toContain('A hidden post body');
  });

  it('a delete answered 404 is an answer: the post leaves the list and the dialog closes', async () => {
    api.deletePost.mockRejectedValue(new ApiRefusalError(404, null, 'gone'));
    await open('hidden', 'A hidden post body');
    rowDelete().click();
    await confirm();
    expect(dialog()).toBeNull();
    expect(document.body.textContent).not.toContain('A hidden post body');
  });

  it('a 404 from the edge is no answer from the app: the delete stays an error', async () => {
    api.deletePost.mockRejectedValue(
      new ApiRefusalError(404, null, 'edge page', { origin: 'edge' })
    );
    await open('hidden', 'A hidden post body');
    rowDelete().click();
    await confirm();
    expect(dialog()).not.toBeNull();
    expect(document.body.textContent).toContain('A hidden post body');
  });

  it('delete and mute: the mute carries the reason, a landed mute is not repeated on retry, and the dialog says it was applied', async () => {
    api.muteUser.mockResolvedValue({});
    api.deletePost.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    api.deletePost.mockResolvedValueOnce({ ok: true });
    await open('hidden', 'A hidden post body');
    button(m.moderation_supprimer_muter())!.click();
    await settle();
    // Choose a code and type words in the dialog.
    button(m.post_spam())!.click();
    await settle();
    const field = dialog()!.querySelector('textarea')!;
    field.value = 'ads';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    await confirm();
    expect(api.muteUser).toHaveBeenCalledTimes(1);
    expect(api.muteUser).toHaveBeenCalledWith('author-1', 'ads', 'spam');
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toContain(
      m.moderation_act_reason_mute_applied()
    );
    await confirm();
    expect(api.muteUser).toHaveBeenCalledTimes(1);
    expect(api.deletePost).toHaveBeenCalledTimes(2);
    expect(api.deletePost).toHaveBeenLastCalledWith('post-1', { reason: 'spam', note: 'ads' });
    expect(dialog()).toBeNull();
  });
});

describe('the reason dialog of a comment delete', () => {
  const commentReport = (): ContentReport => ({
    ...report(),
    contentType: 'comment',
    contentId: 'comment-1',
    postId: 'post-1',
    contentPreview: 'A reported comment body',
  });

  it('a 404 from the edge is no answer from the app: the dialog stays with its error', async () => {
    api.listReports.mockResolvedValue([commentReport()]);
    api.deleteReportedComment.mockRejectedValue(
      new ApiRefusalError(404, null, 'edge page', { origin: 'edge' })
    );
    await open('reports', 'A reported comment body');
    button(m.moderation_supprimer_commentaire())!.click();
    await confirm();
    expect(dialog()).not.toBeNull();
    expect(dialog()!.querySelector('[role="alert"]')?.textContent?.trim()).not.toBe('');
    expect(api.reviewReport).not.toHaveBeenCalled();
  });

  it("the app's own 404 means the comment is already gone: the dialog closes and the report is reviewed", async () => {
    api.listReports.mockResolvedValue([commentReport()]);
    api.deleteReportedComment.mockRejectedValue(new ApiRefusalError(404, null, 'gone'));
    await open('reports', 'A reported comment body');
    button(m.moderation_supprimer_commentaire())!.click();
    await confirm();
    expect(dialog()).toBeNull();
    expect(api.reviewReport).toHaveBeenCalled();
  });
});
