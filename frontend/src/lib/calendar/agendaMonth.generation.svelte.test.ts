// @vitest-environment happy-dom
/**
 * A CHUNK THAT LEFT BEFORE A RELOAD MUST NOT LAND AFTER IT (review of the phone agenda, 2026-12-21).
 *
 * `loadMore` asks for months 3-5 under space A; the reader switches to space B and `reload` reads
 * months 0-2 under B; A's late answer would then be merged and `loadedMonths` would claim months
 * 3-5 for B, which were never fetched. The window counts its reloads and a step answers only the
 * window it was asked in.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssociationCalendarFeedEvent } from '$lib/associations/api';

vi.mock('$lib/utils/viewport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/viewport')>()),
  isScheduleAgendaViewport: () => true,
  onViewportChange: () => () => {},
}));
vi.mock('$lib/calendar/agendaCopy', () => ({
  readAgendaWindow: async (_key: string, load: () => Promise<AssociationCalendarFeedEvent[]>) => ({
    events: await load(),
    fromCopy: false,
  }),
}));

import { flushSync, mount, unmount } from 'svelte';
import {
  rollingWindowEnd,
  type AgendaMonthContext,
  type AgendaMonthState,
} from './agendaMonth.svelte';
import Harness from './AgendaMonthHarness.test.svelte';

const mounted: ReturnType<typeof mount>[] = [];
function createAgendaMonth(ctx: AgendaMonthContext): AgendaMonthState {
  let store!: AgendaMonthState;
  mounted.push(
    mount(Harness, {
      target: document.body,
      props: { ctx, onReady: (s: AgendaMonthState) => (store = s) },
    })
  );
  flushSync();
  return store;
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const ev = (id: string) => ({ id, title: id }) as unknown as AssociationCalendarFeedEvent;

interface Pending {
  range: { from: string; to: string };
  resolve: (events: AssociationCalendarFeedEvent[]) => void;
}

afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
});

describe('the rolling window across a reload', () => {
  it('drops a chunk that was asked for before the reload and answers after it', async () => {
    const pending: Pending[] = [];
    const month = createAgendaMonth({
      copyKey: () => 'feed',
      load: (range) => new Promise((resolve) => pending.push({ range, resolve })),
    });

    void month.reload();
    pending[0].resolve([ev('A-now')]);
    await settle();
    const generation = month.rolling!.generation;
    expect(month.events.map((e) => e.id)).toEqual(['A-now']);

    month.rolling!.loadMore(); // months 3-5 of space A, left on the wire
    await settle();
    expect(pending).toHaveLength(2);
    expect(month.rolling!.loadingMore).toBe(true);

    void month.reload(); // the reader changed the filter: months 0-2 of space B
    await settle();
    expect(month.rolling!.generation).toBe(generation + 1);
    pending[2].resolve([ev('B-now')]);
    await settle();

    pending[1].resolve([ev('A-late')]); // A's answer, far too late
    await settle();

    expect(month.events.map((e) => e.id)).toEqual(['B-now']);
    expect(month.rolling!.loadingMore).toBe(false);
    // Only B's three months count as loaded: the late chunk did not add its three.
    expect(month.rolling!.to.getTime()).toBe(rollingWindowEnd(month.rolling!.from, 3).getTime());
  });

  it('drops a reload that a newer reload overtook, and keeps the spinner for the newer one', async () => {
    const pending: Pending[] = [];
    const month = createAgendaMonth({
      copyKey: () => 'feed',
      load: (range) => new Promise((resolve) => pending.push({ range, resolve })),
    });
    void month.reload();
    void month.reload();
    await settle();
    pending[1].resolve([ev('newer')]);
    await settle();
    pending[0].resolve([ev('older')]);
    await settle();
    expect(month.events.map((e) => e.id)).toEqual(['newer']);
    expect(month.loading).toBe(false);
  });

  it('knows the real today, which the 05:00 day rule may put a day behind the window start', () => {
    const month = createAgendaMonth({ copyKey: () => 'feed', load: async () => [] });
    const t = month.rolling!.today;
    expect([t.getHours(), t.getMinutes()]).toEqual([0, 0]);
  });
});
