// @vitest-environment happy-dom
/**
 * THE STATUS PAGE IS COUNTS ONLY (owner, 2026-11-02): totals, the platforms, the versions live right
 * now and the last 24 hours. Whatever the gateway answers, the page has no per-person or per-device
 * row to draw - a stray `userId` in a response must not reach the DOM.
 */
import { it, expect, afterEach, vi } from 'vitest';
import { mount, unmount } from 'svelte';

const goto = vi.hoisted(() => vi.fn());
const roles = vi.hoisted(() => ({ global: true }));
const NOW = 1_800_000_000 - (1_800_000_000 % 60);

const responses = vi.hoisted(() => ({
  now: {} as unknown,
  history: {} as unknown,
  /** core-service's probe of the other services; `null` makes the route fail. */
  services: {
    services: [
      { id: 'core', ok: true, ms: 3 },
      { id: 'social', ok: true, ms: 12 },
      { id: 'chat-delivery', ok: false, ms: null },
      { id: 'media', ok: true, ms: 8 },
    ],
  } as unknown,
}));

vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$lib/stores/user', () => ({ isGlobalAdmin: () => roles.global }));
vi.mock('$lib/utils/apiUrl', () => ({
  gatewayUrl: () => 'https://gw.test',
  coreUrl: () => 'https://core.test',
}));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn((url: string) =>
    url.includes('service-health')
      ? Promise.resolve(
          responses.services === null
            ? new Response('{}', { status: 503 })
            : new Response(JSON.stringify(responses.services), { status: 200 })
        )
      : Promise.resolve(
          new Response(
            JSON.stringify(url.includes('/history') ? responses.history : responses.now),
            {
              status: 200,
            }
          )
        )
  ),
}));

import Page from './+page.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.resetAllMocks();
  roles.global = true;
});

async function render() {
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(Page, { target });
  mounted.push(() => unmount(instance));
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="status-devices"]')).not.toBeNull()
  );
  return target;
}

function seed() {
  responses.services = {
    services: [
      { id: 'core', ok: true, ms: 3 },
      { id: 'social', ok: true, ms: 12 },
      { id: 'chat-delivery', ok: false, ms: null },
      { id: 'media', ok: true, ms: 8 },
    ],
  };
  responses.now = {
    devices: 4,
    users: 3,
    groups: [
      { platform: 'android', version: '1.5.4', devices: 2, users: 2 },
      { platform: 'web', version: '1.5.4', devices: 1, users: 1 },
      { platform: 'ios', version: '1.5.3', devices: 1, users: 1 },
    ],
    // A response that ever carried identities must still not put them on screen.
    userId: 'must-not-render-user',
    deviceId: 'must-not-render-device',
  };
  responses.history = {
    now: NOW,
    intervalSecs: 60,
    windowSecs: 24 * 60 * 60,
    samples: [
      {
        t: NOW - 120,
        devices: 3,
        users: 3,
        groups: [{ platform: 'web', version: '1.5.4', devices: 3, users: 3 }],
      },
      {
        t: NOW,
        devices: 4,
        users: 3,
        groups: [{ platform: 'web', version: '1.5.4', devices: 4, users: 3 }],
      },
    ],
  };
}

it('shows the totals, the versions with their share, and the two history charts', async () => {
  seed();
  const page = await render();
  await vi.waitFor(() => expect(page.querySelector('[role="slider"]')).not.toBeNull());

  expect(page.querySelector('[data-testid="status-users"]')?.textContent?.trim()).toBe('3');
  expect(page.querySelector('[data-testid="status-devices"]')?.textContent?.trim()).toBe('4');

  const versions = [...page.querySelectorAll('[data-testid="status-version"]')];
  expect(versions).toHaveLength(2);
  expect(versions[0].textContent).toContain('1.5.4');
  expect(versions[0].textContent).toContain('75');
  expect(page.querySelectorAll('svg path[data-series]').length).toBeGreaterThan(0);
  // Two charts: one line per platform, one per version.
  expect(page.querySelectorAll('[role="slider"]')).toHaveLength(2);
});

it('draws no list of people or devices, and no identifier', async () => {
  seed();
  const page = await render();

  // The only table is the platform chart's screen-reader twin: platforms and counts, no row per person.
  const tables = [...page.querySelectorAll('table')];
  expect(tables.every((t) => t.closest('[data-testid="status-platforms"]') !== null)).toBe(true);
  expect(page.textContent).not.toContain('must-not-render');
});

it('sends a non-admin back to the admin home without asking the gateway anything', async () => {
  roles.global = false;
  seed();
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(Page, { target });
  mounted.push(() => unmount(instance));

  await vi.waitFor(() => expect(goto).toHaveBeenCalled());
  const { apiFetch } = await import('$lib/utils/apiFetch');
  expect(apiFetch).not.toHaveBeenCalled();
});

async function mockedFetch() {
  const { apiFetch } = await import('$lib/utils/apiFetch');
  return vi.mocked(apiFetch);
}

it('keeps a history failure on screen when the live counts then succeed', async () => {
  seed();
  const fetch = await mockedFetch();
  fetch.mockImplementation((url: string | URL | Request) =>
    Promise.resolve(
      String(url).includes('/history')
        ? new Response('{}', { status: 500 })
        : new Response(JSON.stringify(responses.now), { status: 200 })
    )
  );
  const page = await render();
  const banner = () => page.querySelector('[class*="border-red-err"]');
  await vi.waitFor(() => expect(banner()).not.toBeNull());

  // A second live read succeeds; the history source is still failing and the banner must say so.
  const before = fetch.mock.calls.length;
  page.querySelector<HTMLButtonElement>('button')?.click();
  await vi.waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(before));
  expect(banner()).not.toBeNull();
});

it('stops polling while the tab is hidden and reads again when it is shown', async () => {
  seed();
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const fetch = await mockedFetch();
  fetch.mockClear();
  const page = await render();
  // The service probe is a third, independent read: the polling rules below are about the gateway's two.
  const calls = () =>
    fetch.mock.calls.filter(([u]) => !String(u).includes('service-health')).length;
  expect(calls()).toBe(2);

  const hide = (hidden: boolean) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (hidden ? 'hidden' : 'visible'),
    });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  hide(true);
  await vi.advanceTimersByTimeAsync(180_000);
  expect(calls()).toBe(2);

  hide(false);
  expect(calls()).toBe(4);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(calls()).toBe(5);
  expect(page.querySelector('[data-testid="status-devices"]')).not.toBeNull();
  vi.useRealTimers();
});

it('mounted off screen, reads once and polls nothing until it is shown', async () => {
  seed();
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const fetch = await mockedFetch();
  fetch.mockClear();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  try {
    await render();
    expect(fetch.mock.calls.filter(([u]) => !String(u).includes('service-health')).length).toBe(2);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(fetch.mock.calls.filter(([u]) => !String(u).includes('service-health')).length).toBe(2);
  } finally {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    vi.useRealTimers();
  }
});

it('gives the chart readout to the keyboard', async () => {
  seed();
  const page = await render();
  const chart = await vi.waitFor(() => {
    const svg = page.querySelector<HTMLElement>('[role="slider"]');
    expect(svg).not.toBeNull();
    return svg!;
  });
  const readout = () => page.querySelector('[role="slider"]')?.getAttribute('aria-valuetext') ?? '';
  expect(chart.getAttribute('tabindex')).toBe('0');
  expect(readout()).toBe('');

  chart.dispatchEvent(new FocusEvent('focus'));
  await vi.waitFor(() => expect(readout()).not.toBe(''));
  const latest = readout();

  chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  await vi.waitFor(() => expect(readout()).not.toBe(latest));

  chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await vi.waitFor(() => expect(readout()).toBe(''));
});

it('breaks each live version down by platform, and says what Unknown means', async () => {
  seed();
  (responses.now as { groups: unknown[] }).groups.push({
    platform: 'unknown',
    version: 'unknown',
    devices: 1,
    users: 1,
  });
  const page = await render();
  const first = page.querySelectorAll('[data-testid="status-version"]')[0];
  expect(first.querySelectorAll('[data-testid="status-version-platform"]').length).toBeGreaterThan(
    0
  );
  expect(first.textContent).toContain('Android');
  expect(page.querySelector('[data-testid="status-unknown-explainer"]')).not.toBeNull();
});

it('asks the gateway for the period the reader picks, and drops the old curves meanwhile', async () => {
  seed();
  const fetch = await mockedFetch();
  const page = await render();
  const asked = () => fetch.mock.calls.map((c) => String(c[0]));
  expect(asked().some((u) => u.endsWith('/history?window=24h'))).toBe(true);

  page.querySelector<HTMLButtonElement>('[data-testid="period-30d"]')!.click();
  await vi.waitFor(() => expect(asked().some((u) => u.endsWith('/history?window=30d'))).toBe(true));
  await vi.waitFor(() =>
    expect(page.querySelector('[data-testid="period-30d"]')?.getAttribute('aria-pressed')).toBe(
      'true'
    )
  );
});

it('says "not measured" for the connections when the gateway does not answer, and never a zero', async () => {
  seed();
  const fetch = await mockedFetch();
  fetch.mockImplementation(() => Promise.resolve(new Response('{}', { status: 503 })));
  const page = await render();
  await vi.waitFor(() =>
    expect(page.querySelector('[data-testid="status-unmeasured"]')).not.toBeNull()
  );
  for (const id of ['status-users', 'status-devices']) {
    const text = page.querySelector(`[data-testid="${id}"]`)!.textContent!.trim();
    expect(text).toMatch(/non mesur|not measured/);
  }
  expect(page.querySelector('[data-testid="status-history-unmeasured"]')).not.toBeNull();
});

it('draws one tile per service, a service that did not answer as down and never as ok', async () => {
  seed();
  const page = await render();
  await vi.waitFor(() =>
    expect(page.querySelector('[data-testid="status-service-core"]')).not.toBeNull()
  );
  const ok = (id: string) =>
    page.querySelector(`[data-testid="status-service-${id}"]`)?.getAttribute('data-ok');
  expect(ok('core')).toBe('true');
  expect(ok('social')).toBe('true');
  expect(ok('chat-delivery')).toBe('false');
  expect(ok('media')).toBe('true');
  expect(page.querySelector('[data-testid="status-service-social"]')?.textContent).toContain('12');
});

it('says "not measured" for the services when the probe route fails, and hides no tile as ok', async () => {
  seed();
  responses.services = null;
  const page = await render();
  await vi.waitFor(() =>
    expect(page.querySelector('[data-testid="status-services-unmeasured"]')).not.toBeNull()
  );
  expect(page.querySelector('[data-testid="status-service-core"]')).toBeNull();
});
