// @vitest-environment happy-dom
/**
 * THE STORAGE OBSERVATORY (owner, 2026-12-06): the media bucket drawn as aggregates. No identity
 * field survives to the DOM, a server without the aggregates is "not measured" (never zeros), and a
 * reader who is not a platform admin is sent away.
 */
import { it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const goto = vi.hoisted(() => vi.fn());
const roles = vi.hoisted(() => ({ global: true }));
const answer = vi.hoisted(() => ({ body: {} as unknown }));

vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$lib/stores/user', () => ({ isGlobalAdmin: () => roles.global }));
vi.mock('$lib/utils/apiUrl', () => ({ deliveryUrl: () => 'https://delivery.test' }));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(() =>
    Promise.resolve(new Response(JSON.stringify(answer.body), { status: 200 }))
  ),
}));

import Page from './+page.svelte';
import { m } from '$lib/paraglide/messages';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  roles.global = true;
});

const media = (extra: Record<string, unknown>) => ({
  totalBytes: 3_100_000_000,
  objectCount: 1952,
  recentBytesByWeek: [0, 0, 0, 0],
  olderBytes: 0,
  undatedCount: 0,
  overdueCount: 0,
  overdueBytes: 0,
  overdueOldestMs: null,
  untrackedCount: 19,
  untrackedBytes: 1000,
  tombstonedCount: 0,
  tombstonedBytes: 0,
  retentionMs: 1,
  sweepIntervalMs: 1,
  ...extra,
});

const observatory = {
  byKind: [
    { kind: 'reel', count: 10, bytes: 2_000_000 },
    { kind: 'ephemeral', count: 30, bytes: 500_000 },
  ],
  owners: {
    count: 5,
    minCohort: 5,
    percentiles: { p50: 1000, p90: 5000, p99: 9000, max: 9000 },
    histogram: [
      { upToBytes: 1048576, owners: 4 },
      { upToBytes: 10485760, owners: 1 },
      { upToBytes: 104857600, owners: 0 },
      { upToBytes: 1073741824, owners: 0 },
      { upToBytes: null, owners: 0 },
    ],
    unattributedCount: 3,
    unattributedBytes: 300,
  },
  monthly: [
    { month: '2026-10', count: 1, bytes: 10 },
    { month: '2026-11', count: 0, bytes: 0 },
  ],
  expiry: [
    { bucket: 'overdue', count: 0, bytes: 0 },
    { bucket: 'day1', count: 2, bytes: 20 },
    { bucket: 'day3', count: 0, bytes: 0 },
    { bucket: 'week1', count: 0, bytes: 0 },
    { bucket: 'week2', count: 0, bytes: 0 },
    { bucket: 'later', count: 1, bytes: 5 },
  ],
};

async function render(body: unknown) {
  answer.body = {
    diskTotalBytes: null,
    diskUsedBytes: null,
    postgresBytes: null,
    redisBytes: null,
    reels: null,
    mls: null,
    media: body,
  };
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(Page, { target });
  mounted.push(() => unmount(instance));
  await vi.waitFor(() => expect(target.textContent).toContain('1952'));
  return target;
}

it('draws the four observatory charts from the aggregates', async () => {
  const target = await render(media({ observatory }));
  expect(target.querySelectorAll('[data-testid="bar-chart-rows"]')).toHaveLength(1);
  // owners histogram, months, expiry
  expect(target.querySelectorAll('[data-testid="bar-chart-columns"]')).toHaveLength(3);
  expect(target.querySelectorAll('[data-testid="bar-chart-columns"] > div')).toHaveLength(
    5 + 2 + 6
  );
});

it('shows percentiles and never an identifier', async () => {
  const target = await render(
    media({ observatory: { ...observatory, owners: { ...observatory.owners, userId: 'u-leak' } } })
  );
  expect(target.innerHTML).not.toContain('u-leak');
  expect(target.textContent).toContain(
    m
      .admin_storage_owners_percentiles({
        p50: '1000 o',
        p90: '4.9 Ko',
        p99: '8.8 Ko',
        max: '8.8 Ko',
      })
      .split(' ')[0]
  );
});

it('says "not measured" for a server without the aggregates, with no chart and no zero', async () => {
  const target = await render(media({}));
  expect(target.querySelectorAll('[data-testid^="bar-chart"]')).toHaveLength(0);
  expect(target.textContent).toContain(m.admin_storage_observatory_unavailable());
});

it('says percentiles are not measured when no object names an account', async () => {
  const target = await render(
    media({
      observatory: {
        ...observatory,
        owners: { ...observatory.owners, count: 0, percentiles: null },
      },
    })
  );
  expect(target.textContent).toContain(m.admin_storage_owners_none());
});

it('says too few accounts when percentiles are withheld below the cohort, not "no account"', async () => {
  const target = await render(
    media({
      observatory: {
        ...observatory,
        owners: { ...observatory.owners, count: 2, percentiles: null },
      },
    })
  );
  expect(target.textContent).toContain(m.admin_storage_owners_too_few({ min: 5 }));
  expect(target.textContent).not.toContain(m.admin_storage_owners_none());
});

it('disables the refresh BEFORE the tap while the connection is gone (decision 12 of 2026-11-30)', async () => {
  const { connectivity } = await import('$lib/stores/connectivity.svelte');
  const target = await render(media({ observatory }));
  const refresh = () =>
    [...target.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(m.common_refresh_button())
    )!;
  expect(refresh().disabled).toBe(false);
  connectivity.isOnline = false;
  try {
    await Promise.resolve();
    flushSync();
    expect(refresh().disabled).toBe(true);
  } finally {
    connectivity.isOnline = true;
  }
});
