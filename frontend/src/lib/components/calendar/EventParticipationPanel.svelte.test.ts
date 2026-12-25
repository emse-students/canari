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
  leaveEvent: vi.fn(),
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
};

async function settle() {
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

async function render() {
  component = mount(EventParticipationPanel, { target: document.body, props: { eventId: 'ev-1' } });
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
});
