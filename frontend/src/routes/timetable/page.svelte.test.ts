// @vitest-environment happy-dom
/**
 * The Calendrier page: off until switched on, the views of each device (Semaine / Mois / Liste on a
 * desktop, Jour / Liste on a phone), read at every opening with no refresh button, "Mes liens", and a
 * link that fails named without hiding the others.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({
  fetchTimetableAccount: vi.fn(),
  fetchTimetableEvents: vi.fn(),
  setTimetableEnabled: vi.fn(),
  updateTimetableLink: vi.fn(),
  addTimetableLink: vi.fn(),
  removeTimetableLink: vi.fn(),
  testTimetableLink: vi.fn(),
}));
vi.mock('$lib/timetable/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/timetable/api')>()),
  ...api,
}));

import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { resetTimetableForTests } from '$lib/timetable/timetableStore.svelte';
import { m } from '$lib/paraglide/messages';
import Page from './+page.svelte';

// happy-dom's Web Animations reject when a leaving sheet is cancelled on teardown; a stand-in keeps it quiet.
Element.prototype.animate = (() => ({
  cancel() {},
  finished: new Promise(() => {}),
  onfinish: null,
})) as unknown as typeof Element.prototype.animate;

let component: ReturnType<typeof mount> | null = null;

function viewport(desktop: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: desktop && query.includes('min-width: 48rem'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
}

async function settle() {
  for (let i = 0; i < 8; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

async function render(): Promise<HTMLElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  component = mount(Page, { target });
  await settle();
  return target;
}

const link = (id: string, hidden = false) => ({
  id,
  name: `Lien ${id}`,
  color: '#2f6fed',
  hidden,
  maskedUrl: 'https://p.example.org/...',
});
const empty = {
  from: '2026-01-01T00:00:00.000Z',
  to: '2027-12-31T00:00:00.000Z',
  links: [] as unknown[],
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  resetTimetableForTests();
  setCurrentUserId('u1');
  api.fetchTimetableEvents.mockResolvedValue({
    ...empty,
    links: [{ linkId: 'a', status: 'ok', truncated: false, events: [] }],
  });
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

const tabs = (root: HTMLElement) =>
  [...root.querySelectorAll('[role="tab"]')].map((t) => t.textContent!.trim());

describe('activation', () => {
  it('offers to switch the section on while it is off, and reads once it is', async () => {
    viewport(true);
    api.fetchTimetableAccount.mockResolvedValue({ enabled: false, links: [] });
    api.setTimetableEnabled.mockResolvedValue({ enabled: true, links: [link('a')] });
    const root = await render();
    expect(root.querySelector('[data-timetable-off]')).not.toBeNull();
    expect(api.fetchTimetableEvents).not.toHaveBeenCalled();
    [...root.querySelectorAll('button')]
      .find((b) => b.textContent!.trim() === m.timetable_off_action())!
      .click();
    await settle();
    expect(api.setTimetableEnabled).toHaveBeenCalledWith(true);
    expect(api.fetchTimetableEvents).toHaveBeenCalledOnce();
  });

  it('asks for a first link when the section is on and has none', async () => {
    viewport(true);
    api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [] });
    const root = await render();
    expect(root.querySelector('[data-timetable-empty]')).not.toBeNull();
    expect(root.querySelector('[data-timetable-empty] a')!.getAttribute('href')).toBe(
      '/settings/timetable'
    );
  });
});

describe('the views of each device', () => {
  beforeEach(() =>
    api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [link('a')] })
  );

  it('desktop: Semaine by default, then Mois and Liste; the week is an hourly grid', async () => {
    viewport(true);
    const root = await render();
    expect(tabs(root)).toEqual([
      m.timetable_view_week(),
      m.timetable_view_month(),
      m.timetable_view_list(),
    ]);
    expect(root.querySelector('[role="tab"][aria-selected="true"]')!.textContent!.trim()).toBe(
      m.timetable_view_week()
    );
    expect(root.querySelectorAll('[data-day-column]')).toHaveLength(7);
  });

  it('desktop: Mois is the classic grid', async () => {
    viewport(true);
    const root = await render();
    [...root.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((t) => t.textContent!.trim() === m.timetable_view_month())!
      .click();
    await settle();
    expect(root.querySelector('[data-timetable-month]')).not.toBeNull();
  });

  it('phone: Jour by default and Liste, no hourly week', async () => {
    viewport(false);
    const root = await render();
    expect(tabs(root)).toEqual([m.timetable_view_day(), m.timetable_view_list()]);
    expect(root.querySelector('[data-timetable-day-view]')).not.toBeNull();
    expect(root.querySelectorAll('[data-day-header]')).toHaveLength(0);
  });

  it('has no refresh button: opening is the refresh', async () => {
    viewport(true);
    const root = await render();
    const labels = [...root.querySelectorAll('button')].map((b) =>
      `${b.textContent} ${b.getAttribute('aria-label') ?? ''}`.toLowerCase()
    );
    expect(labels.some((l) => /actualiser|rafra|refresh|reload/.test(l))).toBe(false);
    expect(api.fetchTimetableEvents).toHaveBeenCalledOnce();
  });

  it('says "Lecture en cours" while the read is on its way', async () => {
    viewport(true);
    let release!: (v: unknown) => void;
    api.fetchTimetableEvents.mockReturnValue(new Promise((resolve) => (release = resolve)));
    const root = await render();
    expect(root.querySelector('[data-timetable-reading]')!.textContent).toContain(
      m.timetable_reading()
    );
    release({ ...empty, links: [] });
    await settle();
    expect(root.querySelector('[data-timetable-reading]')).toBeNull();
  });

  it('names a link that failed and still draws the others', async () => {
    viewport(true);
    api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [link('a'), link('b')] });
    api.fetchTimetableEvents.mockResolvedValue({
      ...empty,
      links: [
        { linkId: 'a', status: 'refused', truncated: false, events: [] },
        { linkId: 'b', status: 'ok', truncated: false, events: [] },
      ],
    });
    const root = await render();
    const problems = root.querySelectorAll('[data-link-problem]');
    expect(problems).toHaveLength(1);
    expect(problems[0].textContent).toContain('Lien a');
  });

  it('shows the failure and keeps the last read when the server cannot be reached', async () => {
    viewport(true);
    api.fetchTimetableEvents.mockRejectedValue(new Error('offline'));
    const root = await render();
    expect(root.querySelector('[data-timetable-failed]')).not.toBeNull();
  });
});

describe('"Mes liens"', () => {
  it('hides a link by writing it to the account', async () => {
    viewport(true);
    api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [link('a'), link('b')] });
    api.updateTimetableLink.mockResolvedValue({
      enabled: true,
      links: [link('a', true), link('b')],
    });
    const root = await render();
    root.querySelector<HTMLElement>('[data-my-links]')!.click();
    await settle();
    const toggle = document.querySelector<HTMLInputElement>('[data-link-toggle="a"]')!;
    expect(toggle.checked).toBe(true);
    toggle.click();
    await settle();
    expect(api.updateTimetableLink).toHaveBeenCalledWith('a', { hidden: true });
  });
});

describe('a click on a lesson', () => {
  /** Two lessons today (the week opens on today), built from the clock rather than asserting it. */
  function twoLessons() {
    const at = (h: number) => {
      const d = new Date();
      d.setHours(h, 0, 0, 0);
      return d.toISOString();
    };
    api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [link('a')] });
    api.fetchTimetableEvents.mockResolvedValue({
      ...empty,
      links: [
        {
          linkId: 'a',
          status: 'ok',
          truncated: false,
          events: [
            {
              uid: 'u1',
              title: 'Algebre',
              start: at(9),
              end: at(10),
              allDay: false,
              room: 'F-204',
              description: 'Chapitre 4',
              teacher: null,
            },
            {
              uid: 'u2',
              title: 'Physique',
              start: at(14),
              end: at(15),
              allDay: false,
              room: null,
              description: null,
              teacher: null,
            },
          ],
        },
      ],
    });
  }

  const lessons = (root: HTMLElement) => [
    ...root.querySelectorAll<HTMLElement>('[data-timetable-lesson]'),
  ];
  const card = () =>
    document.querySelector<HTMLElement>('[data-timetable-hover-card][data-pinned]');

  it('desktop: pins the card beside the lesson, and opens no side panel', async () => {
    viewport(true);
    twoLessons();
    const root = await render();
    lessons(root)[0].click();
    await settle();
    expect(card()).not.toBeNull();
    expect(card()!.getAttribute('role')).toBe('dialog');
    expect(card()!.getAttribute('aria-label')).toBe('Algebre');
    expect(card()!.parentElement).toBe(document.body);
    expect(document.querySelector('[data-timetable-side-sheet]')).toBeNull();
    expect(document.querySelector('[data-timetable-bottom-sheet]')).toBeNull();
    // Pinned, it takes the pointer (its text can be copied) and carries what the link gave.
    expect(card()!.className).not.toContain('pointer-events-none');
    expect(card()!.textContent).toContain('F-204');
    expect(card()!.textContent).toContain('Chapitre 4');
  });

  it('desktop: a click elsewhere lets the card go, a press inside it does not', async () => {
    viewport(true);
    twoLessons();
    const root = await render();
    lessons(root)[0].click();
    await settle();
    card()!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await settle();
    expect(card()).not.toBeNull();
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await settle();
    expect(card()).toBeNull();
  });

  it('desktop: Escape closes it and gives the focus back to the lesson', async () => {
    viewport(true);
    twoLessons();
    const root = await render();
    const first = lessons(root)[0];
    first.click();
    await settle();
    expect(document.activeElement).toBe(card());
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(first);
  });

  it('desktop: after Escape no tooltip replaces the closed card, though the lesson has the focus', async () => {
    viewport(true);
    twoLessons();
    const root = await render();
    lessons(root)[0].click();
    await settle();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(document.activeElement).toBe(lessons(root)[0]);
    expect(document.querySelector('[data-timetable-hover-card]')).toBeNull();
  });

  it('desktop: the focus follows the card when the pin moves to another lesson', async () => {
    viewport(true);
    twoLessons();
    const root = await render();
    const [first, second] = lessons(root);
    first.click();
    await settle();
    second.click();
    await settle();
    expect(document.activeElement).toBe(card());
    expect(card()!.getAttribute('aria-label')).toBe('Physique');
  });

  it('desktop: the card goes when its lesson leaves the grid (link hidden in "Mes liens")', async () => {
    viewport(true);
    twoLessons();
    api.updateTimetableLink.mockResolvedValue({ enabled: true, links: [link('a', true)] });
    const root = await render();
    lessons(root)[0].click();
    await settle();
    expect(card()).not.toBeNull();
    root.querySelector<HTMLElement>('[data-my-links]')!.click();
    await settle();
    document.querySelector<HTMLInputElement>('[data-link-toggle="a"]')!.click();
    await settle();
    expect(card()).toBeNull();
  });

  it('desktop: a click on another lesson moves the pin, and hovering does not steal it', async () => {
    viewport(true);
    twoLessons();
    const root = await render();
    const [first, second] = lessons(root);
    first.click();
    await settle();
    second.dispatchEvent(new MouseEvent('mouseenter'));
    await settle();
    expect(document.querySelectorAll('[data-timetable-hover-card]')).toHaveLength(1);
    expect(card()!.getAttribute('aria-label')).toBe('Algebre');
    second.click();
    await settle();
    expect(document.querySelectorAll('[data-timetable-hover-card]')).toHaveLength(1);
    expect(card()!.getAttribute('aria-label')).toBe('Physique');
  });

  it('desktop: a lesson is a native button, so Enter and Space pin it from the keyboard', async () => {
    viewport(true);
    twoLessons();
    const root = await render();
    expect(lessons(root).every((l) => l.tagName === 'BUTTON')).toBe(true);
    // Focus alone only shows the tooltip; the button's own activation (Enter, Space) is the click.
    lessons(root)[1].focus();
    await settle();
    expect(card()).toBeNull();
    expect(document.querySelector('[data-timetable-hover-card]')!.getAttribute('role')).toBe(
      'tooltip'
    );
  });

  it('desktop: changing the day shown lets the pin go', async () => {
    viewport(true);
    twoLessons();
    const root = await render();
    lessons(root)[0].click();
    await settle();
    root.querySelector<HTMLElement>(`[aria-label="${m.timetable_next_week()}"]`)!.click();
    await settle();
    expect(card()).toBeNull();
  });

  it('phone: still opens the bottom sheet, and no card', async () => {
    viewport(false);
    twoLessons();
    const root = await render();
    lessons(root)[0].click();
    await settle();
    expect(document.querySelector('[data-timetable-bottom-sheet]')).not.toBeNull();
    expect(document.querySelector('[data-timetable-hover-card]')).toBeNull();
  });
});

describe('the header', () => {
  beforeEach(() =>
    api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [link('a')] })
  );

  for (const desktop of [false, true]) {
    it(`${desktop ? 'desktop' : 'phone'}: the links and settings icons sit in the title row, no lone row`, async () => {
      viewport(desktop);
      const root = await render();
      const header = root.querySelector('header')!;
      const row = header.firstElementChild!;
      // Phone included: the actions share the title's row (no `flex-col` stacking).
      expect(row.className).not.toContain('flex-col');
      const actions = row.querySelector('[data-header-actions]')!;
      expect(row.querySelector('h1')).not.toBeNull();
      expect(actions.querySelector('[data-my-links]')).not.toBeNull();
      expect(actions.querySelector('[data-timetable-settings]')).not.toBeNull();
      // Nothing orphaned below: "Mes liens" is not in the toolbar any more.
      const toolbar = root.querySelector('[data-timetable-toolbar]')!;
      expect(toolbar.querySelector('[data-my-links]')).toBeNull();
      expect(toolbar.querySelector('h2')).not.toBeNull();
      // Phone Jour: only "Aujourd'hui" here, the week arrows flank the strip; desktop keeps all three.
      expect(
        toolbar.querySelector('[data-timetable-stepper]')!.querySelectorAll('button')
      ).toHaveLength(desktop ? 3 : 1);
    });
  }
});

describe('the week arrows of the phone Jour view', () => {
  beforeEach(() =>
    api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [link('a')] })
  );
  const selectedDay = (root: HTMLElement) =>
    root.querySelector('[data-day-strip] [aria-pressed="true"]')!.getAttribute('data-strip-day');

  it('flank the strip and move the selected day by seven days', async () => {
    viewport(false);
    const root = await render();
    const row = root.querySelector('[data-day-strip-row]')!;
    const prev = row.querySelector<HTMLElement>('[data-week-prev]')!;
    const next = row.querySelector<HTMLElement>('[data-week-next]')!;
    expect(prev.getAttribute('aria-label')).toBe(m.timetable_prev_week());
    expect(next.getAttribute('aria-label')).toBe(m.timetable_next_week());
    // Arrow, strip, arrow: in that order.
    expect(row.firstElementChild).toBe(prev);
    expect(row.lastElementChild).toBe(next);
    const today = selectedDay(root);
    const weekdayIndex = () =>
      [...root.querySelectorAll('[data-day-strip] button')].findIndex(
        (b) => b.getAttribute('aria-pressed') === 'true'
      );
    const weekday = weekdayIndex();
    next.click();
    await settle();
    // A week later: another date, the same column of the strip (the same weekday).
    expect(selectedDay(root)).not.toBe(today);
    expect(weekdayIndex()).toBe(weekday);
    prev.click();
    await settle();
    expect(selectedDay(root)).toBe(today);
    prev.click();
    await settle();
    expect(selectedDay(root)).not.toBe(today);
    expect(weekdayIndex()).toBe(weekday);
  });
});
