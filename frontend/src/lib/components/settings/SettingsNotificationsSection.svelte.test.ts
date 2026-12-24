// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { registerOwedHandler, resetOwedWritesForTest } from '$lib/utils/chat/owedWrites';
import {
  deliverPreferences,
  OWED_NOTIFICATION_PREFERENCES,
} from '$lib/notifications/preferencesWritesOwed';

const api = vi.hoisted(() => ({
  fetchNotificationPreferences: vi.fn(),
  saveDisabledCategories: vi.fn(),
}));
vi.mock('$lib/notifications/preferencesApi', () => api);
const suggestions = vi.hoisted(() => ({ resetSuggestions: vi.fn() }));
vi.mock('$lib/follows/suggestions.svelte', () => suggestions);
// The reduced-bells list is its own component with its own test; here it only has to be quiet.
vi.mock('$lib/follows/bell', () => ({
  listReducedBells: vi.fn(() => Promise.resolve([])),
  setBellLevel: vi.fn(),
}));

import SettingsNotificationsSection from './SettingsNotificationsSection.svelte';
import { notificationPreferences } from '$lib/stores/notificationPreferences.svelte';
import {
  NOTIFICATION_CATEGORIES,
  PUSH_ONLY_CATEGORIES,
  SWITCHED_ELSEWHERE_CATEGORIES,
} from '$lib/notifications/categories';
import { m } from '$lib/paraglide/messages';

let component: ReturnType<typeof mount> | null = null;

async function settle() {
  for (let i = 0; i < 5; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

const switchOf = (category: string) =>
  document.querySelector<HTMLInputElement>(`[data-category="${category}"] input[type="checkbox"]`)!;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedHandler(OWED_NOTIFICATION_PREFERENCES, (entry, userId) =>
    deliverPreferences(entry, userId)
  );
  setCurrentUserId('signed-in-account');
  notificationPreferences.reset();
  // The screen is reached only signed in: the sign-in bound the store before it could open.
  notificationPreferences.bind('signed-in-account', { offline: false });
  api.fetchNotificationPreferences.mockResolvedValue({
    disabled: [],
    unknownDisabled: [],
    pushEnabled: [],
    groupLevels: {},
    groupCalls: {},
  });
  api.saveDisabledCategories.mockResolvedValue(undefined);
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

async function render() {
  component = mount(SettingsNotificationsSection, { target: document.body });
  await settle();
}

describe('SettingsNotificationsSection', () => {
  it('draws one switch per category, all on by default (bar the push-only ones)', async () => {
    await render();
    const drawn = NOTIFICATION_CATEGORIES.filter(
      (c) => !PUSH_ONLY_CATEGORIES.includes(c) && !SWITCHED_ELSEWHERE_CATEGORIES.includes(c)
    );
    expect(document.querySelectorAll('[data-category] input[type="checkbox"]')).toHaveLength(
      drawn.length
    );
    for (const c of drawn) {
      expect(switchOf(c).checked).toBe(true);
    }
  });

  it('shows the account state the server returned', async () => {
    api.fetchNotificationPreferences.mockResolvedValue({
      disabled: ['posts'],
      unknownDisabled: [],
      pushEnabled: [],
      groupLevels: {},
      groupCalls: {},
    });
    await render();
    expect(switchOf('posts').checked).toBe(false);
    expect(switchOf('messages').checked).toBe(true);
  });

  it('writes the choice to the server when a switch is flipped', async () => {
    await render();
    switchOf('reactions').click();
    await settle();
    expect(api.saveDisabledCategories).toHaveBeenCalledWith(['reactions'], [], []);
    expect(switchOf('reactions').checked).toBe(false);
  });

  it('a Suggestions change forgets the follow suggestions read for the old choice; another does not', async () => {
    await render();
    switchOf('reactions').click();
    await settle();
    expect(suggestions.resetSuggestions).not.toHaveBeenCalled();
    switchOf('suggestions').click();
    await settle();
    expect(suggestions.resetSuggestions).toHaveBeenCalledTimes(1);
  });

  it('draws the push of Suggestions apart, off by default; turning it on writes the push and keeps the app switch on', async () => {
    await render();
    const push = document.querySelector<HTMLInputElement>(
      '[data-category-push="suggestions"] input[type="checkbox"]'
    )!;
    expect(push.checked).toBe(false);
    // Switch on the right, like its neighbours (no icon tile in Notifications).
    expect(push.closest('label')?.lastElementChild).toBe(push.parentElement);
    expect(switchOf('suggestions').checked).toBe(true);
    push.click();
    await settle();
    expect(api.saveDisabledCategories).toHaveBeenLastCalledWith([], [], ['suggestions']);
    expect(switchOf('suggestions').checked).toBe(true);
    // One gesture switches both off.
    switchOf('suggestions').click();
    await settle();
    expect(api.saveDisabledCategories).toHaveBeenLastCalledWith(['suggestions'], [], []);
    expect(
      document.querySelector<HTMLInputElement>(
        '[data-category-push="suggestions"] input[type="checkbox"]'
      )!.checked
    ).toBe(false);
  });

  it('draws New bookings as ONE push switch, off by default, and turning it on writes only the opt-in', async () => {
    await render();
    const push = document.querySelector<HTMLInputElement>(
      '[data-category-push="booking_managers"] input[type="checkbox"]'
    )!;
    expect(push.checked).toBe(false);
    // No separate in-app switch: the bell row follows the same single choice.
    expect(switchOf('booking_managers')).toBeNull();
    push.click();
    await settle();
    expect(api.saveDisabledCategories).toHaveBeenLastCalledWith([], [], ['booking_managers']);
  });

  it('draws the MiGallery photos notice as ONE push switch, off by default (N1)', async () => {
    await render();
    const push = document.querySelector<HTMLInputElement>(
      '[data-category-push="gallery"] input[type="checkbox"]'
    )!;
    expect(push.checked).toBe(false);
    expect(switchOf('gallery')).toBeNull();
    push.click();
    await settle();
    expect(api.saveDisabledCategories).toHaveBeenLastCalledWith([], [], ['gallery']);
  });

  it('never draws the referents activity switch: it lives on their own page (owner, 2026-12-19)', async () => {
    await render();
    expect(SWITCHED_ELSEWHERE_CATEGORIES).toContain('referent_activity');
    expect(document.querySelector('[data-category="referent_activity"]')).toBeNull();
    expect(document.querySelector('[data-category-push="referent_activity"]')).toBeNull();
  });

  it('puts the switch back and says so when the write fails', async () => {
    api.saveDisabledCategories.mockRejectedValueOnce(
      new ApiRefusalError(400, null, 'notification-preferences (400)')
    );
    await render();
    switchOf('forms').click();
    await settle();
    expect(switchOf('forms').checked).toBe(true);
    expect(document.body.textContent).toContain(m.settings_notifications_save_error());
  });

  it('keeps the switch and says the choice is kept when the link is down', async () => {
    api.saveDisabledCategories.mockRejectedValueOnce(
      new TransportFailureError(new TypeError('Failed to fetch'))
    );
    await render();
    switchOf('forms').click();
    await settle();
    expect(switchOf('forms').checked).toBe(false);
    expect(document.body.textContent).toContain(m.settings_notifications_owed());
    expect(document.body.textContent).not.toContain(m.settings_notifications_save_error());
  });

  it('says so when the choices cannot be loaded', async () => {
    api.fetchNotificationPreferences.mockRejectedValue(new Error('503'));
    await render();
    expect(document.body.textContent).toContain(m.settings_notifications_load_error());
  });
});

describe('the load banner follows the store', () => {
  it('goes away once a later read answers, though the first one failed', async () => {
    api.fetchNotificationPreferences.mockRejectedValueOnce(new Error('503'));
    await render();
    expect(document.body.textContent).toContain(m.settings_notifications_load_error());
    api.fetchNotificationPreferences.mockResolvedValueOnce({
      disabled: [],
      unknownDisabled: [],
      pushEnabled: [],
      groupLevels: {},
      groupCalls: {},
    });
    await notificationPreferences.load();
    await settle();
    expect(document.body.textContent).not.toContain(m.settings_notifications_load_error());
  });
});

describe('the load banner while the opening read is in flight', () => {
  it('is not drawn from an earlier failure while the retry the screen starts is still running', async () => {
    api.fetchNotificationPreferences.mockRejectedValueOnce(new Error('503'));
    await notificationPreferences.load();
    expect(notificationPreferences.readFailed).toBe(true);

    api.fetchNotificationPreferences.mockReturnValueOnce(new Promise(() => {}));
    await render();
    expect(document.body.textContent).not.toContain(m.settings_notifications_load_error());
  });
});
