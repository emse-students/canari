// @vitest-environment happy-dom
/**
 * THE LESSON CARD'S PERSONAL ACTIONS: a lesson before the age-out edge keeps its note but cannot be hidden
 * (the layer would drop the hide), and the note field shows its limit with a counter instead of cutting.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const edge = vi.hoisted(() => ({ past: false }));
vi.mock('$lib/timetable/personalLayerSync', () => ({ isBeforeAgeEdge: () => edge.past }));
vi.mock('$lib/timetable/personalLayerStore.svelte', () => ({
  colourOverrides: () => ({}),
  hideSession: vi.fn(),
  isAnnotatable: () => true,
  noteOfEvent: () => null,
  ownSlotIdOf: () => null,
  removeOwnSlot: vi.fn(),
  setNote: vi.fn(),
}));

import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { MAX_NOTE } from '$lib/timetable/personalLayer';
import type { CalEvent } from '$lib/timetable/timetableLogic';
import TimetableEventDetail from './TimetableEventDetail.svelte';

const EVENT = {
  key: 'k',
  linkId: 'l1',
  linkName: 'EDT',
  color: '#000',
  uid: 'u',
  occ: 't',
  title: 'Maths',
  allDay: false,
  start: new Date('2026-12-21T08:00:00Z'),
  end: new Date('2026-12-21T10:00:00Z'),
  room: null,
  description: null,
  teacher: null,
} as CalEvent;

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function render() {
  app = mount(TimetableEventDetail, { target: document.body, props: { event: EVENT } });
  flushSync();
}

describe('the lesson card actions', () => {
  it('offers the hide on a lesson inside the layer window', () => {
    edge.past = false;
    render();
    const hide = document.querySelector<HTMLButtonElement>('[data-layer-hide]')!;
    expect(hide.disabled).toBe(false);
  });

  it('greys the hide out, with its reason, on a lesson before the age-out edge', () => {
    edge.past = true;
    render();
    const hide = document.querySelector<HTMLButtonElement>('[data-layer-hide]')!;
    expect(hide.disabled).toBe(true);
    expect(hide.title).toBe(m.timetable_layer_hide_past());
  });

  it('shows the note limit as a counter', () => {
    edge.past = false;
    render();
    const counter = document.querySelector('[data-layer-note-counter]')!;
    expect(counter.textContent?.trim()).toBe(
      m.timetable_layer_note_counter({ count: 0, max: MAX_NOTE })
    );
  });
});
