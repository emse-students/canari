// @vitest-environment happy-dom
/**
 * THE APP HOLDS NO AUDIO OUTPUT WHEN IT IS NOT PLAYING SOMETHING (2026-10-09, a Pixel 6a's
 * `dumpsys audio` showed the tones' stream `started` for ever, frozen app included).
 *
 * Pinned against a fake `AudioContext` whose oscillators end when the test says so: the output is
 * suspended when the LAST tone in flight ends (not the first), resumed by the next tone, closed when
 * the app leaves the screen (web visibility AND Android's foreground event), and rebuilt afterwards.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The Android ringer, as `window.canariAudio` would answer it (`androidRinger.ts`). */
const ringer = vi.hoisted(() => ({ silences: false, pending: false }));
vi.mock('$lib/mobile/androidRinger', () => ({
  ringerSilencesAppTones: () => ringer.silences,
  ringerTonePending: () => ringer.pending,
  whenRingerTold: (run: () => void) =>
    window.addEventListener('canari:ringer', run, { once: true }),
}));

import { playTone, resetToneOutputForTest, type ToneScore } from '$lib/utils/toneOutput';
import { reportCallSoundPhase, resetCallSoundGateForTest } from '$lib/utils/callSoundGate';

class FakeOscillator extends EventTarget {
  disconnect = vi.fn();
  /** What the audio thread does when the scheduled stop time passes. */
  end() {
    this.dispatchEvent(new Event('ended'));
  }
}

const contexts: FakeContext[] = [];

class FakeContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  resume = vi.fn(() => {
    this.state = 'running';
    return Promise.resolve();
  });
  suspend = vi.fn(() => {
    this.state = 'suspended';
    return Promise.resolve();
  });
  close = vi.fn(() => {
    this.state = 'closed';
    return Promise.resolve();
  });
  constructor() {
    contexts.push(this);
  }
}

/** A tone of `voices` oscillators; the test ends them by hand. */
function tone(voices: number, out: FakeOscillator[]): ToneScore {
  return () => {
    const made = Array.from({ length: voices }, () => new FakeOscillator());
    out.push(...made);
    return made as unknown as OscillatorNode[];
  };
}

function setPageVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  ringer.silences = false;
  ringer.pending = false;
  contexts.length = 0;
  resetToneOutputForTest();
  vi.stubGlobal('AudioContext', FakeContext);
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'visibilityState');
  Reflect.deleteProperty(window, '__canariForeground');
});

it('suspends the output once the last tone in flight has ended, not before', () => {
  const voices: FakeOscillator[] = [];
  playTone('ring', tone(2, voices));
  playTone('send', tone(1, voices));
  const [ctx] = contexts;
  expect(contexts).toHaveLength(1);

  voices[0].end();
  voices[2].end();
  expect(ctx.suspend, 'one ring voice is still sounding').not.toHaveBeenCalled();
  voices[1].end();
  expect(ctx.suspend).toHaveBeenCalledTimes(1);
  expect(voices.every((v) => v.disconnect.mock.calls.length === 1)).toBe(true);
});

it('the next tone resumes the suspended output instead of opening a second one', () => {
  const voices: FakeOscillator[] = [];
  playTone('notification', tone(1, voices));
  voices[0].end();
  const [ctx] = contexts;
  expect(ctx.state).toBe('suspended');

  playTone('read', tone(1, voices));
  expect(contexts).toHaveLength(1);
  expect(ctx.resume).toHaveBeenCalledTimes(1);
});

it('closes the output when the page is hidden, and the next tone opens a fresh one', () => {
  const voices: FakeOscillator[] = [];
  playTone('notification', tone(1, voices));
  const [first] = contexts;
  setPageVisibility('hidden');
  expect(first.close).toHaveBeenCalledTimes(1);

  // A voice of the closed context ending late must not suspend anything.
  voices[0].end();
  expect(first.suspend).not.toHaveBeenCalled();

  setPageVisibility('visible');
  playTone('send', tone(1, voices));
  expect(contexts).toHaveLength(2);
  voices[1].end();
  expect(contexts[1].suspend, 'the new output counts from zero').toHaveBeenCalledTimes(1);
});

it('closes the output when Android says the app left the foreground (its visibility never moves)', () => {
  playTone('notification', tone(1, []));
  Reflect.set(window, '__canariForeground', false);
  window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground: false } }));
  expect(contexts[0].close).toHaveBeenCalledTimes(1);
});

it("a call holds the app's sound: an app tone opens no output, the call's own ring still plays", () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  reportCallSoundPhase('call-service-test', 'calling');
  try {
    const voices: FakeOscillator[] = [];
    playTone('message', tone(1, voices));
    playTone('read', tone(1, voices));
    expect(contexts, 'no output opened for a silenced tone').toHaveLength(0);
    expect(voices).toHaveLength(0);

    playTone('incoming-call ring', tone(2, voices), 'call');
    expect(contexts).toHaveLength(1);
    expect(voices).toHaveLength(2);
    // The ring is the call's own and is not counted; the two app tones are.
    reportCallSoundPhase('call-service-test', 'ended');
    expect(info.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      '2 tone(s) silenced during the call'
    );
  } finally {
    info.mockRestore();
    resetCallSoundGateForTest();
  }
  playTone('message', tone(1, []));
  expect(contexts, 'released at the end of the call').toHaveLength(1);
});

it('a tone that fails to schedule leaves no output running', () => {
  playTone('broken', () => {
    throw new Error('no oscillator');
  });
  expect(contexts[0].suspend).toHaveBeenCalledTimes(1);
});

it('plays no app tone while the Android ringer is silent or vibrate, and opens no output', () => {
  ringer.silences = true;
  const voices: FakeOscillator[] = [];
  expect(playTone('send', tone(1, voices))).toHaveLength(0);
  expect(contexts).toHaveLength(0);
  // The call's own ring is not an app tone: the native ring plan decides it.
  expect(playTone('ring', tone(1, voices), 'call')).toHaveLength(1);
});

it('an app tone asked before the ringer mode is told waits for it, then plays; no timer', () => {
  ringer.pending = true;
  const voices: FakeOscillator[] = [];
  expect(playTone('send', tone(1, voices))).toHaveLength(0);
  // Nothing decided, nothing opened, nothing played while the mode is unknown.
  expect(contexts).toHaveLength(0);
  expect(voices).toHaveLength(0);
  // The shell's push arrives, the mode is normal: the tone asked before it now plays.
  ringer.pending = false;
  window.dispatchEvent(new Event('canari:ringer'));
  expect(voices).toHaveLength(1);
});

it('an app tone that waited is silenced when the told mode is silent', () => {
  ringer.pending = true;
  const voices: FakeOscillator[] = [];
  playTone('send', tone(1, voices));
  ringer.pending = false;
  ringer.silences = true;
  window.dispatchEvent(new Event('canari:ringer'));
  expect(voices).toHaveLength(0);
  expect(contexts).toHaveLength(0);
});

it('the call ring never waits for the ringer mode', () => {
  ringer.pending = true;
  expect(playTone('ring', tone(1, []), 'call')).toHaveLength(1);
});
