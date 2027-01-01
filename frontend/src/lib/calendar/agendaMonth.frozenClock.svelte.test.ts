// @vitest-environment happy-dom
/**
 * THE AGENDA OPENS ON THE PAGE'S CLOCK, NOT THE MACHINE'S.
 *
 * `SvelteDate` extends the `Date` that existed when `svelte/reactivity` loaded, so a bare
 * `new SvelteDate()` reads the real wall clock whatever a later `Date` override says. The demo
 * freezes `Date` (`demo/clock.ts`) and its agenda shot waits for "Decembre 2026": on the desktop
 * shape the month came from that bare call, so the shot failed as soon as the real date left
 * December 2026 (measured 2026-12-31 at 23:35Z, Paris already in 2027). The state now reads
 * `Date.now()`, which the override does reach.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/viewport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/viewport')>()),
  isScheduleAgendaViewport: () => false,
  onViewportChange: () => () => {},
}));

import { flushSync, mount, unmount } from 'svelte';
import { DEMO_NOW_MS, freezeClock } from '$lib/demo/clock';
import type { AgendaMonthContext, AgendaMonthState } from './agendaMonth.svelte';
import Harness from './AgendaMonthHarness.test.svelte';

const RealDate = Date;
const mounted: ReturnType<typeof mount>[] = [];

afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
  globalThis.Date = RealDate;
});

describe('the month the agenda opens on', () => {
  it('follows a frozen Date, so a demo shot never depends on the real day', () => {
    freezeClock();
    const ctx: AgendaMonthContext = { copyKey: () => 'feed', load: async () => [] };
    let store!: AgendaMonthState;
    mounted.push(
      mount(Harness, {
        target: document.body,
        props: { ctx, onReady: (s: AgendaMonthState) => (store = s) },
      })
    );
    flushSync();

    expect(store.focusDate.getTime()).toBe(DEMO_NOW_MS);
  });
});
