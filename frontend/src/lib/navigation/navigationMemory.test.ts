// @vitest-environment happy-dom
/**
 * THE LAYOUT HOOKS, DRIVEN BY A SEQUENCE OF NAVIGATIONS (review of #3648): feed scrolled, a link to an
 * association, the arrow, the Back that returns, the offset that comes back with it - and the second
 * feed entry that keeps ITS OWN offset. `+layout.svelte` calls `onLeavingEntry` from `beforeNavigate`
 * and `onArrivedAtEntry` from `afterNavigate` and nothing else, so this is its wiring.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const route = vi.hoisted(() => ({ url: new URL('http://x/') }));
vi.mock('$app/state', () => ({ page: route }));
vi.mock('$lib/utils/historyOverlayStack', () => ({ historyOverlayStackDepth: () => 0 }));

import { backDecision } from './backToOrigin';
import { HISTORY_METADATA_KEY, currentEntryKey, memoryOf, resetEntryMemory } from './historyEntry';
import { onArrivedAtEntry, onLeavingEntry } from './navigationMemory';
import { cancelRestore } from './scrollMemory';

afterEach(() => {
  cancelRestore();
  resetEntryMemory();
  document.body.innerHTML = '';
});

function box(scroll = 9000) {
  const el = document.createElement('div');
  Object.defineProperty(el, 'scrollHeight', { value: scroll });
  Object.defineProperty(el, 'clientHeight', { value: 800 });
  document.body.appendChild(el);
  return el;
}

/** One navigation as SvelteKit lives it: `beforeNavigate` on the old entry, then the new state, then `afterNavigate`. */
function navigate(
  type: 'link' | 'goto' | 'popstate' | 'enter' | 'form',
  key: number,
  from: string | null,
  to: string,
  scroller: HTMLElement,
  shallow = false
) {
  const n = {
    type,
    shallow,
    from: from ? { url: new URL(`http://x${from}`) } : null,
    to: { url: new URL(`http://x${to}`) },
  };
  onLeavingEntry(n, scroller.scrollTop, scroller);
  history.replaceState({ [HISTORY_METADATA_KEY]: { navigationIndex: key } }, '');
  route.url = new URL(`http://x${to}`);
  onArrivedAtEntry(n, scroller);
}

describe('feed -> association -> arrow -> feed, at the same offset', () => {
  it('records the origin, decides history, and restores the feed on the popstate', () => {
    const scroller = box();
    navigate('enter', 10, null, '/posts', scroller);
    scroller.scrollTop = 1200;
    navigate('link', 11, '/posts', '/associations/bde', scroller);
    expect(scroller.scrollTop).toBe(0);

    expect(memoryOf(11)?.from).toBe('/posts');
    expect(
      backDecision('/associations/bde', memoryOf(currentEntryKey())?.from, '/associations')
    ).toBe('history');

    navigate('popstate', 10, '/associations/bde', '/posts', scroller);
    expect(scroller.scrollTop).toBe(1200);
  });

  it('two feed entries keep two offsets (the key is the entry, not the address)', () => {
    const scroller = box();
    navigate('enter', 1, null, '/posts', scroller);
    scroller.scrollTop = 400;
    navigate('link', 2, '/posts', '/lists/a', scroller);
    navigate('link', 3, '/lists/a', '/posts', scroller);
    scroller.scrollTop = 2500;
    navigate('link', 4, '/posts', '/lists/b', scroller);
    expect(scroller.scrollTop).toBe(0);

    navigate('popstate', 3, '/lists/b', '/posts', scroller);
    expect(scroller.scrollTop).toBe(2500);
    // Entry 2 was left at its top: the popstate puts it there, not at the feed's 2500.
    navigate('popstate', 2, '/posts', '/lists/a', scroller);
    expect(scroller.scrollTop).toBe(0);
    navigate('popstate', 1, '/lists/a', '/posts', scroller);
    expect(scroller.scrollTop).toBe(400);
  });

  it('a link opens a page at its top: the offset comes back on a popstate only', () => {
    const scroller = box();
    navigate('enter', 1, null, '/posts', scroller);
    scroller.scrollTop = 1200;
    navigate('link', 2, '/posts', '/associations/bde', scroller);
    expect(scroller.scrollTop).toBe(0);
    scroller.scrollTop = 600;
    navigate('link', 3, '/associations/bde', '/posts', scroller);
    expect(scroller.scrollTop).toBe(0);
  });
});

describe('the box is one element kept across routes: a new page never inherits the last offset', () => {
  it.each(['link', 'goto', 'form'] as const)(
    'a %s navigation opens the page at its top',
    (type) => {
      const scroller = box();
      navigate('enter', 1, null, '/dashboard', scroller);
      scroller.scrollTop = 140;
      navigate(type, 2, '/dashboard', '/games/minesweeper/lesson-1', scroller);
      expect(scroller.scrollTop).toBe(0);
    }
  );

  it('a hash naming an element keeps the offset SvelteKit scrolled it to', () => {
    const scroller = box();
    const target = document.createElement('section');
    target.id = 'group-moderation';
    scroller.appendChild(target);
    navigate('enter', 1, null, '/admin/reports', scroller);
    scroller.scrollTop = 700;
    navigate('link', 2, '/admin/reports', '/admin#group-moderation', scroller);
    expect(scroller.scrollTop).toBe(700);
  });

  it('a hash naming nothing (an invite fragment) is data: the page opens at its top', () => {
    const scroller = box();
    navigate('enter', 1, null, '/posts', scroller);
    scroller.scrollTop = 700;
    navigate('link', 2, '/posts', '/g/join/abc#Nom%20du%20groupe', scroller);
    expect(scroller.scrollTop).toBe(0);
  });

  it('a popstate to an entry with no saved place (lost on reload) opens it at its top', () => {
    const scroller = box();
    navigate('enter', 1, null, '/posts', scroller);
    scroller.scrollTop = 900;
    navigate('popstate', 42, '/posts', '/dashboard', scroller);
    expect(scroller.scrollTop).toBe(0);
  });

  it('a shallow navigation keeps the offset (a tab or query change is the same page)', () => {
    const scroller = box();
    navigate('enter', 1, null, '/posts', scroller);
    scroller.scrollTop = 900;
    navigate('goto', 2, '/posts', '/posts?tab=b', scroller, true);
    expect(scroller.scrollTop).toBe(900);
  });
});

describe('the anchor travels through the layout hook', () => {
  it('onLeavingEntry records the post on screen and its distance beside the offset', () => {
    const scroller = box();
    scroller.getBoundingClientRect = () => ({ top: 100, bottom: 900 }) as DOMRect;
    const card = document.createElement('div');
    card.setAttribute('data-scroll-anchor', 'post-7');
    card.getBoundingClientRect = () => ({ top: 70, bottom: 370 }) as DOMRect;
    scroller.appendChild(card);
    navigate('enter', 1, null, '/posts', scroller);
    scroller.scrollTop = 1200;
    navigate('link', 2, '/posts', '/associations/bde', scroller);
    expect(memoryOf(1)).toMatchObject({ top: 1200, anchor: { id: 'post-7', offset: -30 } });
  });
});

describe('a shallow navigation of ANY type is not a page the memory is about', () => {
  it.each(['goto', 'link', 'popstate'] as const)('%s', (type) => {
    const scroller = box();
    navigate('enter', 1, null, '/posts', scroller);
    scroller.scrollTop = 900;
    navigate(type, 2, '/posts', '/posts?tab=b', scroller, true);
    expect(currentEntryKey()).toBe(1);
    expect(memoryOf(1)?.top).toBeUndefined();
    expect(memoryOf(2)).toBeUndefined();
  });
});

describe('the layout calls these hooks and nothing else of the memory', () => {
  it('wires both, for every non-shallow navigation', () => {
    const layout = readFileSync(resolve(__dirname, '../../routes/+layout.svelte'), 'utf8');
    expect(layout).toContain('onLeavingEntry({ type, shallow, from, to }');
    expect(layout).toContain('onArrivedAtEntry(nav, pageScrollWrap)');
    // The memory hooks run for every navigation (they skip shallow ones themselves), and the old
    // shallow-goto early return still guards the overlay drain and the rest, so a shallow POPSTATE
    // keeps draining the overlay stack as before.
    const before = layout.slice(layout.indexOf('beforeNavigate(('));
    expect(before.indexOf('onLeavingEntry(')).toBeLessThan(
      before.indexOf("if (shallow && type === 'goto') return;")
    );
    expect(before.indexOf("if (shallow && type === 'goto') return;")).toBeLessThan(
      before.indexOf('drainHistoryOverlayStack()')
    );
  });
});
