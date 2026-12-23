// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  classifyDismissDrag,
  DISMISS_MIN_DOWN_PX,
  isEditableFocused,
  startsOnExcludedTarget,
  swipeDownDismissKeyboard,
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

describe('the action, through real touch events', () => {
  function touch(el: Element, type: string, y: number, x = 10) {
    const t = { clientX: x, clientY: y } as Touch;
    const e = new Event(type, { bubbles: true }) as unknown as TouchEvent;
    Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [t] });
    Object.defineProperty(e, 'changedTouches', { value: [t] });
    el.dispatchEvent(e);
  }
  function setup() {
    document.body.innerHTML =
      '<div id="thread"><p id="row">m</p><div data-message-bubble><img id="img"></div></div><div id="ed" contenteditable="true" tabindex="0"></div>';
    const thread = document.getElementById('thread')!;
    const ed = document.getElementById('ed')!;
    ed.focus();
    return { thread, ed, action: swipeDownDismissKeyboard(thread) };
  }
  it('blurs the field on a qualifying downward drag', () => {
    const { thread, ed, action } = setup();
    const row = document.getElementById('row')!;
    touch(row, 'touchstart', 100);
    touch(row, 'touchmove', 160);
    touch(row, 'touchend', 220);
    expect(document.activeElement).not.toBe(ed);
    action.destroy();
    expect(thread).toBeTruthy();
  });
  it('keeps the field on an upward drag and on a drag that began on a bubble or its media', () => {
    const { ed, action } = setup();
    const row = document.getElementById('row')!;
    touch(row, 'touchstart', 300);
    touch(row, 'touchend', 100);
    expect(document.activeElement).toBe(ed);
    const img = document.getElementById('img')!;
    touch(img, 'touchstart', 100);
    touch(img, 'touchend', 300);
    expect(document.activeElement).toBe(ed);
    action.destroy();
  });
  it('stops listening once destroyed', () => {
    const { ed, action } = setup();
    action.destroy();
    const row = document.getElementById('row')!;
    touch(row, 'touchstart', 100);
    touch(row, 'touchend', 300);
    expect(document.activeElement).toBe(ed);
  });
});
