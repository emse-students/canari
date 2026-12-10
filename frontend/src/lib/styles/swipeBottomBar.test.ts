/**
 * THE BOTTOM BAR IS ITS OWN VIEW-TRANSITION GROUP DURING A TAB SWIPE (Mi 9T, 2026-10-02).
 *
 * The page wrapper's snapshot is a named group, and named groups stack above `root` - where the
 * `fixed` bar is drawn - so the incoming page covered the bar for the whole slide (~270 ms) and the
 * bar popped in when the transition ended. Read on screen-recorded frames, camera -> feed. A name on
 * the bar, only while `data-swipe-nav` is set, paints it above the pages from the first frame.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const APP_CSS = readFileSync('src/app.css', 'utf8');
const LAYOUT = readFileSync('src/routes/+layout.svelte', 'utf8');
const NAV = readFileSync('src/lib/components/navigation/BottomNav.svelte', 'utf8');

describe('the bottom bar during a tab swipe', () => {
  it('is named only while a swipe is under way, and the selector hits the real bar', () => {
    expect(APP_CSS).toMatch(
      /html\[data-swipe-nav\] #bottom-nav\s*\{\s*view-transition-name: bottom-nav;/
    );
    expect(NAV).toContain('id="bottom-nav"');
    // never a permanent name: it would make the bar a group of every navigation
    expect(APP_CSS).not.toMatch(/(^|\n)#bottom-nav\s*\{[^}]*view-transition-name/);
  });

  it('is never faded, morphed or left behind: the three pseudo-elements do not animate', () => {
    expect(APP_CSS).toMatch(
      /::view-transition-group\(bottom-nav\),\s*html\[data-swipe-nav\]::view-transition-old\(bottom-nav\),\s*html\[data-swipe-nav\]::view-transition-new\(bottom-nav\)\s*\{\s*animation: none;/
    );
  });

  // The incoming page's group is appended after the bar's (its name is new-state only), so paint
  // order alone put the page over the bar (Mi 9T recording, 1.10.0-alpha.3).
  it('stacks the bar group above the page groups by an explicit z-index', () => {
    expect(APP_CSS).toMatch(
      /html\[data-swipe-nav\]::view-transition-group\(bottom-nav\)\s*\{\s*z-index: [1-9]/
    );
    expect(APP_CSS).not.toMatch(/::view-transition-group\(swipe-nav-(in|out)\)\s*\{[^}]*z-index/);
  });

  // THE BLINK (owner, 2026-12-10): the old capture was display:none, so the bar was absent for the
  // whole wait on navigation.complete. It must stay painted until the new, opaque capture covers it.
  it('keeps the old capture painted: hiding it made the bar vanish while the page loaded', () => {
    expect(APP_CSS).not.toMatch(
      /html\[data-swipe-nav\]::view-transition-old\(bottom-nav\)\s*\{[^}]*(display: none|opacity: 0)/
    );
  });

  it('hides the old capture when the destination draws no bar (camera), keyed on the marker', () => {
    expect(APP_CSS).toMatch(
      /html\[data-swipe-nav\]:not\(\[data-swipe-nav-bar\]\)::view-transition-old\(bottom-nav\)\s*\{\s*display: none;/
    );
    expect(LAYOUT).toContain("root.dataset.swipeNavBar = ''");
  });

  it('does not transition its own tab pill while the swipe is under way', () => {
    expect(APP_CSS).toMatch(/html\[data-swipe-nav\] #bottom-nav \*\s*\{\s*transition: none;/);
  });
});
