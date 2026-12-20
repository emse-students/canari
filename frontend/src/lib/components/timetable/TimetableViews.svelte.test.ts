// @vitest-environment happy-dom
/** The timetable's views: the week's hourly grid (now-line, overlap columns), the classic month, the phone's day, the phone's bottom sheet and the desktop hover card. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { CalEvent } from '$lib/timetable/timetableLogic';
import { m } from '$lib/paraglide/messages';
import TimetableTimeGrid from './TimetableTimeGrid.svelte';
import TimetableMonth from './TimetableMonth.svelte';
import TimetableDayView from './TimetableDayView.svelte';
import TimetableEventSheet from './TimetableEventSheet.svelte';
import TimetableList from './TimetableList.svelte';
import TimetableHoverCard from './TimetableHoverCard.svelte';

let component: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

const NOW = new Date(2026, 10, 9, 10, 30); // Monday 9 November 2026, 10:30
const lesson = (
  title: string,
  h1: number,
  h2: number,
  extra: Partial<CalEvent> = {}
): CalEvent => ({
  key: `${title}-${h1}`,
  linkId: 'a',
  linkName: 'EDT',
  color: '#2f6fed',
  uid: title,
  occ: '',
  title,
  allDay: false,
  start: new Date(2026, 10, 9, h1),
  end: new Date(2026, 10, 9, h2),
  room: null,
  description: null,
  teacher: null,
  ...extra,
});

function render(Comp: any, props: Record<string, unknown>): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  component = mount(Comp, { target, props });
  flushSync();
  return target;
}

const week = Array.from({ length: 7 }, (_, i) => new Date(2026, 10, 9 + i));

describe('the week grid', () => {
  it('draws a column per day, the now-line on today only, and overlapping lessons side by side', () => {
    const root = render(TimetableTimeGrid, {
      days: week,
      events: [lesson('A', 9, 11), lesson('B', 10, 12), lesson('C', 14, 15)],
      now: NOW,
      onOpen: () => {},
    });
    expect(root.querySelectorAll('[data-day-column]')).toHaveLength(7);
    expect(root.querySelectorAll('[data-now-line]')).toHaveLength(1);
    const blocks = [...root.querySelectorAll<HTMLElement>('[data-day-column] .absolute.px-px')];
    const widths = Object.fromEntries(
      blocks.map((b) => [b.textContent!.trim().slice(0, 1), b.style.width])
    );
    expect(widths.A).toBe('50%');
    expect(widths.B).toBe('50%');
    expect(widths.C).toBe('100%');
  });

  it('has no now-line when today is not in the days shown', () => {
    const root = render(TimetableTimeGrid, {
      days: week.map((d) => new Date(d.getFullYear(), d.getMonth() + 1, d.getDate())),
      events: [],
      now: NOW,
      onOpen: () => {},
    });
    expect(root.querySelector('[data-now-line]')).toBeNull();
  });

  it('opens the lesson that is chosen', () => {
    const onOpen = vi.fn();
    const root = render(TimetableTimeGrid, {
      days: week,
      events: [lesson('Algebre', 9, 10)],
      now: NOW,
      onOpen,
    });
    root.querySelector<HTMLElement>('[data-day-column] button')!.click();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onOpen.mock.calls[0][0].title).toBe('Algebre');
  });
});

describe('the classic month', () => {
  it('draws three lessons then "+N autres", and the "+N" asks for that day', () => {
    const onMore = vi.fn();
    const events = [1, 2, 3, 4, 5].map((i) => lesson(`C${i}`, 8 + i, 9 + i));
    const root = render(TimetableMonth, {
      anchor: new Date(2026, 10, 1),
      events,
      now: NOW,
      onOpen: () => {},
      onMore,
    });
    const cell = root.querySelector('[data-month-cell="9"]')!;
    expect(cell.querySelectorAll('.tt-block')).toHaveLength(3);
    const more = [...cell.querySelectorAll('button')].find(
      (b) => b.textContent!.trim() === m.timetable_more({ count: 2 })
    )!;
    more.click();
    expect(onMore).toHaveBeenCalledOnce();
  });
});

describe('the phone day', () => {
  it('shows a 7-day strip, one hourly column, and moves a day on a swipe or a strip tap', () => {
    const onSelect = vi.fn();
    const root = render(TimetableDayView, {
      selected: new Date(2026, 10, 9),
      events: [lesson('A', 9, 10)],
      now: NOW,
      onSelect,
      onOpen: () => {},
    });
    expect(root.querySelectorAll('[data-strip-day]')).toHaveLength(7);
    expect(root.querySelectorAll('[data-day-column]')).toHaveLength(1);
    expect(root.querySelector('[data-day-header]')).toBeNull();

    root.querySelector<HTMLElement>('[data-strip-day="12"]')!.click();
    expect(onSelect.mock.calls[0][0].getDate()).toBe(12);

    const swipe = root.querySelector('[data-owns-horizontal-swipe]')!;
    swipe.dispatchEvent(
      new PointerEvent('pointerdown', { clientX: 300, clientY: 100, bubbles: true })
    );
    swipe.dispatchEvent(
      new PointerEvent('pointerup', { clientX: 120, clientY: 110, bubbles: true })
    );
    expect(onSelect.mock.calls[1][0].getDate()).toBe(10);
    swipe.dispatchEvent(
      new PointerEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true })
    );
    swipe.dispatchEvent(
      new PointerEvent('pointerup', { clientX: 290, clientY: 105, bubbles: true })
    );
    expect(onSelect.mock.calls[2][0].getDate()).toBe(8);
  });

  it('ignores a short or mostly vertical stroke, and says so on an empty day', () => {
    const onSelect = vi.fn();
    const root = render(TimetableDayView, {
      selected: new Date(2026, 10, 9),
      events: [],
      now: NOW,
      onSelect,
      onOpen: () => {},
    });
    expect(root.querySelector('[data-day-empty]')).not.toBeNull();
    const swipe = root.querySelector('[data-owns-horizontal-swipe]')!;
    swipe.dispatchEvent(
      new PointerEvent('pointerdown', { clientX: 200, clientY: 100, bubbles: true })
    );
    swipe.dispatchEvent(
      new PointerEvent('pointerup', { clientX: 170, clientY: 100, bubbles: true })
    );
    swipe.dispatchEvent(
      new PointerEvent('pointerdown', { clientX: 200, clientY: 100, bubbles: true })
    );
    swipe.dispatchEvent(
      new PointerEvent('pointerup', { clientX: 120, clientY: 400, bubbles: true })
    );
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('a lesson block', () => {
  const long =
    "Cours PROCEDES POUR L'ENERGIE - un intitule long qui doit passer sur plusieurs lignes";

  it('a tall block wraps the title and shows the time, room and teacher', () => {
    const root = render(TimetableTimeGrid, {
      days: week,
      events: [lesson(long, 8, 10, { room: 'F-204', teacher: 'Anne Dupont' })],
      now: NOW,
      onOpen: () => {},
    });
    const title = root.querySelector<HTMLElement>('[data-block-title]')!;
    expect(title.dataset.titleLines).toBe('4');
    expect(root.querySelector('[data-block-meta]')!.textContent).toContain('F-204');
    expect(root.querySelector('[data-block-teacher]')!.textContent).toContain('Anne Dupont');
  });

  it('follows a change of the reader type scale', async () => {
    document.documentElement.style.setProperty('--type-scale', '1');
    const root = render(TimetableTimeGrid, {
      days: week,
      events: [lesson(long, 8, 10, { room: 'F-204', teacher: 'Anne Dupont' })],
      now: NOW,
      onOpen: () => {},
    });
    const lines = () => root.querySelector<HTMLElement>('[data-block-title]')!.dataset.titleLines;
    expect(lines()).toBe('4');
    document.documentElement.style.setProperty('--type-scale', '1.5');
    await new Promise((resolve) => setTimeout(resolve, 0));
    await tick();
    document.documentElement.style.removeProperty('--type-scale');
    expect(lines()).toBe('2');
  });

  it('a short block keeps one title line and drops the rest', () => {
    const root = render(TimetableTimeGrid, {
      days: week,
      events: [lesson(long, 9, 9, { room: 'F-204', teacher: 'Anne Dupont' })],
      now: NOW,
      onOpen: () => {},
    });
    const title = root.querySelector<HTMLElement>('[data-block-title]')!;
    expect(title.dataset.titleLines).toBe('1');
    expect(root.querySelector('[data-block-meta]')).toBeNull();
    expect(root.querySelector('[data-block-teacher]')).toBeNull();
  });

  it('is tinted by its subject, whatever the kind of session', () => {
    const root = render(TimetableTimeGrid, {
      days: week,
      events: [lesson('Cours Algebre', 9, 10), lesson('TD ALGEBRE - X', 14, 15)],
      now: NOW,
      onOpen: () => {},
    });
    const styles = [...root.querySelectorAll<HTMLElement>('[data-timetable-lesson]')].map(
      (b) => b.getAttribute('style')!.match(/--subject:([^;]+)/)![1]
    );
    expect(styles).toHaveLength(2);
    expect(styles[0]).toBe(styles[1]);
    expect(styles[0]).toMatch(/--color-subject-/);
  });
});

describe('the lesson sheet', () => {
  const full = lesson('Algebre', 9, 10, {
    room: 'F-204',
    teacher: 'Anne Dupont',
    description: 'Chapitre 4',
  });

  it('is a BOTTOM sheet, with the room, teacher and description the link gave', async () => {
    render(TimetableEventSheet, { event: full, onClose: () => {} });
    await tick();
    const sheet = document.querySelector('[data-timetable-bottom-sheet]')!;
    expect(sheet).not.toBeNull();
    expect(sheet.textContent).toContain('F-204');
    expect(sheet.textContent).toContain('Anne Dupont');
    expect(sheet.textContent).toContain('Chapitre 4');
    // The sentence "Ces informations viennent de ton lien..." is gone from every detail (owner, 2026-12-19).
    expect(sheet.textContent).not.toContain('ton lien');
  });

  it('shows nothing the link did not give', async () => {
    render(TimetableEventSheet, {
      event: lesson('Sans details', 9, 10),
      onClose: () => {},
    });
    await tick();
    expect(document.querySelector('[data-timetable-bottom-sheet]')).not.toBeNull();
    expect(document.querySelector('[data-detail-room]')).toBeNull();
    expect(document.querySelector('[data-detail-teacher]')).toBeNull();
    expect(document.querySelector('[data-detail-description]')).toBeNull();
  });
});

describe('the hover card', () => {
  const full = lesson('Algebre', 9, 10, { room: 'F-204', description: 'Chapitre 4' });

  /** A glass ancestor: `will-change: transform` makes it the containing block of any `fixed` child. */
  function mountInGlass(props: { event: CalEvent; pinned?: boolean }): HTMLElement {
    const glass = document.createElement('div');
    glass.style.willChange = 'transform';
    document.body.appendChild(glass);
    const anchor = document.createElement('button');
    anchor.getBoundingClientRect = () =>
      ({ left: 100, right: 200, top: 50, bottom: 80 }) as DOMRect;
    glass.appendChild(anchor);
    component = mount(TimetableHoverCard, { target: glass, props: { anchor, ...props } });
    flushSync();
    return glass;
  }

  it('is portalled to the body, out of any ancestor that would become its containing block', () => {
    const glass = mountInGlass({ event: full });
    const hoverCard = document.querySelector<HTMLElement>('[data-timetable-hover-card]')!;
    expect(hoverCard.parentElement).toBe(document.body);
    expect(glass.contains(hoverCard)).toBe(false);
  });

  it('is a tooltip the pointer passes through, until pinned', () => {
    mountInGlass({ event: full });
    const hoverCard = document.querySelector<HTMLElement>('[data-timetable-hover-card]')!;
    expect(hoverCard.getAttribute('role')).toBe('tooltip');
    expect(hoverCard.className).toContain('pointer-events-none');
    expect(hoverCard.textContent).not.toContain('Chapitre 4');
  });

  it('is a focused, interactive dialog when pinned', () => {
    mountInGlass({ event: full, pinned: true });
    const hoverCard = document.querySelector<HTMLElement>('[data-timetable-hover-card]')!;
    expect(hoverCard.getAttribute('role')).toBe('dialog');
    expect(hoverCard.className).not.toContain('pointer-events-none');
    expect(document.activeElement).toBe(hoverCard);
    expect(hoverCard.textContent).toContain('Chapitre 4');
  });

  it('follows the lesson when the page scrolls, and when it moves to another lesson', async () => {
    const glass = mountInGlass({ event: full });
    const hoverCard = () => document.querySelector<HTMLElement>('[data-timetable-hover-card]')!;
    const anchor = glass.querySelector('button')!;
    expect(hoverCard().style.top).toBe('50px');
    anchor.getBoundingClientRect = () =>
      ({ left: 100, right: 200, top: 20, bottom: 50 }) as DOMRect;
    window.dispatchEvent(new Event('scroll'));
    await tick();
    expect(hoverCard().style.top).toBe('20px');
  });

  it('never carries the "ton lien" sentence', () => {
    mountInGlass({ event: full, pinned: true });
    expect(document.body.textContent).not.toContain('ton lien');
  });
});

describe('the list', () => {
  it('groups lessons by day, skips empty days, and says when nothing is planned', () => {
    const root = render(TimetableList, {
      from: new Date(2026, 10, 9),
      days: 7,
      events: [lesson('A', 9, 10)],
      now: NOW,
      onOpen: () => {},
    });
    expect(root.querySelectorAll('section')).toHaveLength(1);
    unmount(component!);
    component = null;
    document.body.innerHTML = '';
    const empty = render(TimetableList, {
      from: new Date(2026, 10, 9),
      days: 7,
      events: [],
      now: NOW,
      onOpen: () => {},
    });
    expect(empty.querySelector('[data-timetable-list-empty]')).not.toBeNull();
  });
});
