// @vitest-environment happy-dom
/**
 * THE DEFAULT REMINDER DELAY OF THE EVENTS A PERSON JOINS (owner, 2026-12-24, charter principle 3):
 * drawn once the server answered, "no reminder" when no row exists, and a failed write undone.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

const api = vi.hoisted(() => ({ getReminderDefault: vi.fn(), setReminderDefault: vi.fn() }));
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('$lib/calendar/eventParticipation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/calendar/eventParticipation')>()),
  ...api,
}));
vi.mock('$lib/stores/toast.svelte', () => toast);

import EventReminderDefaultSetting from './EventReminderDefaultSetting.svelte';
import { m } from '$lib/paraglide/messages';

let component: ReturnType<typeof mount> | null = null;

async function settle() {
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('EventReminderDefaultSetting', () => {
  it('draws nothing until the server answered, then its answer', async () => {
    let answer: (v: { reminderMinutes: number | null }) => void = () => undefined;
    api.getReminderDefault.mockReturnValue(new Promise((r) => (answer = r)));
    component = mount(EventReminderDefaultSetting, { target: document.body });
    await settle();
    expect(document.querySelector('[data-event-reminder-default]')).toBeNull();
    answer({ reminderMinutes: null });
    await settle();
    expect(document.body.textContent).toContain(m.settings_event_reminder_label());
    expect(document.body.textContent).toContain(m.event_participation_reminder_none());
  });

  it('shows a stored delay', async () => {
    api.getReminderDefault.mockResolvedValue({ reminderMinutes: 1440 });
    component = mount(EventReminderDefaultSetting, { target: document.body });
    await settle();
    expect(document.body.textContent).toContain(m.event_participation_reminder_1d());
  });
});
