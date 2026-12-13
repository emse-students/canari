// @vitest-environment happy-dom
/**
 * THE THREE LEGAL TEXTS ARE FRENCH ONLY AND THE FRENCH TEXT ALONE GOVERNS (owner, 2026-12-06): outside
 * French each of the three pages carries a Paraglide note saying so, French readers see none, and the
 * localized MiConnect page does not claim it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { Component } from 'svelte';

vi.mock('$app/state', () => ({
  page: { url: new URL('https://canari.test/legal/cgu') },
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  refreshAppVersionCheck: () => new Promise(() => {}),
  serverPushMode: () => 'full',
  serverRetention: () => null,
}));

import Cgu from './cgu/+page.svelte';
import Privacy from './privacy/+page.svelte';
import ChildSafety from './child-safety/+page.svelte';
import MiConnect from './miconnect/+page.svelte';
import { m } from '$lib/paraglide/messages';
import { setLocale } from '$lib/paraglide/runtime';

afterEach(() => {
  setLocale('fr', { reload: false });
  document.body.innerHTML = '';
});

function note(Page: Component, locale: 'fr' | 'en'): string | null {
  setLocale(locale, { reload: false });
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Page, { target });
  flushSync();
  const text = target.querySelector('[data-legal-french-only]')?.textContent?.trim() ?? null;
  unmount(app);
  return text;
}

describe('the French-only note of the legal pages', () => {
  it.each([
    ['terms of use', Cgu],
    ['privacy policy', Privacy],
    ['child-safety standards', ChildSafety],
  ])('%s says in English that only the French text governs', (_name, Page) => {
    expect(note(Page, 'en')).toBe(m.legal_french_only_note({}, { locale: 'en' }));
  });

  it.each([
    ['terms of use', Cgu],
    ['privacy policy', Privacy],
    ['child-safety standards', ChildSafety],
  ])('%s shows no note in French', (_name, Page) => {
    expect(note(Page, 'fr')).toBeNull();
  });

  it('the localized MiConnect page does not claim to be French only', () => {
    expect(note(MiConnect, 'en')).toBeNull();
  });
});
