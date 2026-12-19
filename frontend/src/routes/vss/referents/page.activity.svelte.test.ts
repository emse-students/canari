// @vitest-environment happy-dom
/**
 * THE REFERENTS' HOME DRAWS THE ONE SWITCH of the neutral "new activity" push (owner, 2026-12-19): off
 * until turned on, and turning it on writes only the opt-in push of `referent_activity`.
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
  it('is drawn off by default, with the neutral wording', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    expect(checkbox().checked).toBe(false);
    expect(document.body.textContent).toContain(m.vss_ref_activity_label());
  });

  it('writes only the opt-in of referent_activity when turned on', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    checkbox().click();
    await settle();
    expect(prefs.saveDisabledCategories).toHaveBeenLastCalledWith([], [], ['referent_activity']);
  });

  it('says so and puts the switch back when the write fails', async () => {
    prefs.saveDisabledCategories.mockRejectedValueOnce(new Error('500'));
    component = mount(Page, { target: document.body });
    await settle();
    checkbox().click();
    await settle();
    expect(checkbox().checked).toBe(false);
    expect(document.body.textContent).toContain(m.vss_ref_activity_error());
  });
});
