// @vitest-environment happy-dom
/**
 * THE SETTINGS HISTORY NAMES WHO MOVED WHAT, FROM WHAT TO WHAT (admin /admin/platform).
 *
 * Names are resolved like the administrator-rights journal (never a bare id), a null value reads as
 * a dash, the next page is appended, and a failed read says so rather than showing an empty list.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiFetch', () => api);

import { m } from '$lib/paraglide/messages';
import PlatformConfigJournal from './PlatformConfigJournal.svelte';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ROW = {
  id: 'r1',
  actorId: 'u-ana',
  field: 'pushMode',
  oldValue: 'full',
  newValue: 'wake',
  at: '2026-12-05T10:00:00.000000Z',
};

const mounted: (() => void)[] = [];
function render() {
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(PlatformConfigJournal, { target, props: { revision: 1 } });
  mounted.push(() => unmount(instance));
  return target;
}

beforeEach(() => {
  api.apiFetch.mockReset();
});
afterEach(() => {
  mounted.splice(0).forEach((fn) => fn());
  document.body.innerHTML = '';
});

describe('PlatformConfigJournal', () => {
  it('lists who, which field, from, to, with the actor named', async () => {
    api.apiFetch.mockImplementation(async (url: string) =>
      url.includes('/admin/people/names')
        ? json([{ id: 'u-ana', displayName: 'Ana Dupont' }])
        : json({
            rows: [ROW, { ...ROW, id: 'r2', actorId: '[deleted]', oldValue: null }],
            next: null,
          })
    );
    const target = render();
    await vi.waitFor(() =>
      expect(target.querySelectorAll('[data-testid="platform-config-journal-row"]')).toHaveLength(2)
    );
    await vi.waitFor(() => expect(target.textContent).toContain('Ana Dupont'));
    const text = target.textContent!;
    // Plain words: the setting's own label and the picker's option labels, never `pushMode`.
    expect(text).not.toContain('pushMode');
    expect(text).toContain(m.admin_platform_retired_push_mode_label());
    expect(text).toContain(m.admin_platform_push_mode_full());
    expect(text).toContain(m.admin_platform_push_mode_wake());
    // An erased actor and an empty old value never show as an id or as the word "null".
    expect(text).not.toContain('[deleted]');
    expect(text).not.toContain('null');
    // Names are asked for the actors on screen only, never by loading every account.
    const asked = api.apiFetch.mock.calls.filter(([u]) => u.includes('/admin/people/names'));
    expect(asked).toHaveLength(1);
    expect(JSON.parse(asked[0][1].body).ids).toEqual(['u-ana']);
    expect(api.apiFetch.mock.calls.some(([u]) => u.includes('/admin/list'))).toBe(false);
  });

  it('appends the next page on "show more"', async () => {
    api.apiFetch.mockImplementation(async (url: string) => {
      if (url.includes('/admin/people/names')) return json([]);
      return url.includes('cursor=c1')
        ? json({ rows: [{ ...ROW, id: 'r2' }], next: null })
        : json({ rows: [ROW], next: 'c1' });
    });
    const target = render();
    await vi.waitFor(() => expect(target.querySelector('button')).not.toBeNull());
    target.querySelector('button')!.click();
    await vi.waitFor(() =>
      expect(target.querySelectorAll('[data-testid="platform-config-journal-row"]')).toHaveLength(2)
    );
  });

  it('says so when the journal cannot be read', async () => {
    api.apiFetch.mockImplementation(async () => json({}, 500));
    const target = render();
    await vi.waitFor(() =>
      expect(target.querySelector('[data-testid="platform-config-journal-error"]')).not.toBeNull()
    );
    expect(target.querySelectorAll('[data-testid="platform-config-journal-row"]')).toHaveLength(0);
  });
});
