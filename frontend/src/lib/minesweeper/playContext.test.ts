import { describe, expect, it } from 'vitest';
import { createPointerTally, deviceClass, dominantPointer, notePress } from './playContext';

describe('the pointer a game was played with', () => {
  it('counts only the presses the browser made', () => {
    const tally = createPointerTally();
    notePress(tally, true, 'pointerdown', 'touch');
    notePress(tally, false, 'pointerdown', 'mouse');
    notePress(tally, true, 'pointermove', 'mouse');
    notePress(tally, true, 'pointerdown', 'unknown');
    expect(tally).toEqual({ mouse: 0, touch: 1, pen: 0 });
  });

  it('names the kind that made 90% of the presses, mixed below, nothing without a press', () => {
    expect(dominantPointer({ mouse: 9, touch: 1, pen: 0 })).toBe('mouse');
    expect(dominantPointer({ mouse: 8, touch: 2, pen: 0 })).toBe('mixed');
    expect(dominantPointer({ mouse: 0, touch: 0, pen: 4 })).toBe('pen');
    expect(dominantPointer(createPointerTally())).toBeNull();
  });
});

describe('the device class', () => {
  it('names the native shell, else the web by its primary pointer', () => {
    expect(deviceClass('android', true)).toBe('android-app');
    expect(deviceClass('ios', true)).toBe('ios-app');
    expect(deviceClass('macos', false)).toBe('desktop-app');
    expect(deviceClass('linux', false)).toBe('desktop-app');
    expect(deviceClass('web', true)).toBe('web-mobile');
    expect(deviceClass('web', false)).toBe('web-desktop');
  });
});
