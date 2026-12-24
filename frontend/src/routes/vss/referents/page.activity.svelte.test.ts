// @vitest-environment happy-dom
/**
 * THE REFERENTS' HOME DRAWS THE ONE SWITCH of the neutral "new activity" push (owner, 2026-12-19): ON
 * until switched off (owner, 2026-12-23), and switching it off writes it into the disabled set.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const prefs = vi.hoisted(() => ({
  fetchNotificationPreferences: vi.fn(),
  saveDisabledCategories: vi.fn(),
}));
vi.mock('$lib/notifications/preferencesApi', () => prefs);
const referent = vi.hoisted(() => ({
  listMySchemes: vi.fn(),
  appendTeamEntry: vi.fn(),
}));
vi.mock('$lib/vss/referent/api', () => referent);
vi.mock('$lib/vss/referent/native', () => ({ writeGenesis: vi.fn() }));

import { notificationPreferences } from '$lib/stores/notificationPreferences.svelte';
import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { registerOwedHandler, resetOwedWritesForTest } from '$lib/utils/chat/owedWrites';
import {
  deliverPreferences,
  OWED_NOTIFICATION_PREFERENCES,
} from '$lib/notifications/preferencesWritesOwed';
import Page from './+page.svelte';

let component: ReturnType<typeof mount> | null = null;

async function settle() {
  for (let i = 0; i < 5; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

const checkbox = () =>
  document.querySelector<HTMLInputElement>('[data-testid="vss-activity-switch"] input')!;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  // The switch writes through the owed-write ledger: its handler and the signed-in account must exist.
  resetOwedWritesForTest({ handlers: true });
  registerOwedHandler(OWED_NOTIFICATION_PREFERENCES, async (entry, userId) =>
    deliverPreferences(entry, userId)
  );
  setCurrentUserId('signed-in-account');
  notificationPreferences.reset();
  notificationPreferences.bind('signed-in-account', { offline: false });
  prefs.fetchNotificationPreferences.mockResolvedValue({
    disabled: [],
    unknownDisabled: [],
    pushEnabled: [],
    groupLevels: {},
    groupCalls: {},
  });
  prefs.saveDisabledCategories.mockResolvedValue(undefined);
  referent.listMySchemes.mockResolvedValue([]);
});

afterEach(() => {
  if (component) void unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('the referents home - the activity push switch', () => {
  it('is drawn ON when the account never chose, with the neutral wording', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    expect(checkbox().checked).toBe(true);
    expect(document.body.textContent).toContain(m.vss_ref_activity_label());
  });

  it('writes the off into the disabled set when switched off', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    checkbox().click();
    await settle();
    expect(prefs.saveDisabledCategories).toHaveBeenLastCalledWith(['referent_activity'], [], []);
  });

  it('keeps an explicit off off', async () => {
    prefs.fetchNotificationPreferences.mockResolvedValue({
      disabled: ['referent_activity'],
      unknownDisabled: [],
      pushEnabled: [],
      groupLevels: {},
      groupCalls: {},
    });
    component = mount(Page, { target: document.body });
    await settle();
    expect(checkbox().checked).toBe(false);
  });

  it('says so and puts the switch back when the write fails', async () => {
    prefs.saveDisabledCategories.mockRejectedValueOnce(
      // A refusal is a verdict (the server said no); any other error stays owed and the switch stays on.
      new ApiRefusalError(400, null, 'notification-preferences (400)')
    );
    component = mount(Page, { target: document.body });
    await settle();
    checkbox().click();
    await settle();
    expect(checkbox().checked).toBe(true);
    expect(document.body.textContent).toContain(m.vss_ref_activity_error());
  });
});
