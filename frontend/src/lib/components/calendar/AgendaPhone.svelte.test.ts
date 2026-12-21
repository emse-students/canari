// @vitest-environment happy-dom
/**
 * THE PHONE AGENDA, LIST FIRST (owner, 2026-12-21). What can only be seen on a screen is the
 * wiring: the list opens on the window's first day, a tapped day scrolls the list to its row, a day
 * past what is loaded asks the window for more BEFORE it scrolls, and the month title leads to the
 * old month poster. The window is a stub the test drives, and every date is stated, never read
 * from the clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import { rollingWindowEnd, type AgendaRollingWindow } from '$lib/calendar/agendaMonth.svelte';
import { setLocale } from '$lib/paraglide/runtime';
import AgendaPhone from './AgendaPhone.svelte';

// happy-dom's Web Animations reject when cancelled (the sheet's leave transition): a stand-in whose
// animation never finishes keeps the leaving sheet in the DOM, as a real browser does for its fade.
Element.prototype.animate = (() => ({
  cancel() {},
  finished: new Promise(() => {}),
  onfinish: null,
})) as unknown as typeof Element.prototype.animate;

const mounted: ReturnType<typeof mount>[] = [];
const scrolled = vi.fn();

beforeEach(() => {
  setLocale('en', { reload: false });
  class StubIntersectionObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);
  Element.prototype.scrollIntoView = scrolled;
  scrolled.mockClear();
});

afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

function ev(id: string, y: number, m: number, d: number, kind = 'event') {
  return {
    id,
    title: id,
    description: null,
    startsAt: new Date(y, m - 1, d, 19).toISOString(),
    endsAt: null,
    kind,
    presentation: 'association',
    status: 'validated',
    coOwners: [],
    associationId: 'a1',
    associationName: 'Cercle',
    associationSlug: 'cercle',
    associationColor: null,
    associationLogoUrl: null,
  } as unknown as AssociationCalendarFeedEvent;
}

/** A rolling window that grows by three months a `loadMore`, as the real one does. */
function stubWindow(from: Date, loadedMonths: number, today: Date = from) {
  let months = $state(loadedMonths);
  let loadingMore = $state(false);
  let stalled = $state(false);
  let generation = $state(0);
  const loadMore = vi.fn(() => {
    months += 3;
  });
  const retry = vi.fn();
  const window: AgendaRollingWindow = {
    get from() {
      return from;
    },
    get today() {
      return today;
    },
    get generation() {
      return generation;
    },
    get to() {
      return rollingWindowEnd(from, months);
    },
    get complete() {
      return months >= 12;
    },
    get loadingMore() {
      return loadingMore;
    },
    get stalled() {
      return stalled;
    },
    loadMore,
    retry,
    setVisibleMonth: vi.fn(),
  };
  return {
    window,
    loadMore,
    retry,
    set loadingMore(v: boolean) {
      loadingMore = v;
    },
    set stalled(v: boolean) {
      stalled = v;
    },
    restart() {
      generation += 1;
    },
  };
}

function render(window: AgendaRollingWindow, events: AssociationCalendarFeedEvent[]) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const onEventClick = vi.fn();
  mounted.push(mount(AgendaPhone, { target, props: { rolling: window, events, onEventClick } }));
  flushSync();
  return { root: target, onEventClick };
}

const FROM = new Date(2026, 11, 21); // Monday 21 December 2026

describe('the list', () => {
  it('opens on the first day even when nothing is on it, and says so', () => {
    const { window } = stubWindow(FROM, 3);
    const { root } = render(window, [ev('Soiree', 2026, 12, 24)]);
    const days = [...root.querySelectorAll('[data-day]')].map((el) => el.getAttribute('data-day'));
    expect(days).toEqual(['2026-12-21', '2026-12-24']);
    expect(root.querySelector('[data-day="2026-12-21"]')!.textContent).toContain(
      'Nothing planned today'
    );
  });

  it('writes each day as a header over its rows, and a row opens its event', () => {
    const { window } = stubWindow(FROM, 3);
    const soiree = ev('Soiree', 2026, 12, 24);
    const { root, onEventClick } = render(window, [soiree]);
    const section = root.querySelector('[data-day="2026-12-24"]')!;
    expect(section.querySelector('h3')!.textContent).toContain('Thursday, December 24');
    section.querySelector('button')!.click();
    expect(onEventClick).toHaveBeenCalledWith(soiree);
  });

  it('leaves breaks out of the rows', () => {
    const { window } = stubWindow(FROM, 3);
    const { root } = render(window, [ev('Vacances', 2026, 12, 24, 'break')]);
    expect(root.querySelector('[data-day="2026-12-24"]')).toBeNull();
  });
});

describe('the week strip', () => {
  it('draws the week of the window start, Monday first, a dot for a day with an event', () => {
    const { window } = stubWindow(FROM, 3);
    const { root } = render(window, [ev('Soiree', 2026, 12, 24)]);
    const cells = [...root.querySelectorAll('[data-agenda-week-day]')];
    expect(cells.map((c) => c.querySelector('span:nth-child(2)')!.textContent?.trim())).toEqual([
      '21',
      '22',
      '23',
      '24',
      '25',
      '26',
      '27',
    ]);
    expect(cells[3].querySelectorAll('i')).toHaveLength(1);
    expect(cells[2].querySelectorAll('i')).toHaveLength(0);
  });

  it('scrolls the list to the tapped day, or to the next day that has events', () => {
    const { window } = stubWindow(FROM, 3);
    const { root } = render(window, [ev('Soiree', 2026, 12, 24)]);
    const cells = root.querySelectorAll<HTMLElement>('[data-agenda-week-day]');
    cells[3].click(); // the 24th, which has a row
    flushSync();
    expect(scrolled.mock.contexts.at(-1)).toBe(root.querySelector('[data-day="2026-12-24"]'));
    cells[4].click(); // the 25th, which has none: the list has nothing after it
    flushSync();
    expect(scrolled.mock.contexts.at(-1)).toBe(root.querySelector('[data-agenda-foot]'));
  });

  it('has no past: the previous week is disabled on the first week', () => {
    const { window } = stubWindow(FROM, 3);
    const { root } = render(window, []);
    const prev = root.querySelector<HTMLButtonElement>('button[aria-label="Previous week"]')!;
    expect(prev.disabled).toBe(true);
  });

  it('moves the strip a week and scrolls the list to that week, asking for data if it lacks it', () => {
    const { window, loadMore } = stubWindow(FROM, 3);
    const { root } = render(window, [ev('Soiree', 2026, 12, 29)]);
    root.querySelector<HTMLButtonElement>('button[aria-label="Next week"]')!.click();
    flushSync();
    const first = root.querySelector('[data-agenda-week-day] span:nth-child(2)')!;
    expect(first.textContent?.trim()).toBe('28');
    expect(scrolled.mock.contexts.at(-1)).toBe(root.querySelector('[data-day="2026-12-29"]'));
    expect(loadMore).not.toHaveBeenCalled();
  });
});

describe('the month sheet', () => {
  it('opens from the month title and a far day makes the window grow before the list scrolls', () => {
    const { window, loadMore } = stubWindow(FROM, 3);
    const far = ev('Gala', 2027, 4, 15);
    const { root } = render(window, [far]);
    root.querySelector<HTMLButtonElement>('[data-agenda-month-title]')!.click();
    flushSync();
    expect(document.querySelector('[data-agenda-month-sheet]')).not.toBeNull();
    for (let i = 0; i < 4; i++) {
      document.querySelector<HTMLButtonElement>('button[aria-label="Next month"]')!.click();
      flushSync();
    }
    // April is past the first three months: the sheet asked the window for more by itself.
    expect(loadMore).toHaveBeenCalled();
    document.querySelector<HTMLElement>('[role="gridcell"][aria-label^="15"]')!.click();
    flushSync();
    expect(root.querySelector('[data-day="2027-04-15"]')).not.toBeNull();
    expect(scrolled.mock.contexts.at(-1)).toBe(root.querySelector('[data-day="2027-04-15"]'));
  });
});

describe('today is the real date, not the window start', () => {
  it('opens the strip and the list on the real today when the window began the day before', () => {
    // 04:00 on Monday 21: the window starts on Sunday 20 (the 05:00 rule), the reader's today is the 21st.
    const { window } = stubWindow(new Date(2026, 11, 20), 3, new Date(2026, 11, 21));
    const { root } = render(window, [ev('Soiree', 2026, 12, 24)]);
    const first = root.querySelector('[data-agenda-week-day] span:nth-child(2)')!;
    expect(first.textContent?.trim()).toBe('21');
    expect(root.querySelector('[data-day="2026-12-20"]')).toBeNull();
    expect(root.querySelector('[data-day="2026-12-21"]')).not.toBeNull();
  });
});

describe('the window restarts the strip explicitly', () => {
  it('goes back to today when the store reloads, even under the same window start', () => {
    const w = stubWindow(FROM, 3);
    const { root } = render(w.window, []);
    root.querySelector<HTMLButtonElement>('button[aria-label="Next week"]')!.click();
    flushSync();
    const firstDay = () =>
      root.querySelector('[data-agenda-week-day] span:nth-child(2)')!.textContent?.trim();
    expect(firstDay()).toBe('28');
    w.restart();
    flushSync();
    expect(firstDay()).toBe('21');
  });
});

describe('the foot of the list', () => {
  it('shows the spinner while a chunk is on its way, and the retry once it stalled', () => {
    const w = stubWindow(FROM, 3);
    const { root } = render(w.window, [ev('Soiree', 2026, 12, 24)]);
    w.loadingMore = true;
    flushSync();
    expect(root.querySelector('[data-agenda-foot] [aria-live]')).not.toBeNull();
    w.stalled = true;
    flushSync();
    expect(root.querySelector('[data-agenda-foot] [aria-live]')).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-agenda-foot] button')!.click();
    expect(w.retry).toHaveBeenCalledTimes(1);
  });

  it('forgets a tap that a stalled window cannot honour, so a retry never jumps to it', () => {
    const w = stubWindow(FROM, 3);
    const { root } = render(w.window, [ev('Gala', 2027, 4, 15)]);
    w.stalled = true;
    flushSync();
    root.querySelector<HTMLButtonElement>('[data-agenda-month-title]')!.click();
    flushSync();
    for (let i = 0; i < 4; i++) {
      document.querySelector<HTMLButtonElement>('button[aria-label="Next month"]')!.click();
      flushSync();
    }
    document.querySelector<HTMLElement>('[role="gridcell"][aria-label^="15"]')!.click();
    flushSync();
    expect(w.loadMore).not.toHaveBeenCalled();
    scrolled.mockClear();
    w.stalled = false; // the reader pressed Retry and the window grew
    flushSync();
    expect(scrolled).not.toHaveBeenCalled();
  });
});
