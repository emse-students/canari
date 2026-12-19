// @vitest-environment happy-dom
/**
 * "VOIR EN TANT QUE": read-only and no trace (owner, 2026-12-19). A reader who is not a platform
 * admin is sent away and nothing is fetched; the page only ever GETs; no log line names the member.
 */
import { it, expect, afterEach, vi } from 'vitest';
import { mount, unmount, tick } from 'svelte';

const goto = vi.hoisted(() => vi.fn());
const roles = vi.hoisted(() => ({ global: true }));
const logs = vi.hoisted(() => [] as string[]);
const MEMBER = 'member-secret-id-42';

vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$app/state', () => ({ page: { params: { id: 'member-secret-id-42' } } }));
vi.mock('$lib/stores/user', () => ({ isGlobalAdmin: () => roles.global }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => 'https://social.test' }));
vi.mock('$lib/utils/Log', () => ({
  Log: {
    d: (...a: unknown[]) => logs.push(a.map(String).join(' ')),
    w: (...a: unknown[]) => logs.push(a.map(String).join(' ')),
    e: (...a: unknown[]) => logs.push(a.map(String).join(' ')),
  },
}));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          posts: [
            {
              id: 'p1',
              markdown: 'Hello campus',
              authorFirstName: 'Ada',
              authorLastName: 'L',
              media: [],
              publishedAt: '2026-12-01T10:00:00.000Z',
              createdAt: '2026-12-01T10:00:00.000Z',
              viewAsReasons: ['shared_space'],
            },
          ],
        }),
        { status: 200 }
      )
  ),
}));

import Page from './+page.svelte';
import { apiFetch } from '$lib/utils/apiFetch';

let cmp: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (cmp) void unmount(cmp);
  cmp = null;
  document.body.innerHTML = '';
  vi.clearAllMocks();
  logs.length = 0;
  roles.global = true;
});

const flush = async () => {
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
  }
};

it('a non-admin is sent away and nothing is fetched', async () => {
  roles.global = false;
  cmp = mount(Page, { target: document.body });
  await flush();
  expect(goto).toHaveBeenCalled();
  expect(apiFetch).not.toHaveBeenCalled();
});

it('reads the feed with one GET, shows the reasons and no action control, and logs no member id', async () => {
  cmp = mount(Page, { target: document.body });
  await flush();
  expect(apiFetch).toHaveBeenCalledTimes(1);
  const url = (apiFetch as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0] as string;
  expect(url).toContain('/api/posts/admin/view-as?');
  expect(url).toContain('asUserId=' + MEMBER);
  expect(
    (apiFetch as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][1]
  ).toBeUndefined();
  expect(document.querySelectorAll('[data-testid="admin-viewas-post"]').length).toBe(1);
  expect(document.body.textContent).toContain('Hello campus');
  expect(document.querySelector('[data-testid="admin-viewas-reasons"]')?.textContent).toBeTruthy();
  // Read-only: the only buttons are the feed tabs.
  expect(document.querySelectorAll('textarea, input').length).toBe(0);
  expect(logs.length).toBeGreaterThan(0);
  for (const line of logs) expect(line).not.toContain(MEMBER);
});
