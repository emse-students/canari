// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { SEARCH_PATH, searchPagePath } from './searchPagePath';
import { isSearchShortcut } from './shortcut';

const at = (query: string) => new URL(`https://canari.test/posts${query}`);

describe('searchPagePath: the old places of the search forward to its page', () => {
  it('forwards /posts?q=words with the words encoded', () => {
    expect(searchPagePath(at('?q=bal%20de%20promo'))).toBe(`${SEARCH_PATH}?q=bal%20de%20promo`);
  });

  it('forwards the header magnifier of 1.9.0-1.9.1 (?search=1) to the bare page', () => {
    expect(searchPagePath(at('?search=1'))).toBe(SEARCH_PATH);
  });

  it('lets a plain feed, and a blank q, stay on the feed', () => {
    expect(searchPagePath(at(''))).toBeNull();
    expect(searchPagePath(at('?feed=followed'))).toBeNull();
    expect(searchPagePath(at('?q=%20'))).toBeNull();
  });
});

describe('isSearchShortcut', () => {
  const key = (init: KeyboardEventInit, target?: HTMLElement) => {
    const e = new KeyboardEvent('keydown', init);
    if (target) Object.defineProperty(e, 'target', { value: target });
    return e;
  };

  it('is "/" outside a field and Ctrl/Cmd+K anywhere', () => {
    expect(isSearchShortcut(key({ key: '/' }))).toBe(true);
    expect(isSearchShortcut(key({ key: 'k', ctrlKey: true }))).toBe(true);
    expect(isSearchShortcut(key({ key: 'k', metaKey: true }))).toBe(true);
  });

  it('leaves "/" to a field being typed in', () => {
    expect(isSearchShortcut(key({ key: '/' }, document.createElement('input')))).toBe(false);
    expect(isSearchShortcut(key({ key: 'k' }))).toBe(false);
  });
});
