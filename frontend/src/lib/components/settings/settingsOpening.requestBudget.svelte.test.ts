// @vitest-environment happy-dom
/**
 * THE SETTINGS SECTIONS THAT LIST PEOPLE, opened, counted the way the host in front of Canari counts: the distinct
 * non-static last path segments asked for (`utils/crawlBudget.ts`). Each section is its own page
 * (`/settings/<section>`), so the opening of ONE section is the budget; a section that reads a row
 * per item (a blocked person, a reduced bell) would cost one address per item.
 *
 * The REAL sections (blocked people, reduced bells) are mounted over a counting `fetch`/`apiFetch`; the answers are lists of 60 rows
 * where a list is asked for.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { distinctDynamicSegments, OPENING_CEILING } from '$lib/utils/crawlBudget';

const requests = vi.hoisted(() => ({ list: [] as Array<{ method?: string; url: string }> }));

function answer(url: string): Response {
  const rows = Array.from({ length: 60 }, (_, i) => ({
    id: `row-${i}`,
    userId: `user-${i}`,
    targetId: `target-${i}`,
    kind: 'user',
    level: 'none',
  }));
  const body = /\/me\/(blocks|bells)$/.test(url) ? rows : {};
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string, init?: { method?: string }) => {
    requests.list.push({ method: init?.method, url: String(url) });
    return answer(String(url));
  }),
}));

// Avatars are `/api/users/...`, which the host does not count (`crawlBudget`): kept out of the rig.
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: async () => ({ kind: 'none' as const }),
  releaseUserAvatarDisplay: () => {},
}));

import SettingsBlockedSection from './SettingsBlockedSection.svelte';
import SettingsAccountBells from './SettingsAccountBells.svelte';

/**
 * The sections that READ per row of a list. The others (language, theme, backup, danger) ask the
 * server nothing on opening, or mount the encrypted-session machinery that no counting `fetch` models.
 */
const SECTION = {
  blocked: SettingsBlockedSection,
  notifications_reduced_bells: SettingsAccountBells,
} as const;

const handles: Array<ReturnType<typeof mount>> = [];
afterEach(() => {
  while (handles.length) unmount(handles.pop()!);
  document.body.innerHTML = '';
  requests.list = [];
});

describe('the settings sections - request budget', () => {
  for (const key of Object.keys(SECTION) as Array<keyof typeof SECTION>) {
    it(`${key} (60 rows) costs at most the ceiling`, async () => {
      const target = document.createElement('div');
      document.body.appendChild(target);
      handles.push(mount(SECTION[key], { target, props: {} }));
      flushSync();
      for (let i = 0; i < 5; i++) await tick();
      await new Promise((r) => setTimeout(r, 20));
      expect(requests.list.length).toBeGreaterThan(0);
      expect(distinctDynamicSegments(requests.list).length).toBeLessThanOrEqual(OPENING_CEILING);
    });
  }
});
