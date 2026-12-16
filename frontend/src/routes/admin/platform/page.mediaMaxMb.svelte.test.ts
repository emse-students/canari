// @vitest-environment happy-dom
/**
 * THE UPLOAD CEILING IS ONE PLATFORM SETTING (owner, 2026-12-14): the admin page shows the value
 * core holds, and a save sends `mediaMaxMb` ALONE when it is the only field changed. Without the
 * field in the form, the ceiling could only be moved in code, which is what this setting replaced.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const goto = vi.hoisted(() => vi.fn());
const apiFetch = vi.hoisted(() => vi.fn());

vi.mock('$lib/stores/user', () => ({ isGlobalAdmin: () => true }));
vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/components/admin/LydiaContractPanel.svelte', () => ({ default: () => {} }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({ refreshAppVersionCheck: vi.fn() }));

import Page from './+page.svelte';

const CONFIG = {
  maintenanceEnabled: false,
  maintenanceMessage: null,
  minClientVersion: '1.2.7',
  paymentProvider: 'disabled',
  callsMode: 'audio',
  livesMode: 'off',
  pushMode: 'full',
  mediaMaxMb: 200,
  retentionReelDays: 365,
  retentionLiveReplayDays: 3,
  retentionChatReelDays: 30,
  retentionIdleFileDays: 90,
};

const mounted: (() => void)[] = [];

function route() {
  apiFetch.mockImplementation((url: string, init?: { method?: string; body?: string }) => {
    const json = (body: unknown) =>
      Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    if (url.endsWith('/retention-applied')) return json({ state: 'applied', refusal: null });
    if (url.endsWith('/announcement')) return json({ announcement: null });
    if (init?.method === 'PATCH') {
      return json({ ...CONFIG, ...(JSON.parse(init.body ?? '{}') as object) });
    }
    if (url === 'https://core.test/api/users/admin/platform') return json(CONFIG);
    return Promise.resolve(new Response('not routed', { status: 404 }));
  });
}

const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    flushSync();
    await tick();
  }
};

const patchBodies = () =>
  apiFetch.mock.calls
    .filter(([, init]) => (init as { method?: string } | undefined)?.method === 'PATCH')
    .map(([, init]) => JSON.parse((init as { body: string }).body) as Record<string, unknown>);

beforeEach(() => {
  apiFetch.mockReset();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('admin/platform - the upload ceiling', () => {
  it('shows the stored ceiling and saves a changed one alone', async () => {
    route();
    const app = mount(Page, { target: document.body });
    mounted.push(() => unmount(app));
    await settle();

    const input = document.querySelector<HTMLInputElement>('#media-max-mb')!;
    expect(input.value).toBe('200');
    expect(input.min).toBe('10');
    expect(input.max).toBe('1000');

    input.value = '300';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();

    expect(patchBodies()).toEqual([{ mediaMaxMb: 300 }]);
  });
});
