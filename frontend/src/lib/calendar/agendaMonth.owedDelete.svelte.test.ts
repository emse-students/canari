// @vitest-environment happy-dom
/**
 * THE AGENDA STORE LABELS AN OWED EVENT DELETE and reloads when the server refuses one: the wiring
 * of `markOwedEventDeletes` and `onEventDeleteRefused` into `createAgendaMonth`, which the owed-write
 * tests alone cannot see move or vanish.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssociationCalendarFeedEvent } from '$lib/associations/api';

vi.mock('$lib/utils/viewport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/viewport')>()),
  isScheduleAgendaViewport: () => false,
  onViewportChange: () => () => {},
}));
const h = vi.hoisted(() => ({ deleteEvent: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: vi.fn() }));
vi.mock('$lib/associations/api', async (orig) => ({
  ...(await orig<typeof import('$lib/associations/api')>()),
  deleteAssociationCalendarEvent: h.deleteEvent,
}));
vi.mock('$lib/utils/chat/channelCrypto', () => ({}));
vi.mock('$lib/utils/chat/messaging', () => ({ liveSalonSendIds: () => new Set() }));
vi.mock('$lib/calendar/agendaCopy', () => ({
  readAgendaWindow: async (_key: string, load: () => Promise<AssociationCalendarFeedEvent[]>) => ({
    events: await load(),
    fromCopy: false,
  }),
}));

import { flushSync, mount, unmount } from 'svelte';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { oweWrite, resetOwedWritesForTest } from '$lib/utils/chat/owedWrites';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { registerOwedWriteHandlers } from '$lib/utils/chat/owedWriteHandlers';
import { OWED_EVENT_DELETE, tapEventDelete } from '$lib/associations/eventDeleteWritesOwed';
import { m } from '$lib/paraglide/messages';
import type { AgendaMonthContext, AgendaMonthState } from './agendaMonth.svelte';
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
const ev = (id: string) =>
  ({ id, associationId: 'a1', title: `T-${id}` }) as unknown as AssociationCalendarFeedEvent;

afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  localStorage.clear();
});

describe('the agenda store and an owed event delete', () => {
  it('labels the event whose delete is owed and leaves the others as they are', async () => {
    localStorage.clear();
    setCurrentUserId('Member-1');
    oweWrite('Member-1', { kind: OWED_EVENT_DELETE, target: 'a1:e1', payload: {} });
    const month = createAgendaMonth({
      copyKey: () => 'feed',
      load: async () => [ev('e1'), ev('e2')],
    });
    await month.reload();
    await settle();
    expect(month.events.map((e) => e.title)).toEqual([
      m.asso_calendar_delete_pending_title({ title: 'T-e1' }),
      'T-e2',
    ]);
  });

  it('reloads the window when the server refuses an owed delete (the event is back)', async () => {
    localStorage.clear();
    resetOwedWritesForTest({ handlers: true });
    registerOwedWriteHandlers();
    setCurrentUserId('Member-1');
    const load = vi.fn(async () => [ev('e1')]);
    const month = createAgendaMonth({ copyKey: () => 'feed', load });
    await month.reload();
    load.mockClear();
    h.deleteEvent.mockImplementationOnce(() =>
      Promise.reject(new ApiRefusalError(409, 'EVENT_DELETE_STALE', 'stale'))
    );
    const result = await tapEventDelete('Member-1', {
      associationId: 'a1',
      id: 'e1',
      title: 'T-e1',
      startsAt: '2026-12-30T19:00:00.000Z',
    });
    await settle();
    expect(result).toBe('dropped');
    expect(load).toHaveBeenCalledTimes(1);
    expect(month.events.map((e) => e.title)).toEqual(['T-e1']);
  });
});
