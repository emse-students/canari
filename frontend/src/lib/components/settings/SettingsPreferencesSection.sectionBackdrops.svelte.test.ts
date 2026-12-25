// @vitest-environment happy-dom
/**
 * THE "FONDS DECORES" SETTING (owner, 2026-12-18): a switch in Preferences, ON when nothing was ever
 * chosen, stored on this device, and read by the layout through `backdropState`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

vi.mock('$lib/calendar/eventParticipation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/calendar/eventParticipation')>()),
  getReminderDefault: vi.fn(async () => ({ reminderMinutes: null })),
  getParticipationState: vi.fn(async () => ({
    mode: 'none',
    limit: null,
    count: 0,
    full: false,
    joined: false,
    reminderMinutes: null,
    defaultReminderMinutes: null,
    canSeeList: false,
    over: false,
    linkedFormId: null,
  })),
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/posts/api', () => ({
  getRepostSettings: vi.fn().mockResolvedValue({ allowReposts: true }),
  setRepostSettings: vi.fn(),
  getActivitySettings: vi.fn().mockResolvedValue({ shareActivity: true }),
  setActivitySettings: vi.fn(),
}));

import SettingsPreferencesSection from './SettingsPreferencesSection.svelte';
import { m } from '$lib/paraglide/messages';
import { settings } from '$lib/stores/settingsStore.svelte';
import { backdropState } from '$lib/backdrop/backdropStore.svelte';

let component: ReturnType<typeof mount> | null = null;

function backdropSwitch(): HTMLInputElement {
  const box = document.body.querySelector<HTMLInputElement>(
    '[data-section-backdrops-setting] input[type="checkbox"]'
  );
  expect(box).not.toBeNull();
  return box!;
}

afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
  settings.setSectionBackdropsEnabled(true);
  localStorage.removeItem('canari_section_backdrops_enabled');
});

describe('the Fonds decores setting', () => {
  it('is ON by default and carries its label and hint', async () => {
    component = mount(SettingsPreferencesSection, { target: document.body });
    await tick();
    flushSync();
    expect(settings.sectionBackdropsEnabled).toBe(true);
    expect(backdropSwitch().checked).toBe(true);
    expect(document.body.textContent).toContain(m.settings_section_backdrops_label());
    expect(document.body.textContent).toContain(m.settings_section_backdrops_hint());
  });

  it('turns the backdrops off at once, keeps the choice, and turns them on again', async () => {
    component = mount(SettingsPreferencesSection, { target: document.body });
    await tick();
    flushSync();
    backdropSwitch().click();
    await tick();
    flushSync();
    expect(settings.sectionBackdropsEnabled).toBe(false);
    expect(localStorage.getItem('canari_section_backdrops_enabled')).toBe('false');
    expect(backdropState.active).toBe(false);
    expect(backdropSwitch().checked).toBe(false);

    backdropSwitch().click();
    await tick();
    flushSync();
    expect(settings.sectionBackdropsEnabled).toBe(true);
    expect(backdropState.active).toBe(true);
  });
});
