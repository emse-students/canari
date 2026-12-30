// @vitest-environment happy-dom
/**
 * Settings > About carries ONE calm link to the encryption guide (owner, 2026-11-19, decision 22):
 * a plain link beside "Nos principes", nothing pushed, no dialog.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  getAppVersionCheck: () => null,
  isAppUpdateAvailable: () => false,
  refreshAppVersionCheck: vi.fn(),
}));

import { m } from '$lib/paraglide/messages';
import SettingsAboutSection from './SettingsAboutSection.svelte';

let component: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('the "Comprendre le chiffrement" entry in About', () => {
  it('is one plain link to the settings page, labelled and described', () => {
    component = mount(SettingsAboutSection, { target: document.body });
    flushSync();
    const links = document.querySelectorAll('[data-encryption-guide-link]');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('/settings/chiffrement');
    expect(links[0].getAttribute('aria-label')).toBe(m.settings_encryption_guide_aria());
    expect(links[0].textContent).toContain(m.settings_encryption_guide_label());
  });
});
