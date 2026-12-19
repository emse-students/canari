// @vitest-environment happy-dom
/**
 * THE AGENDA'S COLUMN, DETAIL AND PHONE MONTH. The notification deep link (`?event=`) lands on
 * `agenda.detailEvent`; the right column shows that event with "<- A venir" to go back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import { setLocale } from '$lib/paraglide/runtime';

vi.mock('$lib/associations/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/associations/api')>()),
  getPostLinkedToCalendarEvent: vi.fn().mockResolvedValue({ linkedPost: null }),
  listEventCoOrganisers: vi.fn().mockResolvedValue([]),
}));

import AgendaDetailPane from './AgendaDetailPane.svelte';
import AgendaMiniMonth from './AgendaMiniMonth.svelte';
import AgendaUpcoming from './AgendaUpcoming.svelte';

const mounted: ReturnType<typeof mount>[] = [];
beforeEach(() => setLocale('en', { reload: false }));
afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
});

function event(id: string, title: string, day: number, kind = 'event') {
  return {
    id,
    title,
    description: null,
    startsAt: `2026-12-${String(day).padStart(2, '0')}T19:00:00`,
    endsAt: null,
    kind,
    presentation: 'association',
    status: 'validated',
    coOwners: [],
    associationId: 'assoc-1',
    associationName: 'Cercle',
    associationSlug: 'cercle',
    associationColor: null,
    associationLogoUrl: null,
  } as unknown as AssociationCalendarFeedEvent;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- one helper mounts components of different props
function render(component: Component<any>, props: Record<string, unknown>) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(mount(component, { target, props }));
  flushSync();
  return target;
}

describe('AgendaUpcoming', () => {
  it('groups by day from the first day, drops breaks, and opens an event on click', () => {
    const onEventClick = vi.fn();
    const events = [
      event('a', 'Early', 3),
      event('b', 'Late', 20),
      event('c', 'Holidays', 21, 'break'),
    ];
    const root = render(AgendaUpcoming, {
      events,
      fromDay: new Date(2026, 11, 10),
      toDay: new Date(2026, 11, 31),
      onEventClick,
      emptyText: 'nothing',
    });
    expect(root.textContent).toContain('Late');
    expect(root.textContent).not.toContain('Early');
    expect(root.textContent).not.toContain('Holidays');
    root.querySelector<HTMLButtonElement>('li button')!.click();
    expect(onEventClick).toHaveBeenCalledWith(events[1]);
  });

  it('says so when nothing is planned', () => {
    const root = render(AgendaUpcoming, {
      events: [],
      fromDay: new Date(2026, 11, 10),
      toDay: new Date(2026, 11, 31),
      onEventClick: () => {},
      emptyText: 'nothing planned',
    });
    expect(root.textContent).toContain('nothing planned');
  });
});

describe('AgendaDetailPane', () => {
  it('shows the event a deep link opened and gives the list back on "A venir"', () => {
    const onBack = vi.fn();
    const root = render(AgendaDetailPane, {
      event: event('x', 'Deep linked', 12),
      canEdit: false,
      canDelete: false,
      onBack,
      onEdit: () => {},
      onDelete: () => {},
    });
    expect(root.querySelector('[data-agenda-detail]')!.textContent).toContain('Deep linked');
    root.querySelector<HTMLButtonElement>('[data-agenda-detail] > button')!.click();
    expect(onBack).toHaveBeenCalled();
  });
});

describe('AgendaMiniMonth', () => {
  const props = {
    focusDate: new Date(2026, 11, 1),
    events: [1, 2, 3, 4, 5].map((n) => event(`e${n}`, `E${n}`, 10)),
    selectedDay: 10,
    onSelect: () => {},
    onToggleFold: () => {},
  };

  it('draws at most three bars and "+N" for the rest', () => {
    const root = render(AgendaMiniMonth, { ...props, folded: false });
    const cell = root.querySelector('[role="gridcell"][aria-label^="10"]')!;
    expect(cell.querySelectorAll('i')).toHaveLength(3);
    expect(cell.textContent).toContain('+2');
  });

  it('folds onto the week of the selected day', () => {
    const open = render(AgendaMiniMonth, { ...props, folded: false });
    const folded = render(AgendaMiniMonth, { ...props, folded: true });
    expect(open.querySelectorAll('[role="gridcell"]').length).toBe(31);
    // 10 December 2026 is a Thursday: its Monday-first week holds 7 days, 2 of them in the month's
    // first row... here the week of the 7th..13th.
    expect(folded.querySelectorAll('[role="gridcell"]')).toHaveLength(7);
    expect(folded.querySelector('[role="gridcell"][aria-label^="10"]')).not.toBeNull();
  });
});
