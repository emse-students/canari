// @vitest-environment happy-dom
/**
 * THE AGENDA POSTER'S INTERACTIONS (owner, 2026-12-18): an event block opens its event, "+ ajouter"
 * exists only when the PAGE grants it (it passes the callback only to a reader who may create), and
 * a click on the cell still just selects the day.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import { setLocale } from '$lib/paraglide/runtime';
import MonthCalendarGridRich from './MonthCalendarGridRich.svelte';

const mounted: ReturnType<typeof mount>[] = [];
beforeEach(() => setLocale('en', { reload: false }));
afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
});

const EVENT = {
  id: 'ev-1',
  title: 'Gala',
  description: null,
  startsAt: '2026-12-10T19:00:00',
  endsAt: null,
  kind: 'event',
  presentation: 'association',
  status: 'validated',
  coOwners: [],
  associationId: 'assoc-1',
  associationName: 'Cercle',
  associationSlug: 'cercle',
  associationColor: null,
  associationLogoUrl: null,
} as unknown as AssociationCalendarFeedEvent;

function render(props: Record<string, unknown>): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(
    mount(MonthCalendarGridRich, {
      target,
      props: { focusDate: new Date(2026, 11, 15), events: [EVENT], ...props },
    })
  );
  flushSync();
  return target;
}

describe('MonthCalendarGridRich in the agenda page', () => {
  it('draws no "+ add" unless the page passes the callback', () => {
    expect(render({}).querySelectorAll('[data-add-day]')).toHaveLength(0);
  });

  it('draws one per day when granted, and reports the day of the month', () => {
    const onAddDay = vi.fn();
    const root = render({ onAddDay });
    expect(root.querySelectorAll('[data-add-day]')).toHaveLength(31);
    root.querySelector<HTMLButtonElement>('[data-add-day="12"]')!.click();
    expect(onAddDay).toHaveBeenCalledWith(12);
  });

  it('puts "+ add" in the day-number band, never at the cell foot over an event title', () => {
    const btn = render({ onAddDay: vi.fn() }).querySelector<HTMLElement>('[data-add-day="10"]')!;
    const cls = btn.className;
    expect(cls).toMatch(/(^|\s)top-0\.5(\s|$)/);
    expect(cls).not.toMatch(/(^|\s)bottom-/);
  });

  it('opens the event from its block, and does not select the day by the same click', () => {
    const onEventClick = vi.fn();
    const root = render({ onEventClick, selectedDay: null });
    const block = [...root.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Gala')
    )!;
    block.click();
    flushSync();
    expect(onEventClick).toHaveBeenCalledWith(EVENT);
    expect(root.querySelector('[role="gridcell"][aria-selected="true"]')).toBeNull();
  });

  it('keeps a plain block (no button) when no callback is given, and the day still selects', () => {
    const root = render({});
    expect([...root.querySelectorAll('button')].some((b) => b.textContent?.includes('Gala'))).toBe(
      false
    );
    root.querySelector<HTMLButtonElement>('[data-day="10"] button')!.click();
    flushSync();
    expect(root.querySelector('[data-day="10"]')!.getAttribute('aria-selected')).toBe('true');
  });

  it('marks today by its number alone: no ring around the cell', () => {
    const now = new Date();
    const root = render({ focusDate: now, events: [] });
    expect(root.querySelector('[data-today]')).toBeNull();
  });
});
