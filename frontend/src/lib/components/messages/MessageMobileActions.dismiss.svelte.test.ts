// @vitest-environment happy-dom
/**
 * The long-press sheet (quick-reaction bar included) closes on any touch outside it and when the
 * page goes hidden: it used to survive the app going to the background (owner, 2026-12-22).
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { m } from '$lib/paraglide/messages';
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
  const scrim = () =>
    document.querySelector<HTMLButtonElement>(
      `button[aria-label="${m.msg_close_actions_label()}"]`
    )!;

  it('on a tap on the scrim, ONCE (the pointer closes it, the click that follows is a no-op)', () => {
    const onClose = open();
    touch(scrim());
    scrim().click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('on a keyboard activation of the scrim, which has no pointer, once', () => {
    const onClose = open();
    scrim().click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('on Escape', () => {
    const onClose = open();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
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
