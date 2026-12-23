// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  classifyDismissDrag,
  DISMISS_MIN_DOWN_PX,
  isEditableFocused,
  startsOnExcludedTarget,
  type DismissDragInput,
} from './swipeDownDismissKeyboard';

const base: DismissDragInput = {
  keyboardOpenAtStart: true,
  startedOnExcluded: false,
  selecting: false,
  dx: 4,
  dy: 120,
  cancelled: false,
};
const v = (o: Partial<DismissDragInput>) => classifyDismissDrag({ ...base, ...o });

describe('classifyDismissDrag', () => {
  it('dismisses a clear downward stroke with the keyboard open', () => {
    expect(v({})).toBe('dismiss');
  });
  it('never reads a stroke that began at rest', () => {
    expect(v({ keyboardOpenAtStart: false })).toBe('keyboard-closed');
  });
  it('ignores a short drag and an upward one', () => {
    expect(v({ dy: DISMISS_MIN_DOWN_PX - 1 })).toBe('not-down-enough');
    expect(v({ dy: -200 })).toBe('not-down-enough');
  });
  it('leaves a sideways swipe to the section and reply gestures', () => {
    expect(v({ dx: 100, dy: 100 })).toBe('not-vertical');
  });
  it('yields to a selection, an excluded target and a cancelled touch', () => {
    expect(v({ selecting: true })).toBe('selecting');
    expect(v({ startedOnExcluded: true })).toBe('excluded-target');
    expect(v({ cancelled: true })).toBe('cancelled');
  });
});

describe('isEditableFocused and startsOnExcludedTarget', () => {
  it('reads a focused contenteditable and a focused textarea, not a button', () => {
    document.body.innerHTML =
      '<div id="c" contenteditable="true" tabindex="0"></div><textarea id="t"></textarea><button id="b">x</button>';
    (document.getElementById('c') as HTMLElement).focus();
    expect(isEditableFocused()).toBe(true);
    (document.getElementById('t') as HTMLElement).focus();
    expect(isEditableFocused()).toBe(true);
    (document.getElementById('b') as HTMLElement).focus();
    expect(isEditableFocused()).toBe(false);
  });
  it('excludes bubbles that own a swipe and buttons', () => {
    document.body.innerHTML = '<div data-swipe-reply><p id="p">m</p></div><span id="s">x</span>';
    expect(startsOnExcludedTarget(document.getElementById('p'))).toBe(true);
    expect(startsOnExcludedTarget(document.getElementById('s'))).toBe(false);
  });
});
