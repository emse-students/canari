// @vitest-environment happy-dom
/**
 * THE TAP ROUTE OF A SIBLING SITE. Pinned: a native build opens the site once on mount and replaces
 * its own history entry (a Back must never re-mount and mint again); the web shows a button and
 * opens only on its click; a refused target lands on the notifications list; a target that changes
 * under the mounted page opens the new one, once.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const state = vi.hoisted(() => ({ native: false }));
// Reactive, like SvelteKit's `page`: a change under the mounted page re-runs the effect.
const route = $state({
  params: { site: 'migallery' } as { site: string },
  url: new URL('http://localhost/ecosystem/migallery?dest=%2Fmes-photos'),
});
const goto = vi.hoisted(() => vi.fn(async () => undefined));
const openEcosystemSite = vi.hoisted(() => vi.fn());

vi.mock('$app/state', () => ({
  page: {
    get params() {
      return route.params;
    },
    get url() {
      return route.url;
    },
  },
}));
vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$lib/navigation/openEcosystemSite', () => ({ openEcosystemSite }));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => state.native }));

import Page from './+page.svelte';

let cmp: ReturnType<typeof mount> | null = null;

function render(): void {
  cmp = mount(Page, { target: document.body });
  flushSync();
}

beforeEach(() => {
  state.native = false;
  route.params = { site: 'migallery' };
  route.url = new URL('http://localhost/ecosystem/migallery?dest=%2Fmes-photos');
  goto.mockClear();
  openEcosystemSite.mockClear();
});
afterEach(() => {
  if (cmp) unmount(cmp);
  cmp = null;
  document.body.innerHTML = '';
});

describe('the /ecosystem/[site] tap route', () => {
  it('native: opens the site once on mount, then replaces its own history entry', () => {
    state.native = true;
    render();
    expect(openEcosystemSite).toHaveBeenCalledTimes(1);
    expect(openEcosystemSite).toHaveBeenCalledWith('migallery', '/mes-photos');
    // The entry is replaced by the notifications list: a Back never re-mounts this page.
    expect(goto).toHaveBeenCalledTimes(1);
    expect(goto).toHaveBeenCalledWith(expect.stringContaining('notifications'), {
      replaceState: true,
    });
  });

  it('native: a re-run with the same target does not open again', async () => {
    state.native = true;
    render();
    route.url = new URL('http://localhost/ecosystem/migallery?dest=%2Fmes-photos');
    await tick();
    expect(openEcosystemSite).toHaveBeenCalledTimes(1);
  });

  it('native: a target that changes under the mounted page opens the new one, once', async () => {
    state.native = true;
    render();
    route.params = { site: 'sky' };
    route.url = new URL('http://localhost/ecosystem/sky');
    await tick();
    expect(openEcosystemSite).toHaveBeenCalledTimes(2);
    expect(openEcosystemSite).toHaveBeenLastCalledWith('sky', '/');
  });

  it('web: shows the button and opens only on its click', () => {
    render();
    expect(openEcosystemSite).not.toHaveBeenCalled();
    expect(goto).not.toHaveBeenCalled();
    const button = document.body.querySelector('button');
    expect(button).not.toBeNull();
    button!.click();
    flushSync();
    expect(openEcosystemSite).toHaveBeenCalledTimes(1);
    expect(openEcosystemSite).toHaveBeenCalledWith('migallery', '/mes-photos');
  });

  it('a refused target opens nothing and lands on the notifications list', () => {
    route.url = new URL('http://localhost/ecosystem/migallery?dest=%2Fmes-photos%2Fconfirmer');
    render();
    expect(openEcosystemSite).not.toHaveBeenCalled();
    expect(document.body.querySelector('button')).toBeNull();
    expect(goto).toHaveBeenCalledWith(expect.stringContaining('notifications'), {
      replaceState: true,
    });
  });

  it('an unknown site is refused the same way, native or not', () => {
    state.native = true;
    route.params = { site: 'evil' };
    render();
    expect(openEcosystemSite).not.toHaveBeenCalled();
    expect(goto).toHaveBeenCalledTimes(1);
  });
});
