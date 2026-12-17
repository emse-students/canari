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

/** The class tokens of the element whose opening tag holds `marker`: the formatter reorders them. */
function classesOf(src: string, marker: string): string[] {
  const at = src.indexOf(marker);
  expect(at, `${marker} is in the file`).toBeGreaterThan(-1);
  const open = src.lastIndexOf('<', at);
  const tag = src.slice(open, src.indexOf('>', at));
  return tag.match(/class="([^"]*)"/)?.[1].split(/\s+/) ?? [];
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

  it('--radius-panel is 16px: an 8px item plus 8px of padding', () => {
    const css = read('app.css');
    expect(css).toMatch(/--radius-panel:\s*1rem;/);
  });

  it('every large desktop panel takes its corner from --radius-panel, so they stay equal', () => {
    const css = read('app.css');
    for (const selector of [
      '.app-nav-rail',
      '.sidebar-panel',
      '.chat-thread-panel',
      '.side-panel',
      '.side-panel-column',
      '.app-drawer-panel',
    ]) {
      const escaped = selector.replace('.', '\\.');
      // The desktop rule of the selector: the one inside a min-width media block that sets a corner.
      const rules = [...css.matchAll(new RegExp(`\\n\\s+${escaped}\\s*\\{[^}]*\\}`, 'g'))]
        .map((match) => match[0])
        .filter((rule) => rule.includes('border-radius'));
      expect(rules.length, `${selector} sets a corner`).toBeGreaterThan(0);
      for (const rule of rules) {
        expect(rule, selector).toMatch(/border-radius:\s*var\(--radius-panel\);/);
      }
    }
  });

  it('no panel spells its corner as a literal', () => {
    for (const file of [
      'lib/components/posts/ConversationsMiniPanel.svelte',
      'lib/components/posts/EditPostForm.svelte',
      'lib/components/navigation/AppSidebar.svelte',
    ]) {
      expect(read(file), file).not.toContain('rounded-[1rem]');
    }
    expect(read('app.css')).not.toMatch(/\.app-nav-rail\s*\{[^}]*border-radius:\s*1rem/);
  });

  it('AppSidebar rail items are rounded-lg (8px) in p-2 (8px), px-4 keeps the icon centred', () => {
    const sidebar = read('lib/components/navigation/AppSidebar.svelte');
    expect(sidebar).toContain('overflow-hidden p-2');
    expect(sidebar).not.toContain('rounded-2xl');
    expect(sidebar.match(/rounded-lg px-4 text-left/g)).toHaveLength(3);
    expect(sidebar).not.toContain('rounded-lg px-3 text-left');
  });

  it('ConversationsMiniPanel is rounded-panel (16px) with p-2 (8px) around rounded-lg (8px) CTA and tiles', () => {
    const panel = read('lib/components/posts/ConversationsMiniPanel.svelte');
    const tile = read('lib/components/chat/ConversationTile.svelte');
    const list = read('lib/components/sidebar/Sidebar.svelte');
    expect(classesOf(panel, 'self-start')).toContain('rounded-panel');
    expect(classesOf(panel, 'shrink-0 border-t')).toContain('p-2');
    expect(classesOf(panel, 'text-on-accent')).toContain('rounded-lg');
    expect(tile).toContain('rounded-lg px-3');
    expect(list).toContain('pb-2.5 md:px-2 ');
    // The list scroller's 8px bottom padding on desktop, so its last row stays concentric with the card.
    expect(read('app.css')).toMatch(
      /@media \(width >= 48rem\) \{[^}]*\.mobile-nav-inset \{\s*padding-bottom: 0\.5rem;/
    );
  });

  it('the post-edit tray is rounded-panel (16px) with p-2 (8px) around rounded-lg (8px) thumbnails', () => {
    const form = read('lib/components/posts/EditPostForm.svelte');
    const tray = classesOf(form, 'relative mb-2');
    expect(tray).toEqual(expect.arrayContaining(['rounded-panel', 'p-2']));
    expect(classesOf(form, 'aspect-square')).toContain('rounded-lg');
  });
});
