import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import fr from '../../messages/fr.json';
import en from '../../messages/en.json';

/**
 * One-line text fades, it is never cut with an ellipsis (owner, 2026-12-10): the shared `.text-fade`
 * utility lives in app.css, the main lists use it, and the search placeholders fit a 360 px phone.
 */
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('text-fade utility', () => {
  it('is defined once in app.css with an inactive-timeline (overflow-only) mask and an RTL flip', () => {
    const css = read('../app.css');
    expect(css).toContain('@utility text-fade');
    expect(css).toContain('animation-timeline: scroll(self inline)');
    expect(css).toContain('@keyframes text-fade-on-rtl');
  });

  it.each([
    ['chat/ConversationTile.svelte', 2],
    ['mail/MailRow.svelte', 2],
    ['sidebar/Sidebar.svelte', 2],
  ])('%s fades its one-line lists instead of truncating them', (file, min) => {
    const src = read(`./components/${file}`);
    expect(src.match(/text-fade/g)?.length ?? 0).toBeGreaterThanOrEqual(min);
  });
});

describe('search placeholders fit a 360 px phone', () => {
  // About 20 characters of body text beside the magnifier and the "+" button at 360 px.
  it.each([
    ['fr', fr],
    ['en', en],
  ])('%s main-tab search placeholders are short', (_l, msgs) => {
    const bag = msgs as unknown as Record<string, string>;
    expect(bag.chat_list_search_placeholder.length).toBeLessThanOrEqual(16);
    expect(bag.mail_search_placeholder.length).toBeLessThanOrEqual(20);
  });
});

describe('the last two names that ended in an ellipsis', () => {
  it('the revealed author line fades its name and keeps no truncate', () => {
    const src = read('./components/posts/RevealedAuthorLine.svelte');
    expect(src).toContain('text-fade');
    expect(src).not.toMatch(/\btruncate\b[^\n]*['"]/);
  });

  it('the native header title is clipped and faded, never truncated with an ellipsis', () => {
    const dir = '../../src-tauri/patches/tauri-plugin-system-components/ios/Sources/Components/';
    const swift = read(`${dir}ButtonComponent.swift`);
    expect(swift).toContain('.byClipping');
    expect(swift).not.toContain('byTruncatingTail');
    expect(swift).toContain('CAGradientLayer');
    expect(swift).toContain('layer.mask =');
    expect(swift).toContain('fadesTitle');
    expect(swift).toContain('setDisableActions(true)');
    expect(swift).toContain('label.superview?.layoutIfNeeded()');
  });
});
