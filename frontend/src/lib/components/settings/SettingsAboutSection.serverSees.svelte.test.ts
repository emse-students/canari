// @vitest-environment happy-dom
/**
 * Settings > About carries ONE calm entry to "Ce que voit le serveur" (owner, 2026-12-24): a plain
 * link beside "Nos principes", pointing at the public page. No banner, no dialog, nothing pushed.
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

describe('the "Ce que voit le serveur" entry in About', () => {
  it('is one plain link to the public page, labelled and described', () => {
    component = mount(SettingsAboutSection, { target: document.body });
    flushSync();
    const links = document.querySelectorAll('[data-server-sees-link]');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('/legal/ce-que-voit-le-serveur');
    expect(links[0].getAttribute('aria-label')).toBe(m.settings_server_sees_aria());
    expect(links[0].textContent).toContain(m.settings_server_sees_label());
  });

  it('opens nothing by itself: no dialog, no alert on the section', () => {
    component = mount(SettingsAboutSection, { target: document.body });
    flushSync();
    expect(document.querySelector('[role="dialog"], [role="alert"], dialog[open]')).toBeNull();
  });
});
