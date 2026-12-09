/**
 * THE BOTTOM INSET WHILE THE KEYBOARD IS UP HAS ONE OWNER (owner, 2026-12-09): the wrapper's `bottom`
 * (`.page-scroll-wrap:not(:has(.app-layout)) { bottom: inset }`) ends the page where the keyboard
 * begins, so the wrapper's padding is 0 and nothing inside re-adds the inset. A double count is a
 * keyboard-high dead band. These tests parse the rules into a small model and COMPUTE the effective
 * inset per case, so a second owner fails instead of matching a string.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutComments } from './markupSources';

const dir = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(dir, rel), 'utf8').replaceAll('\r\n', '\n');
const css = read('../../app.css');
const layout = read('../../routes/+layout.svelte');
const searchSrc = read('../components/search/UniversalSearch.svelte');

const KEYBOARD = 300;
const NAV_RESERVE = 80;

interface Rule {
  selector: string;
  decls: Map<string, string>;
}

/** Every top-level `selector { decls }` of app.css (comments stripped, nested at-rules ignored). */
function rules(): Rule[] {
  const src = withoutComments(css);
  const out: Rule[] = [];
  for (const m of src.matchAll(/(^|\n)([^{}@\n][^{}]*)\{([^{}]*)\}/g)) {
    const decls = new Map<string, string>();
    for (const d of m[3].split(';')) {
      const i = d.indexOf(':');
      if (i > 0) decls.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
    }
    for (const selector of m[2].split(',')) out.push({ selector: selector.trim(), decls });
  }
  return out;
}

interface Page {
  keyboardOpen: boolean;
  fullscreen: boolean;
  chat: boolean;
}

/** Does the compound selector (only the pieces used by the rules we model) apply to the wrapper? */
function applies(selector: string, p: Page): boolean {
  const s = selector.replace(/\s+/g, ' ');
  if (!/\.page-scroll-wrap(:|$)/.test(s)) return false;
  const root = s.slice(0, s.indexOf('.page-scroll-wrap')).trim();
  const tail = s.slice(s.indexOf('.page-scroll-wrap') + '.page-scroll-wrap'.length);
  const rootOk =
    root === '' ||
    root
      .replace(/^(html)?/, '')
      .split('.')
      .filter(Boolean)
      .every((tok) => {
        const [name, ...nots] = tok.split(':not(');
        const need = name.trim();
        if (need === 'keyboard-open' && !p.keyboardOpen) return false;
        if (need === 'fullscreen-place-open' && !p.fullscreen) return false;
        for (const n of nots) {
          if (n.startsWith('.fullscreen-place-open') && p.fullscreen) return false;
        }
        return true;
      });
  if (!rootOk) return false;
  if (tail.includes(':has(.app-layout)') && !tail.includes(':not(:has(.app-layout))'))
    return p.chat;
  if (tail.includes(':not(:has(.app-layout))')) return !p.chat;
  return tail === '' || tail.startsWith(':not(:has');
}

/** Resolve one property of the wrapper: the last matching rule wins (all rules here are unlayered). */
function prop(name: string, p: Page, fallback: string): string {
  let value = fallback;
  for (const r of rules()) {
    const v = r.decls.get(name);
    if (v !== undefined && applies(r.selector, p)) value = v;
  }
  return value;
}

const px = (v: string): number => {
  if (v.includes('--keyboard-layout-inset-bottom')) return KEYBOARD;
  if (v.includes('--bottom-nav-reserve')) return NAV_RESERVE;
  return parseFloat(v) || 0;
};

/** Pixels between the keyboard's top and the end of the CONTENT (wrapper padding + scroller padding). */
function deadBand(p: Page, scrollerReservesKeyboard: boolean): number {
  // Wrapper `bottom` already lifts its end off the screen bottom by the inset; the keyboard covers
  // `KEYBOARD` px, so what is left is the wrapper's own padding plus anything the page adds inside.
  const wrapperPadding = px(prop('padding-bottom', p, 'var(--bottom-nav-reserve)'));
  return wrapperPadding + (scrollerReservesKeyboard ? KEYBOARD : 0);
}

const SEARCH_RESERVES_KEYBOARD = searchSrc
  .slice(searchSrc.indexOf('data-search-scroll') - 400, searchSrc.indexOf('data-search-scroll'))
  .includes('--keyboard-layout-inset-bottom');

describe('the keyboard inset has one owner while the keyboard is open', () => {
  const cases: [string, Page][] = [
    ['Mail / Discussions / any tab page', { keyboardOpen: true, fullscreen: false, chat: false }],
    ['/search (a full-screen place)', { keyboardOpen: true, fullscreen: true, chat: false }],
    ['the chat shell', { keyboardOpen: true, fullscreen: false, chat: true }],
  ];

  for (const [name, page] of cases) {
    it(`leaves no dead band above the keyboard: ${name}`, () => {
      const scroller = page.fullscreen ? SEARCH_RESERVES_KEYBOARD : false;
      expect(deadBand(page, scroller)).toBe(0);
    });
  }

  it('the wrapper ends at the keyboard on every non-chat page, /search included', () => {
    for (const fullscreen of [false, true]) {
      const v = prop('bottom', { keyboardOpen: true, fullscreen, chat: false }, '0px');
      expect(px(v)).toBe(KEYBOARD);
    }
    expect(px(prop('bottom', { keyboardOpen: true, fullscreen: false, chat: true }, '0px'))).toBe(
      0
    );
  });

  it('keeps no scroll margin for the unmounted tab bar while the keyboard is up', () => {
    const open = { keyboardOpen: true, fullscreen: false, chat: false };
    expect(px(prop('scroll-padding-bottom', open, '0px'))).toBe(0);
  });

  it('the tab bar reserve is back when the keyboard is closed', () => {
    expect(deadBand({ keyboardOpen: false, fullscreen: false, chat: false }, false)).toBe(
      NAV_RESERVE
    );
  });

  it('runs on the class the layout toggles with the keyboard, the same one that unmounts the bar', () => {
    expect(layout).toContain("classList.toggle('keyboard-open', isKeyboardOpen)");
    expect(layout).toContain('!isKeyboardOpen');
  });
});
