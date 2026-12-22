// @vitest-environment happy-dom
/**
 * The long-press sheet (quick-reaction bar included) closes on any touch outside it and when the
 * page goes hidden: it used to survive the app going to the background (owner, 2026-12-22).
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import MessageMobileActions from './MessageMobileActions.svelte';

let releaseAnimations: (() => void) | null = null;
const mounted: (() => void)[] = [];

beforeEach(() => {
  releaseAnimations = adoptTransitionAnimations();
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  releaseAnimations?.();
  document.body.innerHTML = '';
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

function open() {
  const onClose = vi.fn();
  const instance = mount(MessageMobileActions, {
    target: document.body,
    props: { visible: true, onClose, onReactEmoji: () => {} },
  });
  mounted.push(() => unmount(instance));
  flushSync();
  return onClose;
}

const touch = (el: Element) => el.dispatchEvent(new Event('pointerdown', { bubbles: true }));

describe('the message sheet closes through the one reaction-bar owner', () => {
  it('on a touch outside it (a media tapped behind the scrim, a batch media included)', () => {
    const onClose = open();
    const media = document.createElement('img');
    document.body.append(media);
    touch(media);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('when the page goes hidden', () => {
    const onClose = open();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('not on a touch on its own emoji', () => {
    const onClose = open();
    touch(document.querySelector('[data-quick-reactions] button')!);
    expect(onClose).not.toHaveBeenCalled();
  });
});
