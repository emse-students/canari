// @vitest-environment happy-dom
/**
 * THE USAGE DASHBOARD IS FIGURES ONLY (owner, 2026-11-19; docs/wiki/usage-dashboard.md): distinct
 * people, the hour map and the daily activity, for the platform admins. A stray `userId` in a
 * response must not reach the DOM, and a reader who is not a platform admin is sent away.
 */
import { it, expect, afterEach, vi } from 'vitest';
import { mount, unmount } from 'svelte';

const goto = vi.hoisted(() => vi.fn());
const roles = vi.hoisted(() => ({ global: true }));
const answer = vi.hoisted(() => ({ status: 200, body: {} as unknown }));
/** core-service's answer: the account totals, its own source. */
/** While set, the usage service's answer waits on it: the page is mid-load. */
const gate = vi.hoisted(() => ({ wait: null as Promise<void> | null }));
const totalsAnswer = vi.hoisted(() => ({
  status: 200,
  body: {
    total: 1234,
    monthly: [{ month: '2026-11', created: 9 }],
    byCampus: [
      { campus: 'saint-etienne', accounts: 1100 },
      { campus: 'gardanne', accounts: 130 },
      { campus: null, accounts: 4 },
    ],
  } as unknown,
}));

vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$lib/stores/user', () => ({ isGlobalAdmin: () => roles.global }));
vi.mock('$lib/utils/apiUrl', () => ({
  socialUrl: () => 'https://social.test',
  coreUrl: () => 'https://core.test',
}));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string) => {
    const source = url.includes('account-totals') ? totalsAnswer : answer;
    if (source === answer) await gate.wait;
    return new Response(JSON.stringify(source.body), { status: source.status });
  }),
}));

import Page from './+page.svelte';
import { apiFetch } from '$lib/utils/apiFetch';
import {
  activityByMonth,
  calendarDays,
  headline,
  hourMapMax,
  peopleSeries,
  versionsOf,
  type UsageView,
} from '$lib/admin/usageDashboard';
import { Log } from '$lib/utils/Log';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.clearAllMocks();
  roles.global = true;
  answer.status = 200;
  totalsAnswer.status = 200;
  gate.wait = null;
  totalsAnswer.body = {
    total: 1234,
    monthly: [{ month: '2026-11', created: 9 }],
    byCampus: [
      { campus: 'saint-etienne', accounts: 1100 },
      { campus: 'gardanne', accounts: 130 },
      { campus: null, accounts: 4 },
    ],
  };
});

const activity = (messages: number) => ({
  messages,
  posts: 1,
  reels: 0,
  lives: 0,
  calls: 2,
  forms: 0,
});

function seed() {
  const cells = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  cells[0][9] = 4.5;
  answer.body = {
    timeZone: 'Europe/Paris',
    today: '2026-11-23',
    days: [
      {
        start: '2026-11-22',
        people: { all: 3, categories: { web_desktop: 2 }, versions: { '1.8.0': 3 } },
        activity: activity(10),
        userId: 'u-leak',
      },
      {
        start: '2026-11-23',
        people: { all: 5, categories: { app_android: 4, web_ios: 1 }, versions: { '1.8.0': 5 } },
        activity: activity(7),
      },
    ],
    weeks: [
      { start: '2026-11-16', people: { all: 20, categories: {}, versions: {} } },
      { start: '2026-11-23', people: { all: 5, categories: {}, versions: {} } },
    ],
    months: [
      { start: '2026-10-01', people: { all: 40, categories: {}, versions: {} } },
      {
        start: '2026-11-01',
        people: { all: 42, categories: {}, versions: { '1.8.0': 30, '1.7.3': 12 } },
      },
    ],
    hours: { from: '2026-10-26', to: '2026-11-22', cells },
    active30d: { from: '2026-10-25', to: '2026-11-23', people: 57 },
  };
}

async function render() {
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(Page, { target });
  mounted.push(() => unmount(instance));
  return target;
}

it('shows the distinct people of today, this week and this month, and asks social-service', async () => {
  seed();
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-people-today"]')?.textContent?.trim()).toBe(
      '5'
    )
  );
  expect(target.querySelector('[data-testid="usage-people-week"]')?.textContent?.trim()).toBe('5');
  expect(target.querySelector('[data-testid="usage-people-month"]')?.textContent?.trim()).toBe(
    '41 - 43'
  );
  expect(apiFetch).toHaveBeenCalledWith('https://social.test/api/admin/usage');
  expect(target.querySelectorAll('[data-testid="usage-day-bar"]')).toHaveLength(2);
  expect(target.querySelectorAll('[data-testid="usage-category"]')).toHaveLength(7);
  expect(target.querySelectorAll('[data-testid="usage-version"]')).toHaveLength(2);
  expect(target.querySelectorAll('[data-testid="usage-month"]')).toHaveLength(2);
  expect(target.querySelectorAll('[data-testid="usage-hour-map"] td')).toHaveLength(7 * 24);
});

it('never draws an identifier the server should not have sent', async () => {
  seed();
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-people-today"]')).not.toBeNull()
  );
  expect(target.innerHTML).not.toContain('u-leak');
});

it('says the figures could not be read, never a zero it was not told', async () => {
  answer.status = 503;
  answer.body = { error: 'usage_unavailable' };
  const warn = vi.spyOn(Log, 'w');
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-error"]')).not.toBeNull()
  );
  // A failed read accuses: a warn, not a debug line nobody reads.
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining('admin.usage.load failed'),
    expect.anything()
  );
  warn.mockRestore();
  expect(target.querySelector('[data-testid="usage-people-today"]')).toBeNull();
});

it('sends a reader who is not a platform admin back to the admin home, asking nothing', async () => {
  roles.global = false;
  await render();
  await vi.waitFor(() => expect(goto).toHaveBeenCalled());
  expect(apiFetch).not.toHaveBeenCalled();
});

it('keeps a day with no figure as a gap in the chart, never squeezing it out', async () => {
  seed();
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelectorAll('[data-testid="usage-day-bar"]')).toHaveLength(2)
  );
  // 30 calendar days end today: two have figures, the other 28 are gaps, not missing columns.
  expect(target.querySelectorAll('[data-testid="usage-day-gap"]')).toHaveLength(28);
  const days = calendarDays((answer.body as UsageView).days, '2026-11-23', 3);
  expect(days.map((d) => [d.start, d.period?.people.all])).toEqual([
    ['2026-11-21', undefined],
    ['2026-11-22', 3],
    ['2026-11-23', 5],
  ]);
  // Across the spring change of the hour, every calendar day once.
  expect(calendarDays([], '2026-03-30', 3).map((d) => d.start)).toEqual([
    '2026-03-28',
    '2026-03-29',
    '2026-03-30',
  ]);
});

it('marks a month partial when any of its own days up to today has no row', () => {
  seed();
  const months = activityByMonth((answer.body as UsageView).days, '2026-11-23');
  expect(months).toEqual([{ start: '2026-11-01', partial: true, activity: expect.any(Object) }]);
  const day = (start: string) => ({
    start,
    people: { all: 1, categories: {}, versions: {} },
    activity: activity(1),
  });
  const february = Array.from({ length: 28 }, (_, i) =>
    day(`2026-02-${String(i + 1).padStart(2, '0')}`)
  );
  const march = ['2026-03-01', '2026-03-02', '2026-03-04'].map(day);
  const partial = (list: ReturnType<typeof day>[], today: string) =>
    activityByMonth(list, today).map((mo) => [mo.start, mo.partial]);
  // February whole (28 days); March has its day 1 but a hole on the 3rd.
  expect(partial([...february, ...march], '2026-03-04')).toEqual([
    ['2026-02-01', false],
    ['2026-03-01', true],
  ]);
  // The current month is owed only the days up to today.
  expect(partial(march.slice(0, 2), '2026-03-02')).toEqual([['2026-03-01', false]]);
  // One day missing from a whole month is enough.
  expect(partial(february.slice(1), '2026-03-10')).toEqual([['2026-02-01', true]]);
});

it('sums a month of activity from its days, most people first for versions, the top of the map', () => {
  const days = [
    {
      start: '2026-10-31',
      people: { all: 1, categories: {}, versions: {} },
      activity: activity(3),
    },
    {
      start: '2026-11-01',
      people: { all: 1, categories: {}, versions: {} },
      activity: activity(4),
    },
    {
      start: '2026-11-02',
      people: { all: 1, categories: {}, versions: {} },
      activity: activity(5),
    },
  ];
  expect(activityByMonth(days, '2026-11-02')).toEqual([
    { start: '2026-10-01', partial: true, activity: activity(3) },
    { start: '2026-11-01', partial: false, activity: { ...activity(9), posts: 2, calls: 4 } },
  ]);
  expect(
    versionsOf({ start: 'x', people: { all: 3, categories: {}, versions: { a: 1, b: 2 } } })
  ).toEqual([
    { version: 'b', people: 2 },
    { version: 'a', people: 1 },
  ]);
  expect(versionsOf(undefined)).toEqual([]);
  expect(
    hourMapMax([
      [0, 2.5],
      [1, 0],
    ])
  ).toBe(2.5);
});

it('gives the order of magnitude of the day, the week and the month with the last complete period', async () => {
  seed();
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-previous-today"]')).not.toBeNull()
  );
  const text = (id: string) =>
    target.querySelector(`[data-testid="${id}"]`)?.textContent?.replace(/s+/g, ' ').trim();
  expect(text('usage-previous-today')).toContain('3');
  expect(text('usage-previous-week')).toContain('20');
  expect(text('usage-previous-month')).toContain('39 - 41');
  // The mean of the days that HAVE a row among the last 7: only 2026-11-22 (3 people).
  expect(text('usage-mean')).toContain('\u2248 3');
  expect(target.querySelector('[data-testid="usage-chart-estimate"]')).not.toBeNull();
  expect(headline(answer.body as UsageView)).toEqual({
    now: { day: 5, week: 5, month: 42 },
    previous: { day: 3, week: 20, month: 40 },
    mean: { 7: 3, 30: 3 },
  });
});

it('draws the earlier line charts on people per day, a line per device type and per version', async () => {
  seed();
  const target = await render();
  await vi.waitFor(() => expect(target.querySelectorAll('[role="slider"]')).toHaveLength(2));
  const paths = (axis: number, series: string) =>
    target
      .querySelectorAll('[role="slider"]')
      [axis].querySelectorAll(`path[data-series="${series}"]`);
  // Categories: web_desktop (day 22), app_android and web_ios (day 23), plus the dashed total.
  expect(paths(0, 'app_android').length).toBeGreaterThan(0);
  expect(paths(0, 'web_ios').length).toBeGreaterThan(0);
  expect(paths(0, 'total').length).toBeGreaterThan(0);
  expect(paths(0, 'app_desktop')).toHaveLength(0);
  expect(paths(1, '1.8.0').length).toBeGreaterThan(0);
});

it('keeps a gap as null in every line and widens the window with the range buttons', async () => {
  seed();
  const view = answer.body as UsageView;
  const days = calendarDays(view.days, view.today, 3);
  const byCategory = peopleSeries(days, 'category');
  expect(byCategory.total).toEqual([null, 3, 5]);
  expect(byCategory.series.find((s) => s.key === 'app_android')?.values).toEqual([null, 0, 4]);
  expect(byCategory.series.map((s) => s.key)).toEqual(['app_android', 'web_ios', 'web_desktop']);
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelectorAll('[data-testid="usage-day-gap"]')).toHaveLength(28)
  );
  target.querySelector<HTMLElement>('[data-testid="usage-range-90"]')!.click();
  await vi.waitFor(() =>
    expect(target.querySelectorAll('[data-testid="usage-day-gap"]')).toHaveLength(88)
  );
});

it('draws the account total, the people active in the last 30 days and the monthly growth', async () => {
  seed();
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-accounts-total"]')?.textContent?.trim()).toBe(
      '1234'
    )
  );
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-accounts-active"]')?.textContent?.trim()).toBe(
      '56 - 58'
    )
  );
  expect(target.querySelector('[data-testid="usage-accounts-active-note"]')).not.toBeNull();
  expect(target.querySelector('[data-testid="usage-people-estimate"]')).not.toBeNull();
  expect(apiFetch).toHaveBeenCalledWith('https://core.test/api/users/admin/account-totals');
  expect(target.querySelectorAll('[data-testid="bar-chart-columns"] > div')).toHaveLength(1);
});

it('says "not measured" for accounts when core-service fails, and still draws the usage figures', async () => {
  seed();
  totalsAnswer.status = 503;
  totalsAnswer.body = { error: 'down' };
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-accounts-unmeasured"]')).not.toBeNull()
  );
  expect(target.querySelector('[data-testid="usage-accounts-total"]')?.textContent?.trim()).toMatch(
    /non mesur|not measured/
  );
  expect(target.querySelector('[data-testid="usage-accounts-total"]')?.textContent).not.toContain(
    '0'
  );
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-people-today"]')?.textContent?.trim()).toBe(
      '5'
    )
  );
});

it('draws the accounts per campus in words, with a "no campus" row, never a slug', async () => {
  seed();
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-accounts-campus"]')).not.toBeNull()
  );
  const text = target.querySelector('[data-testid="usage-accounts-campus"]')!.textContent!;
  expect(text).toMatch(/Saint-Étienne/);
  expect(text).toMatch(/Gardanne/);
  expect(text).toMatch(/Sans campus|No campus/);
  expect(text).toContain('1100');
  expect(text).not.toContain('saint-etienne');
});

it('says "not measured" for the campus figures when the totals are unavailable', async () => {
  seed();
  totalsAnswer.status = 503;
  totalsAnswer.body = { error: 'down' };
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-accounts-campus-unmeasured"]')).not.toBeNull()
  );
  expect(target.querySelector('[data-testid="usage-accounts-campus"]')).toBeNull();
});

it('never draws an identity the totals answer was fed', async () => {
  seed();
  totalsAnswer.body = {
    total: 3,
    monthly: [{ month: '2026-11', created: 1, displayName: 'Ana Leak', id: 'u-total-leak' }],
    byCampus: [],
  };
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-accounts-total"]')).not.toBeNull()
  );
  expect(target.innerHTML).not.toContain('Ana Leak');
  expect(target.innerHTML).not.toContain('u-total-leak');
});

it('does not say "not measured" for the active people while the usage figures are still loading', async () => {
  seed();
  let release!: () => void;
  gate.wait = new Promise<void>((r) => (release = r));
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-accounts-total"]')?.textContent?.trim()).toBe(
      '1234'
    )
  );
  const active = () => target.querySelector('[data-testid="usage-accounts-active"]')!.textContent!;
  expect(active()).not.toMatch(/non mesur|not measured/);
  release();
  await vi.waitFor(() => expect(active().trim()).toBe('56 - 58'));
});

it('says "not measured" for the 30-day figure when the server sent none, never a zero', async () => {
  seed();
  delete (answer.body as { active30d?: unknown }).active30d;
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-accounts-total"]')?.textContent?.trim()).toBe(
      '1234'
    )
  );
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-accounts-active"]')?.textContent).toMatch(
      /non mesur|not measured/
    )
  );
});

it('shows a range for every distinct-people figure at a large N (small N would hide a missing range)', async () => {
  seed();
  const body = answer.body as {
    days: {
      start: string;
      people: {
        all: number;
        categories: Record<string, number>;
        versions?: Record<string, number>;
      };
    }[];
    months: {
      people: {
        all: number;
        categories?: Record<string, number>;
        versions: Record<string, number>;
      };
    }[];
  };
  body.days[0].people.all = 1000; // yesterday
  body.days[1].people = { all: 670, categories: { app_android: 600 }, versions: {} }; // today
  body.months[0].people.all = 500; // last month
  body.months[1].people = { all: 670, categories: {}, versions: { '1.8.0': 670 } }; // this month
  const target = await render();
  await vi.waitFor(() =>
    expect(target.querySelector('[data-testid="usage-day-bar"]')).not.toBeNull()
  );
  const text = (sel: string) => Array.from(target.querySelectorAll(sel)).map((e) => e.textContent);
  expect(text('[data-testid="usage-people-today"]')[0]?.trim()).toBe('659 - 681');
  expect(text('[data-testid="usage-previous-today"]')[0]).toContain('984 - 1016');
  expect(text('[data-testid="usage-previous-month"]')[0]).toContain('492 - 508');
  const titles = Array.from(target.querySelectorAll('[data-testid="usage-day-bar"]')).map((e) =>
    e.getAttribute('title')
  );
  expect(titles.some((t) => t?.includes('659 - 681'))).toBe(true);
  expect(titles.some((t) => t?.includes('984 - 1016'))).toBe(true);
  const cells = text('[data-testid="usage-category"] td').join('|');
  expect(cells).toContain('590 - 610');
  expect(text('[data-testid="usage-version"]').join('|')).toContain('659 - 681');
  const months = text('[data-testid="usage-month"]').join('|');
  expect(months).toContain('659 - 681');
  expect(months).toContain('492 - 508');
});
