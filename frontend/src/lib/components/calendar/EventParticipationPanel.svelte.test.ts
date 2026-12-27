// @vitest-environment happy-dom
/**
 * "JE PARTICIPE" ON AN EVENT'S DETAIL (owner, 2026-12-24): nothing for an event with no registration,
 * the count for everyone, the button the organiser chose, the full session refused with the typed
 * sentence, the list for the organisers only. Every number and state is the SERVER's answer.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';
import { setLocale } from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';

const api = vi.hoisted(() => ({
  getParticipationState: vi.fn(),
  joinEvent: vi.fn(),
  joinSeries: vi.fn(),
  leaveEvent: vi.fn(),
  leaveSeries: vi.fn(),
  setEventReminder: vi.fn(),
  listParticipants: vi.fn(),
}));
vi.mock('$lib/calendar/eventParticipation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/calendar/eventParticipation')>()),
  ...api,
}));

import { SocialApiError } from '$lib/associations/api';
import EventParticipationPanel from './EventParticipationPanel.svelte';

let component: ReturnType<typeof mount> | null = null;

const STATE = {
  mode: 'simple',
  limit: 30,
  count: 12,
  full: false,
  joined: false,
  reminderMinutes: null,
  defaultReminderMinutes: null,
  canSeeList: false,
  over: false,
  linkedFormId: null,
  occurrence: '',
  sessions: null,
};

const SESSIONS = [
  { key: 't1000', startsAt: '2027-01-04T17:00:00.000Z', count: 4, full: false, joined: false },
  { key: 't2000', startsAt: '2027-01-11T17:00:00.000Z', count: 30, full: true, joined: false },
  { key: 't3000', startsAt: '2027-01-18T17:00:00.000Z', count: 0, full: false, joined: false },
];
const SERIES = { ...STATE, occurrence: 't1000', sessions: SESSIONS };

async function settle() {
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

async function render(occurrence?: string) {
  component = mount(EventParticipationPanel, {
    target: document.body,
    props: { eventId: 'ev-1', ...(occurrence !== undefined ? { occurrence } : {}) },
  });
  await settle();
}

const q = (sel: string) => document.querySelector<HTMLElement>(sel);

beforeEach(() => {
  vi.clearAllMocks();
  setLocale('fr', { reload: false });
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('EventParticipationPanel', () => {
  it('draws NOTHING for an event with no registration, and nothing while unread', async () => {
    api.getParticipationState.mockResolvedValue({ ...STATE, mode: 'none' });
    await render();
    expect(q('[data-event-participation]')).toBeNull();
  });

  it('shows the count against the limit and the "Je participe" button', async () => {
    api.getParticipationState.mockResolvedValue(STATE);
    await render();
    expect(q('[data-participation-count]')!.textContent).toBe(
      m.event_participation_seats({ count: 12, limit: 30 })
    );
    expect(q('[data-participation-join]')!.textContent).toContain(m.event_participation_join());
    expect(q('[data-participation-list-toggle]')).toBeNull();
  });

  it('joins, then draws what the server answered - with the reminder picker', async () => {
    api.getParticipationState.mockResolvedValue(STATE);
    api.joinEvent.mockResolvedValue({ ...STATE, count: 13, joined: true });
    await render();
    q('[data-participation-join]')!.click();
    await settle();
    expect(api.joinEvent).toHaveBeenCalledWith('ev-1', '');
    expect(q('[data-participation-leave]')).not.toBeNull();
    expect(q('[data-participation-join]')).toBeNull();
    expect(q('[data-participation-count]')!.textContent).toContain('13');
    expect(document.body.textContent).toContain(m.event_participation_reminder_none());
  });

  it('words a refused join from the typed code (the database said full), and re-reads the page', async () => {
    api.getParticipationState.mockResolvedValue(STATE);
    api.joinEvent.mockRejectedValue(new SocialApiError('x', 'EVENT_PARTICIPATION_FULL', 409));
    await render();
    api.getParticipationState.mockResolvedValue({ ...STATE, count: 30, full: true });
    q('[data-participation-join]')!.click();
    await settle();
    expect(document.body.textContent).toContain(m.event_participation_error_full());
    expect(q('[data-participation-full]')).not.toBeNull();
    expect(q('[data-participation-join]')).toBeNull();
  });

  it('a "form" event shows the count and where to register, never a second button', async () => {
    api.getParticipationState.mockResolvedValue({
      ...STATE,
      mode: 'form',
      limit: null,
      linkedFormId: 'f',
    });
    await render();
    expect(q('[data-participation-join]')).toBeNull();
    expect(document.body.textContent).toContain(m.event_participation_by_form());
  });

  it('gives the organisers - and only them - the list of names', async () => {
    api.getParticipationState.mockResolvedValue({ ...STATE, canSeeList: true });
    api.listParticipants.mockResolvedValue({
      count: 2,
      participants: [
        { userId: 'a', name: 'Alice Martin', joinedAt: '2026-12-20T10:00:00Z' },
        { userId: 'b', name: 'Bob Durand', joinedAt: '2026-12-21T10:00:00Z' },
      ],
    });
    await render();
    q('[data-participation-list-toggle]')!.click();
    await settle();
    expect(q('[data-participation-list]')!.textContent).toContain('Alice Martin');
    expect(q('[data-participation-list]')!.textContent).toContain('Bob Durand');
  });

  it('closes registration once the event has started', async () => {
    api.getParticipationState.mockResolvedValue({ ...STATE, over: true });
    await render();
    expect(q('[data-participation-join]')).toBeNull();
    expect(document.body.textContent).toContain(m.event_participation_over());
  });

  describe('a series: one registration per session, and the shortcut', () => {
    it('asks about the session it was opened on, then follows the one the server resolved', async () => {
      api.getParticipationState.mockResolvedValue(SERIES);
      await render('t1000');
      expect(api.getParticipationState).toHaveBeenCalledWith('ev-1', 't1000');
      api.joinEvent.mockResolvedValue({ ...SERIES, joined: true, count: 5 });
      q('[data-participation-join]')!.click();
      await settle();
      expect(api.joinEvent).toHaveBeenCalledWith('ev-1', 't1000');
    });

    it('opened with no session named, joins the session the server answered about, never a blank one', async () => {
      api.getParticipationState.mockResolvedValue(SERIES);
      await render();
      expect(api.getParticipationState).toHaveBeenCalledWith('ev-1', '');
      api.joinEvent.mockResolvedValue({ ...SERIES, joined: true });
      q('[data-participation-join]')!.click();
      await settle();
      expect(api.joinEvent).toHaveBeenCalledWith('ev-1', 't1000');
    });

    it('draws the session picker only for a series with several sessions left', async () => {
      api.getParticipationState.mockResolvedValue(STATE);
      await render();
      expect(q('#event-participation-session-ev-1')).toBeNull();
      expect(q('[data-participation-series]')).toBeNull();
      unmount(component!);
      document.body.innerHTML = '';
      api.getParticipationState.mockResolvedValue(SERIES);
      await render('t1000');
      expect(q('#event-participation-session-ev-1')).not.toBeNull();
    });

    it('"toutes les seances" joins every session in one call and says what stayed full', async () => {
      api.getParticipationState.mockResolvedValue(SERIES);
      api.joinSeries.mockResolvedValue({
        sessions: 3,
        joined: 2,
        alreadyIn: 0,
        full: 1,
        state: {
          ...SERIES,
          joined: true,
          sessions: SESSIONS.map((s) => ({ ...s, joined: !s.full })),
        },
      });
      await render('t1000');
      q('[data-participation-join-all]')!.click();
      await settle();
      expect(api.joinSeries).toHaveBeenCalledWith('ev-1', 't1000');
      expect(q('[data-participation-notice]')!.textContent).toBe(
        m.event_participation_series_partial({ full: 1 })
      );
      // Every open session is now taken: only the leave shortcut remains.
      expect(q('[data-participation-join-all]')).toBeNull();
      expect(q('[data-participation-leave-all]')).not.toBeNull();
    });

    it('leaves every upcoming session in one call', async () => {
      const joined = {
        ...SERIES,
        joined: true,
        sessions: SESSIONS.map((s) => ({ ...s, joined: true })),
      };
      api.getParticipationState.mockResolvedValue(joined);
      api.leaveSeries.mockResolvedValue({ left: 3, state: SERIES });
      await render('t1000');
      expect(q('[data-participation-join-all]')).toBeNull();
      q('[data-participation-leave-all]')!.click();
      await settle();
      expect(api.leaveSeries).toHaveBeenCalledWith('ev-1', 't1000');
      expect(q('[data-participation-leave-all]')).toBeNull();
      expect(q('[data-participation-join]')).not.toBeNull();
    });

    it('a session cancelled while the page is open: the refusal re-reads the default session, no error stays', async () => {
      api.getParticipationState.mockResolvedValue(SERIES);
      await render('t1000');
      api.joinEvent.mockRejectedValue(
        new SocialApiError('x', 'EVENT_PARTICIPATION_BAD_OCCURRENCE', 400)
      );
      api.getParticipationState.mockImplementation(async (_id: string, occ: string) => {
        if (occ === 't1000')
          throw new SocialApiError('x', 'EVENT_PARTICIPATION_BAD_OCCURRENCE', 400);
        return { ...SERIES, occurrence: 't3000', sessions: SESSIONS.slice(1) };
      });
      q('[data-participation-join]')!.click();
      await settle();
      expect(api.getParticipationState).toHaveBeenLastCalledWith('ev-1', '');
      expect(q('[data-event-participation]')).not.toBeNull();
      api.joinEvent.mockResolvedValue({ ...SERIES, occurrence: 't3000', joined: true });
      q('[data-participation-join]')!.click();
      await settle();
      expect(api.joinEvent).toHaveBeenLastCalledWith('ev-1', 't3000');
    });

    it('opened on a session that no longer exists, the panel follows the default one', async () => {
      api.getParticipationState.mockImplementation(async (_id: string, occ: string) => {
        if (occ === 't9') throw new SocialApiError('x', 'EVENT_PARTICIPATION_BAD_OCCURRENCE', 400);
        return SERIES;
      });
      await render('t9');
      expect(q('[data-event-participation]')).not.toBeNull();
    });

    it('draws no series shortcut for a single event', async () => {
      api.getParticipationState.mockResolvedValue(STATE);
      await render();
      expect(q('[data-participation-join-all]')).toBeNull();
      expect(q('[data-participation-leave-all]')).toBeNull();
    });
  });
});
