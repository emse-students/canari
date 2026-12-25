// @vitest-environment happy-dom
/**
 * THE ROUTE `/legal/ce-que-voit-le-serveur`: a legal-shell page with the localized title, the
 * French body, the French-only note outside French, and the page listed for the search engines.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount } from 'svelte';

vi.mock('$app/state', () => ({
  page: { url: new URL('https://canari.test/legal/ce-que-voit-le-serveur') },
}));

import Page from './+page.svelte';
import { m } from '$lib/paraglide/messages';
import { setLocale } from '$lib/paraglide/runtime';
import { PUBLIC_SITEMAP_ENTRIES } from '$lib/seo/sitemap';

afterEach(() => {
  setLocale('fr', { reload: false });
  document.body.innerHTML = '';
});

function render(locale: 'fr' | 'en'): HTMLElement {
  setLocale(locale, { reload: false });
  const target = document.createElement('div');
  document.body.appendChild(target);
  mount(Page, { target });
  flushSync();
  return target;
}

describe('the "Ce que voit le serveur" route', () => {
  it('shows its title and the French body', () => {
    const target = render('fr');
    expect(target.textContent).toContain(m.legal_server_sees_title({}, { locale: 'fr' }));
    expect(target.querySelector('[data-server-sees-document]')).not.toBeNull();
  });

  it('says in English that only the French text governs, and shows no note in French', () => {
    expect(render('en').querySelector('[data-legal-french-only]')?.textContent?.trim()).toBe(
      m.legal_french_only_note({}, { locale: 'en' })
    );
    document.body.innerHTML = '';
    expect(render('fr').querySelector('[data-legal-french-only]')).toBeNull();
  });

  it('is in the sitemap next to the policy it hangs from', () => {
    const paths = PUBLIC_SITEMAP_ENTRIES.map((entry) => entry.path);
    expect(paths).toContain('/legal/ce-que-voit-le-serveur');
    expect(paths).toContain('/legal/privacy');
  });
});
