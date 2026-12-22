// @vitest-environment happy-dom
/**
 * A PAGE THAT CRASHES IS CAUGHT BY SVELTEKIT'S BOUNDARY, SO THE REPORT AND THE SCREEN ARE THE APP'S
 * ONLY SAY IN IT (#2613, SvelteKit 3).
 *
 * Kit 3's root (`kit/src/runtime/components/root.svelte`, mounted here for real) wraps every route
 * node in a `<svelte:boundary>` armed with the root `+error.svelte` (the REAL one here), inside the
 * layout's `children` - so the boundary the root layout used to hold never saw a crash. Kit mounts
 * that root with `transformError`, which runs the error through the client `handleError` hook and
 * writes the result to `page` before the error page draws (`client.js`, `initialize` and
 * `handle_error`); `kitTransformError` below is that seam, reduced to what the hook and the page read.
 *
 * What this cannot see: Kit's own navigation, which is what resets a failed boundary after Retry
 * (`resetters`, drained once the next navigation settles) - `goto` is a mock here. That half was
 * read on the static build: a page that threw once came back on Retry.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Root from '../../node_modules/@sveltejs/kit/src/runtime/components/root.svelte';
import ErrorPage from './+error.svelte';
import KitLayoutStub from '../test/stubs/KitLayoutStub.svelte';
import ThrowingPageStub from '../test/stubs/ThrowingPageStub.svelte';
import { handleClientError } from '$lib/navigation/handleClientError';
import { recordChunkFailure, resetChunkFailure } from '$lib/utils/chunkTransport';
import { m } from '$lib/paraglide/messages';
import { flushMacrotask } from '../test/flush';

const state = vi.hoisted(() => ({
  page: {
    status: 200,
    error: null as { status: number; message: string } | null,
    url: new URL('https://canari.test/posts/p-1?tab=comments'),
    route: { id: '/posts/[postId]' as string | null },
    params: { postId: 'p-1' },
    data: {},
    form: null,
    state: {},
  },
}));
vi.mock('$app/state', () => state);

const nav = vi.hoisted(() => ({
  goto: vi.fn(async (_href: string, _opts?: unknown) => {}),
  afterNavigate: vi.fn(),
}));
vi.mock('$app/navigation', () => nav);

/** The route table, reduced to the two routes these tests open. */
const ROUTES: Record<string, string> = {
  '/posts/p-1': '/posts/[postId]',
  '/calendar': '/calendar',
};
vi.mock('$app/paths', () => ({
  resolve: (path: string) => (path.startsWith('/') ? path : `/${path}`),
  match: async (url: URL) =>
    ROUTES[url.pathname] ? { id: ROUTES[url.pathname], params: {} } : null,
}));

/**
 * Kit's `transformError` + `handle_error` for a throw nobody named (`kind: 'unknown'`), with the
 * event Kit 3.1.0 really builds before the first navigation: the right `url`, and `route.id` NULL.
 */
async function kitTransformError(error: unknown) {
  const { page } = state;
  const event = { params: {}, route: { id: null }, url: page.url };
  const hooked = await handleClientError({ kind: 'unknown', error, event } as never);
  const appError = { status: 500, message: 'Internal Error', ...hooked };
  page.status = appError.status;
  page.error = appError;
  return appError;
}

const mounted: (() => void)[] = [];
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  nav.goto.mockClear();
  state.page.status = 200;
  state.page.error = null;
  vi.restoreAllMocks();
});

async function crashAPage(): Promise<HTMLElement> {
  // Kit's `RenderNode` and `Props` are `$state` classes in a `.svelte.js` module this suite does not
  // compile from `node_modules`; Root reads only these fields, once, so plain objects stand in.
  // Since Kit 3.5.3 Root arms a boundary only on a `guarded` node, which the real class sets from
  // `!!error` (`props.svelte.js`): the layout has no error page of its own, the page node has one.
  const tree = {
    component: KitLayoutStub,
    error: undefined,
    guarded: false,
    data: {},
    child: {
      component: ThrowingPageStub,
      error: ErrorPage,
      guarded: true,
      data: {},
      child: undefined,
    },
  };
  const resetters = new Set<() => void>();
  const props = {
    page: state.page,
    components: [],
    tree,
    form: undefined,
    error: undefined,
    onerror: (_e: unknown, reset: () => void) => resetters.add(reset),
  };
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Root, { target, props, transformError: kitTransformError } as never);
  mounted.push(() => void unmount(app));
  for (let i = 0; i < 4; i++) {
    await flushMacrotask();
    flushSync();
  }
  return target;
}

describe('a page that crashes under SvelteKit 3', () => {
  it('is reported ONCE, at error, naming the route id and not the URL', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await crashAPage();
    const lines = error.mock.calls.filter((c) => String(c[0]).includes('page crash'));
    expect(lines).toHaveLength(1);
    expect(lines[0][0]).toBe('[App] page crash on /posts/[postId]:');
    expect(String(lines[0][1])).toContain('page effect threw');
    expect(lines[0].join(' ')).not.toContain('p-1');
  });

  it('names WHERE it threw: the first frames of the stack ride on the line (iPhone 12, 1.8.0-alpha.7)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await crashAPage();
    const line = error.mock.calls.find((c) => String(c[0]).includes('page crash'))!;
    // The in-app log renders an Error as its name and message alone: the frames must be TEXT.
    expect(typeof line[1]).toBe('string');
    expect(String(line[1])).toMatch(/page effect threw \| \S/);
  });

  it('draws the error page inside the layout, with the Retry the layout used to offer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const target = await crashAPage();
    expect(target.querySelector('[data-testid="layout"]')).not.toBeNull();
    expect(target.querySelector('[data-testid="page"]')).toBeNull();
    expect(target.textContent).toContain(m.layout_error_boundary_message());
    const buttons = [...target.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual([
      m.common_retry_button(),
      m.error_back_home(),
    ]);
  });

  it('retries by navigating to the SAME address, loads re-run', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const target = await crashAPage();
    const retry = [...target.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === m.common_retry_button()
    )!;
    retry.click();
    expect(nav.goto).toHaveBeenCalledWith('/posts/p-1?tab=comments', {
      replace: true,
      refreshAll: true,
    });
  });

  it('never sends a crashed reader to /login - the way out is the home page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const target = await crashAPage();
    const home = [...target.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === m.error_back_home()
    )!;
    home.click();
    expect(nav.goto).toHaveBeenCalledWith('/posts', { replace: true });
    expect(nav.goto.mock.calls.some((c) => String(c[0]).includes('login'))).toBe(false);
  });
});

describe('the error page for an answer that is not a crash', () => {
  it('a 404 says so, offers no Retry, and its way out is the home page', async () => {
    state.page.status = 404;
    state.page.error = { status: 404, message: 'Not Found' };
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(ErrorPage, { target });
    mounted.push(() => void unmount(app));
    flushSync();
    expect(target.textContent).toContain('404');
    expect(target.textContent).toContain(m.error_not_found_message());
    // Kit's English status text is never printed raw under a localized button.
    expect(target.textContent).not.toContain('Not Found');
    const buttons = [...target.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual([m.error_back_home()]);
  });

  it('any other 4xx gets the generic localized line, never the raw message', () => {
    state.page.status = 403;
    state.page.error = { status: 403, message: 'Forbidden' };
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(ErrorPage, { target });
    mounted.push(() => void unmount(app));
    flushSync();
    expect(target.textContent).toContain(m.error_unexpected_message());
    expect(target.textContent).not.toContain('Forbidden');
  });
});

describe('handleClientError, the one report', () => {
  const event = (pathname: string, id: string | null) => ({
    route: { id },
    params: {},
    url: new URL(`https://canari.test${pathname}`),
  });

  it('a 4xx is a warning, and an address no route matches is named `?`', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await handleClientError({
      kind: 'framework',
      error: { status: 404, message: 'Not Found' },
      event: event('/nowhere', null),
    } as never);
    expect(error).not.toHaveBeenCalled();
    expect(warn.mock.calls[0][0]).toBe('[App] navigation error 404 on ?:');
  });

  it('a 5xx app error is a page crash, its route matched from the URL Kit hands over', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await handleClientError({
      kind: 'app',
      error: { status: 503, message: 'down' },
      event: event('/calendar', null),
    } as never);
    expect(error.mock.calls[0][0]).toBe('[App] page crash on /calendar:');
  });
});

describe('a route chunk that failed to load on the served build', () => {
  const URL_48 = 'https://canari.test/_app/immutable/nodes/48.abc.js';
  const same = () => Promise.resolve({ kind: 'same-build' });
  const fetchOf = (status: number) =>
    vi.fn(async () => new Response('', { status })) as unknown as typeof fetch;

  function quiet() {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    return vi.spyOn(console, 'error').mockImplementation(() => {});
  }

  /** The same seam Kit uses: hand the SAME error object to the hook, then draw the error page. */
  async function drawFor(reported: unknown) {
    await kitTransformError(reported);
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(ErrorPage, { target });
    mounted.push(() => void unmount(app));
    flushSync();
    for (let i = 0; i < 4; i++) await flushMacrotask();
  }

  function failImport(fetchFn: typeof fetch, verdict = same()) {
    const err = new TypeError(`Failed to fetch dynamically imported module: ${URL_48}`);
    recordChunkFailure(err, 'b1', fetchFn, verdict);
    return err;
  }

  afterEach(() => {
    resetChunkFailure();
    sessionStorage.clear();
  });

  it('is reported as a chunk failure, by identity, at WARN (not a page crash)', async () => {
    const error = quiet();
    const warn = vi.mocked(console.warn);
    await kitTransformError(failImport(fetchOf(200)));
    expect(
      warn.mock.calls.some((c) =>
        String(c[0]).includes('route chunk failed to load on /posts/[postId]')
      )
    ).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  it('retries once on its own when the chunk is served (transport), like the button does', async () => {
    quiet();
    await drawFor(failImport(fetchOf(200)));
    expect(nav.goto).toHaveBeenCalledTimes(1);
    expect(nav.goto).toHaveBeenCalledWith('/posts/p-1?tab=comments', {
      replace: true,
      refreshAll: true,
    });
  });

  it('does not retry a 404 chunk', async () => {
    quiet();
    await drawFor(failImport(fetchOf(404)));
    expect(nav.goto).not.toHaveBeenCalled();
  });

  it('does not retry when staleBuild owns the event (a deploy)', async () => {
    quiet();
    await drawFor(failImport(fetchOf(200), Promise.resolve({ kind: 'offer-reload' })));
    expect(nav.goto).not.toHaveBeenCalled();
  });

  it('a failed import elsewhere (a PDF export) then an unrelated render crash is neither labelled nor retried', async () => {
    const error = quiet();
    failImport(fetchOf(200));
    await drawFor(new Error('page effect threw'));
    expect(nav.goto).not.toHaveBeenCalled();
    expect(
      error.mock.calls.some((c) => String(c[0]).includes('page crash on /posts/[postId]'))
    ).toBe(true);
  });

  it('retries only once for the same build and chunk', async () => {
    quiet();
    await drawFor(failImport(fetchOf(200)));
    expect(nav.goto).toHaveBeenCalledTimes(1);
    await drawFor(failImport(fetchOf(200)));
    expect(nav.goto).toHaveBeenCalledTimes(1);
  });
});
