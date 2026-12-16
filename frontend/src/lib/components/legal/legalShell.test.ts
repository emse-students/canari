import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * EVERY LEGAL PAGE WEARS THE APP'S SHELL: each `routes/legal/*` page is drawn through
 * `LegalDocument`, which draws the one `PageHeader` (its back arrow, no text link, no `history.back()`
 * of its own). The public layout hides the tab bar and the sidebar for these routes on purpose: a
 * visitor without an account reads them.
 */
const routes = new URL('../../../routes/legal/', import.meta.url);
const read = (u: URL) => readFileSync(u, 'utf8');

describe('the legal pages shell', () => {
  const pages = readdirSync(routes, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  it('finds the legal pages', () => {
    expect(pages.length).toBeGreaterThanOrEqual(4);
  });

  it.each(pages)('routes/legal/%s is rendered through LegalDocument', (name) => {
    const src = read(new URL(`${name}/+page.svelte`, routes));
    expect(src).toContain("from '$lib/components/legal/LegalDocument.svelte'");
    expect(src).toMatch(/<LegalDocument\b/);
  });

  it('LegalDocument draws the PageHeader and keeps no back button or gradient of its own', () => {
    const src = read(new URL('./LegalDocument.svelte', import.meta.url));
    expect(src).toMatch(/<PageHeader\b/);
    expect(src).not.toContain('history.back()');
    expect(src).not.toMatch(/gradient/);
  });
});
