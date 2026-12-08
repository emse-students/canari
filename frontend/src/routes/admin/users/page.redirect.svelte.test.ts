// @vitest-environment happy-dom
/** `/admin/users` only forwards to `/admin/people`, replacing the history entry and keeping the query. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/state', () => ({
  page: { url: new URL('https://canari.test/admin/users?q=ana') },
}));

import Page from './+page.svelte';
import { goto } from '$app/navigation';

describe('/admin/users redirect', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });
  it('goes to /admin/people with replace, query kept', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const app = mount(Page, { target: document.body });
    flushSync();
    expect(goto).toHaveBeenCalledWith(expect.stringContaining('/admin/people?q=ana'), {
      replaceState: true,
    });
    unmount(app);
  });
});
