// @vitest-environment happy-dom
/**
 * The reaction bar closes on ANY touch outside it and when the page goes hidden, from ONE
 * implementation (owner, 2026-12-22: the bar stayed over a conversation's media for good).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { REACTION_BAR_ATTR, closeReactionBar, registerReactionBar } from './reactionBar';

const releases: (() => void)[] = [];
afterEach(() => {
  while (releases.length) releases.pop()!();
  document.body.innerHTML = '';
  setVisibility('visible');
});

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
}

function touch(el: Element) {
  el.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
}

function barWith(closed: string[], key = 'bar') {
  const bar = document.createElement('div');
  bar.setAttribute(REACTION_BAR_ATTR, '');
  const inner = document.createElement('button');
  bar.append(inner);
  const media = document.createElement('img');
  document.body.append(bar, media);
  releases.push(registerReactionBar(key, () => closed.push(key)));
  return { bar, inner, media };
}

describe('reactionBar', () => {
  it('closes on a touch outside it', () => {
    const closed: string[] = [];
    const { media } = barWith(closed);
    touch(media);
    expect(closed).toEqual(['bar']);
  });

  it('closes on a touch on a single media, which is any element outside the bar', () => {
    const closed: string[] = [];
    const { media } = barWith(closed);
    touch(media);
    expect(closed).toHaveLength(1);
  });

  it('stays open on a touch inside it', () => {
    const closed: string[] = [];
    const { bar, inner } = barWith(closed);
    touch(inner);
    touch(bar);
    expect(closed).toEqual([]);
  });

  it('closes when the page goes hidden, and not when it comes back', () => {
    const closed: string[] = [];
    barWith(closed);
    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(closed).toEqual([]);
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(closed).toEqual(['bar']);
  });

  it('closes the bar already open when another opens, so there is only one', () => {
    const closed: string[] = [];
    barWith(closed, 'sheet');
    barWith(closed, 'viewer');
    expect(closed).toEqual(['sheet']);
  });

  it('is deaf once released: no stale close after the owner closed itself', () => {
    const closed: string[] = [];
    const { media } = barWith(closed);
    releases.pop()!();
    touch(media);
    expect(closed).toEqual([]);
  });

  it('closes once per opening, never twice', () => {
    const closed: string[] = [];
    const { media } = barWith(closed);
    touch(media);
    touch(media);
    expect(closed).toEqual(['bar']);
  });

  it('closes on Escape, and swallows it so nothing under the bar closes too', () => {
    const closed: string[] = [];
    barWith(closed);
    const seen: string[] = [];
    document.body.addEventListener('keydown', () => seen.push('under'));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(closed).toEqual(['bar']);
    expect(seen).toEqual([]);
  });

  it('an Escape with no bar open is left alone', () => {
    const seen: string[] = [];
    document.body.addEventListener('keydown', () => seen.push('under'));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(seen).toEqual(['under']);
  });

  it('a control asking to close runs the close once, whatever came before it', () => {
    const closed: string[] = [];
    const { media } = barWith(closed);
    touch(media);
    closeReactionBar('bar');
    expect(closed).toEqual(['bar']);
    barWith(closed, 'other');
    closeReactionBar('other');
    closeReactionBar('other');
    expect(closed).toEqual(['bar', 'other']);
  });

  it('tells its owner why it closed', () => {
    const reasons: string[] = [];
    const media = document.createElement('img');
    document.body.append(media);
    releases.push(registerReactionBar('bar', (reason) => reasons.push(reason)));
    touch(media);
    expect(reasons).toEqual(['outside']);
  });
});
