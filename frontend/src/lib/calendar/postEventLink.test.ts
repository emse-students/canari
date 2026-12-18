import { beforeEach, describe, expect, it, vi } from 'vitest';

type Lookup = (id: string) => Promise<unknown>;
let lookup: Lookup = async () => ({ linkedEvent: null });
let byId: Lookup = async () => event;
vi.mock('$lib/associations/api', () => ({
  getCalendarEventLinkedToPost: (id: string) => lookup(id),
  getCalendarEventById: (id: string) => byId(id),
}));
vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), w: vi.fn() } }));

import { Log } from '$lib/utils/Log';
import { ApiRefusalError } from '$lib/utils/apiRefusal';
import {
  eventParamOf,
  fromPostOf,
  openEventById,
  openEventLinkedToPost,
  postEventHref,
} from './postEventLink';

function fakeAgenda(scheduleLayout = false) {
  const calls: string[] = [];
  return {
    calls,
    scheduleLayout,
    rolling: scheduleLayout ? {} : null,
    focusDate: new Date(2026, 0, 1),
    selectedDay: 4 as number | null,
    reload: vi.fn(async () => void calls.push('reload')),
    openDetail: vi.fn(() => void calls.push('open')),
  };
}

const event = { id: 'e1', startsAt: '2026-12-15T19:00:00.000Z' };

describe('postEventLink', () => {
  beforeEach(() => {
    lookup = async () => ({ linkedEvent: null });
  });

  it('the chip leads to the global agenda with the post id, encoded', () => {
    expect(postEventHref('p 1')).toBe('/calendar?fromPost=p%201');
  });

  it('reads fromPost from a URL', () => {
    expect(fromPostOf(new URL('http://x/calendar?fromPost=%20p1 '))).toBe('p1');
    expect(fromPostOf(new URL('http://x/calendar'))).toBe('');
  });

  it('opens the linked event, regardless of filters', async () => {
    lookup = async () => ({ linkedEvent: event });
    const a = fakeAgenda();
    expect(await openEventLinkedToPost(a as never, 'p1')).toBe(true);
    expect(a.openDetail).toHaveBeenCalledWith(event);
    expect(a.reload).not.toHaveBeenCalled();
  });

  it('showItsMonth moves the grid to the event month and reloads BEFORE opening', async () => {
    lookup = async () => ({ linkedEvent: event });
    const a = fakeAgenda();
    await openEventLinkedToPost(a as never, 'p1', { showItsMonth: true });
    expect(a.focusDate.getMonth()).toBe(11);
    expect(a.selectedDay).toBeNull();
    expect(a.calls).toEqual(['reload', 'open']);
  });

  it('leaves the phone rolling window where it is, but still loads it before opening', async () => {
    lookup = async () => ({ linkedEvent: event });
    const a = fakeAgenda(true);
    await openEventLinkedToPost(a as never, 'p1', { showItsMonth: true });
    expect(a.focusDate.getMonth()).toBe(0);
    expect(a.selectedDay).toBe(4);
    expect(a.calls).toEqual(['reload', 'open']);
  });

  it('opens nothing when the post links no visible event', async () => {
    lookup = async () => ({ linkedEvent: null });
    const a = fakeAgenda();
    expect(await openEventLinkedToPost(a as never, 'p1')).toBe(false);
    expect(a.openDetail).not.toHaveBeenCalled();
  });

  it('opens nothing when the lookup fails', async () => {
    lookup = async () => {
      throw new Error('403');
    };
    const a = fakeAgenda();
    expect(await openEventLinkedToPost(a as never, 'p1')).toBe(false);
    expect(a.openDetail).not.toHaveBeenCalled();
  });

  it('reads ?event= from a URL, trimmed', () => {
    expect(eventParamOf(new URL('http://x/calendar?event=%20e1 '))).toBe('e1');
    expect(eventParamOf(new URL('http://x/calendar'))).toBe('');
  });

  describe('openEventById (an event notice or push)', () => {
    beforeEach(() => {
      byId = async () => event;
    });

    it('moves the grid to the event month, reloads, then opens its detail', async () => {
      const a = fakeAgenda();
      expect(await openEventById(a as never, 'e1', { showItsMonth: true })).toBe(true);
      expect(a.focusDate.getMonth()).toBe(11);
      expect(a.calls).toEqual(['reload', 'open']);
      expect(a.openDetail).toHaveBeenCalledWith(event);
    });

    it('opens nothing for an event the server does not show (deleted or unseen)', async () => {
      byId = async () => {
        throw new ApiRefusalError(404, null, 'event not found');
      };
      const a = fakeAgenda();
      expect(await openEventById(a as never, 'e1', { showItsMonth: true })).toBe(false);
      expect(a.openDetail).not.toHaveBeenCalled();
      expect(a.reload).not.toHaveBeenCalled();
    });

    it('treats a 400 (not an id) like the 404, without a warning', async () => {
      byId = async () => {
        throw new ApiRefusalError(400, null, 'bad id');
      };
      vi.mocked(Log.w).mockClear();
      const a = fakeAgenda();
      expect(await openEventById(a as never, 'nope')).toBe(false);
      expect(Log.w).not.toHaveBeenCalled();
    });

    it('opens nothing when the read fails for another reason', async () => {
      byId = async () => {
        throw new Error('offline');
      };
      const a = fakeAgenda();
      expect(await openEventById(a as never, 'e1')).toBe(false);
      expect(a.openDetail).not.toHaveBeenCalled();
    });
  });
});
