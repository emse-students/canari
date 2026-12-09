// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  settings: { soundsEnabled: true },
  inView: true,
  playTone: vi.fn((..._args: unknown[]) => [{}] as unknown[]),
}));

vi.mock('$lib/stores/settingsStore.svelte', () => ({ settings: h.settings }));
vi.mock('$lib/utils/appForeground', () => ({ isAppInView: () => h.inView }));
vi.mock('$lib/utils/toneOutput', () => ({ playTone: h.playTone }));
vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() } }));

import { playAppSound, playErrorSoundForUserAction, resetAppSoundForTest } from './appSound';

function setActivation(active: boolean | undefined) {
  Object.defineProperty(navigator, 'userActivation', {
    value: active === undefined ? undefined : { isActive: active },
    configurable: true,
  });
}

beforeEach(() => {
  h.settings.soundsEnabled = true;
  h.inView = true;
  h.playTone.mockClear();
  resetAppSoundForTest();
  setActivation(undefined);
});

describe('playAppSound', () => {
  it('plays the named sound once through the tone output', () => {
    expect(playAppSound('mail')).toBe(true);
    expect(h.playTone).toHaveBeenCalledTimes(1);
    expect(h.playTone.mock.calls[0]?.[0]).toBe('mail');
  });

  it('is silent when the user turned the in-app sounds off', () => {
    h.settings.soundsEnabled = false;
    expect(playAppSound('comment')).toBe(false);
    expect(h.playTone).not.toHaveBeenCalled();
  });

  it('is silent in the background', () => {
    h.inView = false;
    expect(playAppSound('delivered')).toBe(false);
    expect(h.playTone).not.toHaveBeenCalled();
  });

  it('plays a burst of the same event once, and two different events apart', () => {
    playAppSound('confirm');
    playAppSound('confirm');
    expect(h.playTone).toHaveBeenCalledTimes(1);
    playAppSound('payment');
    expect(h.playTone).toHaveBeenCalledTimes(2);
  });
});

describe('playErrorSoundForUserAction', () => {
  it('sounds only behind a user gesture', () => {
    setActivation(true);
    expect(playErrorSoundForUserAction()).toBe(true);
    expect(h.playTone.mock.calls[0]?.[0]).toBe('error');
  });

  it('stays silent for a failure no gesture caused (a background retry)', () => {
    setActivation(false);
    expect(playErrorSoundForUserAction()).toBe(false);
    setActivation(undefined);
    expect(playErrorSoundForUserAction()).toBe(false);
    expect(h.playTone).not.toHaveBeenCalled();
  });
});
