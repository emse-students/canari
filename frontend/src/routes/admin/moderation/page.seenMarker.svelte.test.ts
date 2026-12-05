// @vitest-environment happy-dom
/**
 * THE REPORTS PAGE MARKS WHAT IT DREW, ONCE (owner, 2026-12-01) - with the REAL store, only the
 * network mocked. The page's effect once followed the store's unseen counts, so each answer made it
 * send again and a moderator with an unseen report the page never draws (or one filed while the page
 * was open) looped on POST forever. Pinned: ONE marking per drawn set, however often the counts are
 * answered afterwards.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { ContentReport } from '$lib/moderation/api';

vi.mock('$app/state', () => ({
  page: { url: new URL('https://canari.test/admin/moderation'), params: {}, state: {} },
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
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => 'https://social.test' }));
const net = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  listReports: vi.fn(),
}));
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: net.apiFetch }));
vi.mock('$lib/moderation/api', async (orig) => ({
  ...(await orig<typeof import('$lib/moderation/api')>()),
  listReports: net.listReports,
}));
vi.mock('$lib/live/api', async (orig) => ({
  ...(await orig<typeof import('$lib/live/api')>()),
  fetchWithdrawnBroadcasters: vi.fn(async () => []),
}));

import Page from './+page.svelte';
import { loadAdminQueueCounts } from '$lib/admin/adminQueueCounts.svelte';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

function report(id: string, status: ContentReport['status']): ContentReport {
  return {
    id,
    reporterId: 'reporter',
    contentType: 'user',
    contentId: 'author',
    reason: 'spam',
    details: null,
    status,
    reviewedBy: null,
    reportedUserId: 'author',
    createdAt: '2026-12-01T10:00:00.000Z',
    contentPreview: 'Reported preview',
    postId: null,
    canMuteReporter: false,
    canMuteReportedUser: false,
  };
}

const posts = () =>
  net.apiFetch.mock.calls.filter(
    (c) => (c[1] as { method?: string } | undefined)?.method === 'POST'
  );

const mounted: (() => void)[] = [];
beforeEach(() => {
  net.apiFetch.mockReset();
  net.listReports.mockReset();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function settle() {
  for (let i = 0; i < 10; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

describe('the reports page marks what it drew', () => {
  it('sends ONE marking per drawn set, however often the unseen counts are answered', async () => {
    // Two unseen reports on the server, ONE of them drawn (the other is filed after the page's read,
    // or is a pending one the page does not draw): the unseen count can never reach zero here.
    const stillUnseen = { counts: { moderation: 2 }, unseen: { moderation: 1 } };
    net.apiFetch.mockImplementation(async (_url: string, init?: { method?: string }) =>
      init?.method === 'POST'
        ? json({ marked: 1, ...stillUnseen })
        : json({ counts: { moderation: 2 }, unseen: { moderation: 2 } })
    );
    net.listReports.mockResolvedValue([report('r1', 'pending'), report('r2', 'reviewed')]);
    const app = mount(Page, { target: document.body });
    mounted.push(() => unmount(app));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    await settle();
    expect(JSON.parse((posts()[0][1] as { body: string }).body)).toEqual({ ids: ['r1'] });
    // The counts are answered again and again (frames, foregrounds): nothing more is sent.
    for (let i = 0; i < 3; i++) await loadAdminQueueCounts();
    await settle();
    expect(posts()).toHaveLength(1);
  });
});
