import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { APP_PLACES } from '$lib/navigation/places';
import { shouldFadeTabEntry, tabPlaceId, TAB_FADE_CLASS } from './tabFade';

const APP_CSS = readFileSync('src/app.css', 'utf8');
const LAYOUT = readFileSync('src/routes/+layout.svelte', 'utf8');
const CHAT = readFileSync('src/lib/components/MainChatPage.svelte', 'utf8');

describe('the tab fade', () => {
  it('is a tab for every place a bar or the rail draws, so a new one cannot miss it', () => {
    for (const p of APP_PLACES.filter((x) => x.mobileNav || x.desktopNav)) {
      expect(tabPlaceId(p.href), p.id).toBe(p.id);
      expect(
        shouldFadeTabEntry({ fromPath: '/somewhere-else', toPath: p.href, swiped: false })
      ).toBe(true);
    }
  });

  it('plays between two tabs, not inside one, not on first load, not on a swipe', () => {
    const play = (fromPath: string | null, toPath: string, swiped = false) =>
      shouldFadeTabEntry({ fromPath, toPath, swiped });
    expect(play('/chat', '/mail')).toBe(true);
    expect(play('/chat/abc', '/chat')).toBe(false);
    expect(play(null, '/chat')).toBe(false);
    expect(play('/chat', '/mail', true)).toBe(false);
    expect(play('/chat', '/profile/x')).toBe(false);
  });

  it('is one CSS class on the wrapper, on the motion tokens, with no copy on a page', () => {
    const rule = APP_CSS.slice(APP_CSS.indexOf(`.page-scroll-wrap.${TAB_FADE_CLASS} {`));
    expect(rule.slice(0, 160)).toContain(
      'animation: motionFadeIn var(--motion-base) var(--motion-ease-out);'
    );
    expect(LAYOUT).toContain('shouldFadeTabEntry');
    expect(CHAT).not.toContain('in:fade');
  });

  it('stands down for a swipe and leaves reduced motion to the global rule', () => {
    expect(LAYOUT).toMatch(/navWasSwipe = slide !== null/);
    expect(APP_CSS).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\*,\s*\*::before,\s*\*::after\s*\{\s*animation-duration: 0\.01ms !important;/
    );
  });
});
