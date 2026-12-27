import { beforeEach, describe, expect, it, vi } from 'vitest';

const logs: string[] = [];
vi.mock('$lib/utils/sessionLog', () => ({
  appendLog: (msg: string) => logs.push(msg),
}));

import { m } from '$lib/paraglide/messages';
import {
  NATIVE_CALL_EVENT,
  callStartsOnSpeaker,
  hasAndroidCallService,
  nextSpeakerDefault,
  ongoingCallSpec,
  openAndroidCallSession,
  parseNativeCallEvent,
  releaseCallServiceOfPreviousPage,
  askCallChannelDndIfOwed,
  type AndroidCallBridge,
  type AndroidCallHost,
  type OngoingCallSpec,
} from './androidCallService';

/** What the recording bridge's `isDndRegrantOwed` answers. */
let dndOwed = false;

/** A window with a recording `canariCall` and a real event target the test can dispatch on. */
function host(withBridge = true) {
  const calls: { method: keyof AndroidCallBridge; arg: string; callId?: string }[] = [];
  const target = new EventTarget();
  const bridge: AndroidCallBridge = {
    start: (arg) => calls.push({ method: 'start', arg }),
    update: (arg) => calls.push({ method: 'update', arg }),
    stop: (callId, arg) => calls.push({ method: 'stop', arg, callId }),
    pageLoaded: () => calls.push({ method: 'pageLoaded', arg: '' }),
    ringStart: (arg) => calls.push({ method: 'ringStart', arg }),
    ringStop: (callId, arg) => calls.push({ method: 'ringStop', arg, callId }),
    isDndRegrantOwed: () => {
      calls.push({ method: 'isDndRegrantOwed', arg: '' });
      return Promise.resolve(dndOwed);
    },
    dndRegrantAnswered: (arg) => calls.push({ method: 'dndRegrantAnswered', arg }),
    openCallChannelSettings: () => calls.push({ method: 'openCallChannelSettings', arg: '' }),
    askFocus: (callId, arg) => calls.push({ method: 'askFocus', arg, callId }),
  };
  const h: AndroidCallHost & { emit: (detail: unknown) => void } = {
    canariCall: withBridge ? bridge : undefined,
    addEventListener: (t, l) => target.addEventListener(t, l),
    removeEventListener: (t, l) => target.removeEventListener(t, l),
    // Every event names a call; this call's unless the test says otherwise.
    emit: (detail) =>
      target.dispatchEvent(
        new CustomEvent(NATIVE_CALL_EVENT, {
          detail:
            typeof detail === 'object' && detail !== null && !('callId' in detail)
              ? { callId: CALL, ...detail }
              : detail,
        })
      ),
  };
  return { h, calls };
}

const CALL = 'call-1';

/** A session for {@link CALL}. */
function open(
  h: AndroidCallHost,
  onHangUp = () => {},
  onRoute: (a: boolean) => void = () => {},
  onMute = () => {}
) {
  return openAndroidCallSession(h, { onHangUp, onRoute, onMute }, CALL);
}

const SPEC: OngoingCallSpec = {
  title: 'Bob',
  text: 'Appel audio',
  connectedAtMs: 1_000,
  speaker: false,
  peerUserId: 'user-bob',
  muted: false,
  speakerChosen: false,
};

/** The page's facts about a call with Bob. */
function facts(
  connectedAtMs: number | null,
  speaker: boolean,
  muted = false,
  speakerChosen = false
) {
  return { title: 'Bob', peerUserId: 'user-bob', connectedAtMs, speaker, speakerChosen, muted };
}

beforeEach(() => {
  logs.length = 0;
});

describe('callStartsOnSpeaker - where the voice starts', () => {
  it('an audio call starts on the earpiece (or a headset), a video call on the loudspeaker', () => {
    expect(callStartsOnSpeaker(false)).toBe(false);
    expect(callStartsOnSpeaker(true)).toBe(true);
  });
});

describe('nextSpeakerDefault - the default as the call goes on', () => {
  it('starts where callStartsOnSpeaker says', () => {
    expect(nextSpeakerDefault(null, false)).toBe(false);
    expect(nextSpeakerDefault(null, true)).toBe(true);
  });

  it('moves to the loudspeaker when video shows mid-call, and never back when it stops', () => {
    expect(nextSpeakerDefault(false, true)).toBe(true);
    expect(nextSpeakerDefault(true, false)).toBe(true);
    expect(nextSpeakerDefault(false, false)).toBe(false);
  });
});

describe('speakerChosen - a default and a tap are told apart natively', () => {
  it('crosses the bridge as given, so a default yields to a headset and a tap does not', () => {
    expect(ongoingCallSpec('live', true, facts(42, true))?.speakerChosen).toBe(false);
    expect(ongoingCallSpec('live', true, facts(42, true, false, true))?.speakerChosen).toBe(true);
  });
});

describe('ongoingCallSpec - when the service holds the call', () => {
  it('starts nothing before the microphone is held: the grant prompt of a first call comes after the tap', () => {
    expect(ongoingCallSpec('ringing', false, facts(null, false))).toBeNull();
    expect(ongoingCallSpec('connecting', false, facts(null, false))).toBeNull();
  });

  it("describes the caller's ring and the callee's connecting, with no chronometer yet", () => {
    expect(ongoingCallSpec('ringing', true, facts(null, true))).toMatchObject({
      title: 'Bob',
      connectedAtMs: null,
    });
    expect(ongoingCallSpec('connecting', true, facts(null, false))).toMatchObject({
      connectedAtMs: null,
      speaker: false,
    });
  });

  it('says the peer is lost before the first connection, with no chronometer', () => {
    expect(ongoingCallSpec('peer-lost', true, facts(null, false))).toMatchObject({
      text: m.call_peer_lost({ name: 'Bob' }),
      connectedAtMs: null,
    });
  });

  it('carries the peer, whose photo the notification draws, and the mute its action shows', () => {
    expect(ongoingCallSpec('live', true, facts(42, false, true))).toMatchObject({
      peerUserId: 'user-bob',
      muted: true,
    });
  });

  it('carries connectedAt as the chronometer base once live, and while reconnecting', () => {
    expect(ongoingCallSpec('live', true, facts(42, true))?.connectedAtMs).toBe(42);
    expect(ongoingCallSpec('reconnecting', true, facts(42, true))?.connectedAtMs).toBe(42);
  });

  it('holds nothing while ringing in, once ended, or idle', () => {
    for (const kind of ['incoming', 'ended', 'idle'] as const) {
      expect(ongoingCallSpec(kind, true, facts(42, true))).toBeNull();
    }
  });

  it('never puts the running timer in the text: the chronometer is native, and the text changes only with the state', () => {
    const a = ongoingCallSpec('live', true, facts(42, true));
    const b = ongoingCallSpec('live', true, facts(42, true));
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('the notification mute', () => {
  it('toggles the microphone of the running call and leaves the service in place', () => {
    const { h, calls } = host();
    const onMute = vi.fn();
    const session = open(
      h,
      () => {},
      () => {},
      onMute
    );
    session.publish(SPEC, 'live');
    h.emit({ kind: 'mute' });
    session.publish({ ...SPEC, muted: true }, 'muted');
    expect(onMute).toHaveBeenCalledTimes(1);
    expect(calls.map((c) => c.method)).toEqual(['start', 'update']);
    expect(JSON.parse(calls[1].arg).muted).toBe(true);
  });

  it('a mute with no service started does nothing', () => {
    const { h } = host();
    const onMute = vi.fn();
    open(
      h,
      () => {},
      () => {},
      onMute
    );
    h.emit({ kind: 'mute' });
    expect(onMute).not.toHaveBeenCalled();
  });
});

describe('the audio focus (D056, decided 2026-11-12)', () => {
  it('hands a loss, a refused ask and the return to the call, never a hang-up', () => {
    const { h, calls } = host();
    const onFocus = vi.fn();
    const onHangUp = vi.fn();
    const session = openAndroidCallSession(h, { onHangUp, onFocus }, CALL);
    session.publish(SPEC, 'live');
    h.emit({ kind: 'focus', code: 'lost', reason: 'LOSS_TRANSIENT' });
    h.emit({ kind: 'focus', code: 'refused', reason: 'refused: an unmute tap' });
    h.emit({ kind: 'focus', code: 'gained', reason: 'GAIN' });
    expect(onFocus.mock.calls).toEqual([['lost'], ['refused'], ['gained']]);
    expect(onHangUp).not.toHaveBeenCalled();
    expect(calls.map((c) => c.method)).toEqual(['start']);
  });

  it('a permanent LOSS, no gain ever: the member asks again through the bridge, for this call', () => {
    const { h, calls } = host();
    const onFocus = vi.fn();
    const session = openAndroidCallSession(h, { onHangUp: () => {}, onFocus }, CALL);
    session.publish(SPEC, 'live');
    h.emit({ kind: 'focus', code: 'lost', reason: 'LOSS' });
    session.askFocus('an unmute tap');
    expect(calls.at(-1)).toEqual({ method: 'askFocus', arg: 'an unmute tap', callId: CALL });
    h.emit({ kind: 'focus', code: 'gained', reason: 'granted: an unmute tap' });
    expect(onFocus.mock.calls).toEqual([['lost'], ['gained']]);
  });

  it('a focus refused at the start hands over a loss before any gain, and an ask releases it', () => {
    const { h, calls } = host();
    const onFocus = vi.fn();
    const session = openAndroidCallSession(h, { onHangUp: () => {}, onFocus }, CALL);
    session.publish(SPEC, 'live');
    // A cellular call holds the focus: the service starts the call held, no GAIN before it.
    h.emit({ kind: 'focus', code: 'lost', reason: "refused at the call's start" });
    expect(onFocus.mock.calls).toEqual([['lost']]);
    session.askFocus('an unmute tap');
    expect(calls.at(-1)).toEqual({ method: 'askFocus', arg: 'an unmute tap', callId: CALL });
    h.emit({ kind: 'focus', code: 'gained', reason: 'granted: an unmute tap' });
    expect(onFocus.mock.calls).toEqual([['lost'], ['gained']]);
  });

  it('asks nothing of a service that is not running for the call', () => {
    const { h, calls } = host();
    const session = openAndroidCallSession(h, { onHangUp: () => {} }, CALL);
    session.askFocus('a mute tap');
    session.publish(SPEC, 'live');
    h.emit({ kind: 'stopped', reason: 'killed' });
    session.askFocus('a mute tap');
    expect(calls.filter((c) => c.method === 'askFocus')).toEqual([]);
  });

  it("drops another call's focus event, and one reaching a session whose service is not started", () => {
    const { h } = host();
    const onFocus = vi.fn();
    openAndroidCallSession(h, { onHangUp: () => {}, onFocus }, CALL);
    h.emit({ callId: 'call-0', kind: 'focus', code: 'lost', reason: 'LOSS' });
    h.emit({ kind: 'focus', code: 'lost', reason: 'LOSS' });
    expect(onFocus).not.toHaveBeenCalled();
  });

  it('a service that stops while held releases the hold it handed over - once', () => {
    const { h } = host();
    const onFocus = vi.fn();
    const session = openAndroidCallSession(h, { onHangUp: () => {}, onFocus }, CALL);
    session.publish(SPEC, 'live');
    h.emit({ kind: 'focus', code: 'lost', reason: 'LOSS' });
    h.emit({ kind: 'stopped', reason: 'killed by the system' });
    // Released by the stop itself, while the call goes on on screen - not only at the surface's close.
    expect(onFocus.mock.calls).toEqual([['lost'], ['released']]);
    session.dispose();
    expect(onFocus.mock.calls).toEqual([['lost'], ['released']]);
  });

  it('closing the call surface while held releases the hold; nothing is released when none is held', () => {
    const held = host();
    const onFocus = vi.fn();
    const session = openAndroidCallSession(held.h, { onHangUp: () => {}, onFocus }, CALL);
    session.publish(SPEC, 'live');
    held.h.emit({ kind: 'focus', code: 'lost', reason: 'LOSS' });
    session.dispose();
    expect(onFocus.mock.calls).toEqual([['lost'], ['released']]);

    const free = host();
    const onFree = vi.fn();
    const other = openAndroidCallSession(free.h, { onHangUp: () => {}, onFocus: onFree }, CALL);
    other.publish(SPEC, 'live');
    free.h.emit({ kind: 'focus', code: 'lost', reason: 'LOSS' });
    free.h.emit({ kind: 'focus', code: 'gained', reason: 'GAIN' });
    other.dispose();
    expect(onFree.mock.calls).toEqual([['lost'], ['gained']]);
  });

  /**
   * A HOLD THAT ENDS BECAUSE THE CALL ENDS IS NOT A RELEASE (re-review of #3395): a `released`
   * handed over before the hang-up would enable the tracks, tell the partner and toast during the
   * ended summary. The call's own end clears its hold.
   */
  it('a hang-up from the notification while held ends the call and hands over no release', () => {
    const { h } = host();
    const order: string[] = [];
    const session = openAndroidCallSession(
      h,
      { onHangUp: () => order.push('hangup'), onFocus: (s) => order.push(s) },
      CALL
    );
    session.publish(SPEC, 'live');
    h.emit({ kind: 'focus', code: 'lost', reason: 'LOSS' });
    h.emit({ kind: 'hangup' });
    session.dispose();
    expect(order).toEqual(['lost', 'hangup']);
  });

  it('the page stopping the service once the call is over forgets the hold: the close sends nothing', () => {
    const { h } = host();
    const onFocus = vi.fn();
    const session = openAndroidCallSession(h, { onHangUp: () => {}, onFocus }, CALL);
    session.publish(SPEC, 'live');
    h.emit({ kind: 'focus', code: 'lost', reason: 'LOSS' });
    session.publish(null, 'the call ended');
    session.dispose();
    expect(onFocus.mock.calls).toEqual([['lost']]);
  });
});

describe('openAndroidCallSession - the bridge', () => {
  it('says at ERROR level, once, that a build without the bridge cannot keep the call off screen', () => {
    const { h } = host(false);
    const session = open(h);
    session.publish(SPEC, 'live');
    session.publish(null, 'ended');
    session.dispose();
    expect(
      logs.filter((l) => l.includes('ERROR') && l.includes('no ongoing-call service'))
    ).toHaveLength(1);
  });

  it('starts once, updates only on a change, and stops at the end', () => {
    const { h, calls } = host();
    const session = open(h);
    session.publish({ ...SPEC, connectedAtMs: null }, 'ringing');
    session.publish({ ...SPEC, connectedAtMs: null }, 'ringing again');
    session.publish(SPEC, 'live');
    session.publish({ ...SPEC, speaker: true }, 'loudspeaker');
    session.publish(null, 'ended');
    expect(calls.map((c) => c.method)).toEqual(['start', 'update', 'update', 'stop']);
    expect(JSON.parse(calls[0].arg)).toEqual({ ...SPEC, connectedAtMs: null, callId: CALL });
    expect(JSON.parse(calls[1].arg).callId).toBe(CALL);
    expect(calls[3]).toMatchObject({ arg: 'ended', callId: CALL });
  });

  it('a stop with nothing started sends nothing', () => {
    const { h, calls } = host();
    const session = open(h);
    session.publish(null, 'declined');
    session.dispose();
    expect(calls).toEqual([]);
  });

  it('dispose stops a started service and stops listening', () => {
    const { h, calls } = host();
    const onHangUp = vi.fn();
    const session = open(h, onHangUp);
    session.publish(SPEC, 'live');
    session.dispose();
    expect(calls.map((c) => c.method)).toEqual(['start', 'stop']);
    h.emit({ kind: 'hangup' });
    expect(onHangUp).not.toHaveBeenCalled();
  });

  it("hands the notification's hang-up to the call, and sends no stop afterwards: the service already left", () => {
    const { h, calls } = host();
    const onHangUp = vi.fn();
    const session = open(h, onHangUp);
    session.publish(SPEC, 'live');
    h.emit({ kind: 'hangup' });
    session.publish(null, 'ended');
    session.dispose();
    expect(onHangUp).toHaveBeenCalledTimes(1);
    expect(calls.map((c) => c.method)).toEqual(['start']);
  });

  it('a refusal coded `refused` is logged at ERROR and never asked again, even on a resume', () => {
    const { h, calls } = host();
    const session = open(h);
    session.publish(SPEC, 'live');
    h.emit({ kind: 'failed', code: 'refused', reason: 'start: RECORD_AUDIO is not granted' });
    h.emit({ kind: 'foreground' });
    session.publish({ ...SPEC, speaker: true }, 'loudspeaker');
    session.publish(null, 'ended');
    expect(calls.map((c) => c.method)).toEqual(['start']);
    expect(
      logs.some((l) => l.includes('ERROR ongoing-call service refused: start: RECORD_AUDIO'))
    ).toBe(true);
  });

  it('an `off-screen` refusal waits for the resume EVENT, then asks once with the current description', () => {
    const { h, calls } = host();
    const session = open(h);
    session.publish({ ...SPEC, connectedAtMs: null }, 'ringing');
    h.emit({ kind: 'failed', code: 'off-screen', reason: 'start: the app is not on screen' });
    // Nothing is sent while waiting: no clock, no retry loop.
    session.publish(SPEC, 'live');
    expect(calls.map((c) => c.method)).toEqual(['start']);
    expect(logs.some((l) => l.includes('WARN ongoing-call service refused'))).toBe(true);
    h.emit({ kind: 'foreground' });
    expect(calls.map((c) => c.method)).toEqual(['start', 'start']);
    expect(JSON.parse(calls[1].arg)).toEqual({ ...SPEC, callId: CALL });
    session.publish(null, 'ended');
    expect(calls.map((c) => c.method)).toEqual(['start', 'start', 'stop']);
  });

  it('a second `off-screen` refusal in the same call is final', () => {
    const { h, calls } = host();
    const session = open(h);
    session.publish(SPEC, 'live');
    h.emit({ kind: 'failed', code: 'off-screen', reason: 'a' });
    h.emit({ kind: 'foreground' });
    h.emit({ kind: 'failed', code: 'off-screen', reason: 'b' });
    h.emit({ kind: 'foreground' });
    session.publish({ ...SPEC, speaker: true }, 'loudspeaker');
    session.publish(null, 'ended');
    expect(calls.map((c) => c.method)).toEqual(['start', 'start']);
    expect(logs.some((l) => l.includes('ERROR ongoing-call service refused: b'))).toBe(true);
  });

  it('a `foreground` nobody waits for asks nothing', () => {
    const { h, calls } = host();
    const session = open(h);
    session.publish(SPEC, 'live');
    h.emit({ kind: 'foreground' });
    expect(calls.map((c) => c.method)).toEqual(['start']);
  });

  it('a call that ends while waiting for the resume asks nothing on the resume', () => {
    const { h, calls } = host();
    const session = open(h);
    session.publish(SPEC, 'live');
    h.emit({ kind: 'failed', code: 'off-screen', reason: 'a' });
    session.publish(null, 'ended');
    h.emit({ kind: 'foreground' });
    expect(calls.map((c) => c.method)).toEqual(['start']);
  });

  it('a stop Android made on its own is a WARN, and the session asks nothing more', () => {
    const { h, calls } = host();
    const session = open(h);
    session.publish(SPEC, 'live');
    h.emit({ kind: 'stopped', reason: 'the task was removed from Recents' });
    session.publish(null, 'ended');
    expect(calls.map((c) => c.method)).toEqual(['start']);
    expect(logs.some((l) => l.includes('WARN ongoing-call service stopped by Android'))).toBe(true);
  });

  it("an event of another call (an earlier one's, landing late) is dropped", () => {
    const { h, calls } = host();
    const onHangUp = vi.fn();
    const session = open(h, onHangUp);
    session.publish(SPEC, 'live');
    h.emit({ callId: 'call-0', kind: 'hangup' });
    h.emit({ callId: 'call-0', kind: 'stopped', reason: 'x' });
    session.publish(null, 'ended');
    expect(onHangUp).not.toHaveBeenCalled();
    expect(calls.map((c) => c.method)).toEqual(['start', 'stop']);
    expect(logs.some((l) => l.includes('of another call'))).toBe(true);
  });

  it('the route is unavailable while a start waits for the screen, and for good once refused', () => {
    const { h } = host();
    const route: boolean[] = [];
    const session = open(
      h,
      () => {},
      (a) => route.push(a)
    );
    session.publish(SPEC, 'live');
    h.emit({ kind: 'failed', code: 'off-screen', reason: 'a' });
    expect(route).toEqual([false]);
    h.emit({ kind: 'foreground' });
    expect(route).toEqual([false, true]);
    h.emit({ kind: 'failed', code: 'refused', reason: 'b' });
    expect(route).toEqual([false, true, false]);
  });

  it('the route is unavailable once Android stopped the service on its own', () => {
    const { h } = host();
    const route: boolean[] = [];
    const session = open(
      h,
      () => {},
      (a) => route.push(a)
    );
    session.publish(SPEC, 'live');
    h.emit({ kind: 'stopped', reason: 'destroyed' });
    expect(route).toEqual([false]);
  });

  it('an event it cannot read is logged, never guessed at', () => {
    const { h } = host();
    open(h);
    h.emit({ kind: 'teleported' });
    expect(logs.some((l) => l.includes('ERROR unreadable canari:call-native'))).toBe(true);
  });
});

describe('the page-load release and the speaker route', () => {
  it('a page that loads tells native once, which stops a service the previous page left', () => {
    const { h, calls } = host();
    releaseCallServiceOfPreviousPage(h);
    expect(calls.map((c) => c.method)).toEqual(['pageLoaded']);
  });

  it('without the bridge there is no service, no release to ask, and no speaker route', () => {
    const { h, calls } = host(false);
    releaseCallServiceOfPreviousPage(h);
    expect(calls).toEqual([]);
    expect(hasAndroidCallService(h)).toBe(false);
    expect(hasAndroidCallService(host().h)).toBe(true);
  });
});

describe('parseNativeCallEvent', () => {
  it('reads the six kinds the Kotlin side sends and nothing else', () => {
    const c = { callId: 'c' };
    expect(parseNativeCallEvent({ ...c, kind: 'started' })).toEqual({ ...c, kind: 'started' });
    expect(parseNativeCallEvent({ ...c, kind: 'hangup' })).toEqual({ ...c, kind: 'hangup' });
    expect(parseNativeCallEvent({ ...c, kind: 'mute' })).toEqual({ ...c, kind: 'mute' });
    expect(parseNativeCallEvent({ ...c, kind: 'foreground' })).toEqual({
      ...c,
      kind: 'foreground',
    });
    expect(parseNativeCallEvent({ ...c, kind: 'failed', code: 'off-screen', reason: 'x' })).toEqual(
      {
        ...c,
        kind: 'failed',
        code: 'off-screen',
        reason: 'x',
      }
    );
    // A refusal is acted on by its code: one without a known code is unreadable, never guessed.
    expect(parseNativeCallEvent({ ...c, kind: 'failed', reason: 'x' })).toBeNull();
    expect(parseNativeCallEvent({ ...c, kind: 'failed', code: 'later', reason: 'x' })).toBeNull();
    // An event names its call, or it cannot be told from an earlier call's.
    expect(parseNativeCallEvent({ kind: 'started' })).toBeNull();
    expect(parseNativeCallEvent({ callId: '', kind: 'started' })).toBeNull();
    expect(parseNativeCallEvent({ ...c, kind: 'stopped', reason: 'y' })).toEqual({
      ...c,
      kind: 'stopped',
      reason: 'y',
    });
    expect(parseNativeCallEvent({ ...c, kind: 'other' })).toBeNull();
    expect(parseNativeCallEvent(null)).toBeNull();
    expect(parseNativeCallEvent('started')).toBeNull();
  });

  it('reads the applied output: true, false, or unknown when the platform routes', () => {
    const c = { callId: 'c' };
    expect(parseNativeCallEvent({ ...c, kind: 'output', speaker: true })).toEqual({
      ...c,
      kind: 'output',
      speaker: true,
    });
    expect(parseNativeCallEvent({ ...c, kind: 'output', speaker: false })).toEqual({
      ...c,
      kind: 'output',
      speaker: false,
    });
    expect(parseNativeCallEvent({ ...c, kind: 'output' })).toEqual({
      ...c,
      kind: 'output',
      speaker: null,
    });
    expect(parseNativeCallEvent({ ...c, kind: 'output', speaker: 'yes' })).toBeNull();
    for (const state of ['lost', 'gained', 'refused'] as const) {
      expect(parseNativeCallEvent({ ...c, kind: 'focus', code: state, reason: 'R' })).toEqual({
        ...c,
        kind: 'focus',
        state,
        reason: 'R',
      });
    }
    expect(parseNativeCallEvent({ ...c, kind: 'focus', code: 'released' })).toBeNull();
    expect(parseNativeCallEvent({ ...c, kind: 'focus' })).toBeNull();
    expect(parseNativeCallEvent({ ...c, kind: 'focus', code: 'other' })).toBeNull();
  });
});

describe('the calls channel Do Not Disturb ask (Canari ring, 2026-11-01)', () => {
  beforeEach(() => {
    dndOwed = false;
  });

  type Shown = { message: string; action: { label: string; run: () => void }; onClose: () => void };

  it('asks when native says the old channel had it; the button answers it and opens the settings', async () => {
    dndOwed = true;
    const { h, calls } = host();
    const shown: Shown[] = [];
    await askCallChannelDndIfOwed(h, (message, action, onClose) =>
      shown.push({ message, action, onClose })
    );
    expect(shown).toHaveLength(1);
    expect(shown[0].message).not.toBe('');
    // Only ASKING clears nothing: an ask nobody saw is asked again.
    expect(calls.map((c) => c.method)).toEqual(['isDndRegrantOwed']);
    shown[0].action.run();
    expect(calls.map((c) => [c.method, c.arg])).toEqual([
      ['isDndRegrantOwed', ''],
      ['dndRegrantAnswered', 'settings'],
      ['openCallChannelSettings', ''],
    ]);
  });

  it('closing the notice answers it too, without opening anything', async () => {
    dndOwed = true;
    const { h, calls } = host();
    const shown: Shown[] = [];
    await askCallChannelDndIfOwed(h, (message, action, onClose) =>
      shown.push({ message, action, onClose })
    );
    shown[0].onClose();
    expect(calls.map((c) => [c.method, c.arg])).toEqual([
      ['isDndRegrantOwed', ''],
      ['dndRegrantAnswered', 'dismissed'],
    ]);
  });

  it('shows nothing when nothing is owed, or with no bridge', async () => {
    const shown: string[] = [];
    await askCallChannelDndIfOwed(host().h, (message) => shown.push(message));
    await askCallChannelDndIfOwed(host(false).h, (message) => shown.push(message));
    expect(shown).toEqual([]);
  });

  it('a bridge that cannot answer shows nothing and is said at error level', async () => {
    const { h } = host();
    h.canariCall!.isDndRegrantOwed = () => Promise.reject(new Error('the bridge port is absent'));
    const shown: string[] = [];
    await askCallChannelDndIfOwed(h, (message) => shown.push(message));
    expect(shown).toEqual([]);
    expect(logs.some((l) => l.includes('ERROR asking the shell'))).toBe(true);
  });
});
