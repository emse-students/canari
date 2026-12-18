/**
 * The settings are a master-detail: the layout draws the hub as the master beside every section, and
 * `/settings` itself shows only the "pick a section" detail. A section page that drew the hub again
 * (the old `+page.svelte` did) would show it twice on a wide window.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(resolve(import.meta.dirname, file), 'utf8');

describe('the settings shell', () => {
  it('draws the hub in the layout, as the master of the master-detail', () => {
    const layout = read('+layout.svelte');
    expect(layout).toContain('<MasterDetail');
    expect(layout).toContain('<SettingsHub');
    expect(layout).toContain("page.route.id !== '/settings'");
  });

  it('keeps the hub out of the index page, which is only the detail placeholder', () => {
    const index = read('+page.svelte');
    expect(index).not.toContain('SectionHub');
    expect(index).not.toContain('SettingsHub');
    expect(index).toContain('<EmptyState');
  });
});
