/**
 * CONCENTRIC NESTED CORNERS: when a rounded item sits at the edge of a rounded container,
 * R_outer = R_inner + padding so the inner corner tracks the outer corner evenly.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '../../..');

function read(rel: string): string {
  return readFileSync(resolve(SRC, rel), 'utf8');
}

describe('concentric nested corners', () => {
  it('SegmentedControl pill track is rounded-2xl (12px) with p-1 (4px) around rounded-lg (8px) tabs', () => {
    const src = read('lib/components/ui/SegmentedControl.svelte');
    expect(src).toContain('rounded-2xl bg-black/5 p-1 dark:bg-white/5');
    expect(src).toContain('rounded-lg');
    expect(src).not.toContain('rounded-xl bg-black/5 p-1');
  });

  it('SettingsPreferencesSection segmented pickers are rounded-2xl (12px) with p-1 (4px) around rounded-lg (8px) buttons', () => {
    const src = read('lib/components/settings/SettingsPreferencesSection.svelte');
    expect(src).toContain('rounded-2xl bg-black/5 p-1');
    expect(src).not.toContain('rounded-xl bg-black/5 p-1');
  });

  it('FloatingSurface popover is rounded-2xl (12px) with p-1 (4px) around MenuList rounded-lg (8px) items', () => {
    const surface = read('lib/components/ui/FloatingSurface.svelte');
    const menu = read('lib/components/ui/MenuList.svelte');
    expect(surface).toContain('rounded-2xl border shadow-lg');
    expect(surface).toContain('overscroll-contain p-1');
    expect(menu).toContain('rounded-lg');
  });

  it('AppSidebar rail is 1rem (16px) with p-2 (8px) around rounded-lg (8px) items', () => {
    const css = read('app.css');
    const sidebar = read('lib/components/navigation/AppSidebar.svelte');
    expect(css).toMatch(/\.app-nav-rail\s*\{[^}]*border-radius:\s*1rem;/);
    expect(sidebar).toContain('overflow-hidden p-2');
    expect(sidebar).not.toContain('rounded-2xl');
  });

  it('ConversationsMiniPanel is 1rem (16px) with p-2/px-2 (8px) around rounded-lg (8px) CTA and tiles', () => {
    const panel = read('lib/components/posts/ConversationsMiniPanel.svelte');
    const tile = read('lib/components/chat/ConversationTile.svelte');
    expect(panel).toContain('rounded-[1rem]');
    expect(panel).toContain('p-2 dark:border-white/10');
    expect(panel).toContain('rounded-lg py-3');
    expect(tile).toContain('rounded-lg px-3');
  });
});
