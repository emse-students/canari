import { onAppScreenChange } from '$lib/utils/appForeground';
import { callHoldsAppSound, noteToneSilenced } from '$lib/utils/callSoundGate';
import { Log } from '$lib/utils/Log';
import { armAudioSession } from '$lib/utils/audioSession';
import {
  ringerSilencesAppTones,
  ringerTonePending,
  whenRingerTold,
} from '$lib/mobile/androidRinger';

/**
 * THE APP'S ONE SOUND OUTPUT FOR SYNTHESISED TONES, AND THE RULE IT EXISTS FOR: THE APP HOLDS NO
 * AUDIO OUTPUT WHEN IT IS NOT PLAYING SOMETHING.
 *
 * MEASURED 2026-10-09 on a Pixel 6a running the store app 1.1.2 (`adb shell dumpsys audio`): the
 * Canari process held an AAudio output stream (usage MEDIA, mono 48 kHz) in state `started`
 * PERMANENTLY - in the background too, while Android's cached-app freezer had the process frozen.
 * When a push thawed it, logcat said `AudioTrack: restartIfDisabled(): releaseBuffer() track ...
 * disabled due to previous underrun, restarting`, and the user heard strange looping noises exactly
 * as notifications arrived. `appops set fr.emse.canari PLAY_AUDIO deny` silenced them while the
 * native banners still posted, so the source was the WebView's own output.
 *
 * That output was the notification tones' `AudioContext`: created on the first tone and never
 * suspended or closed. A running context renders silence for ever, so the stream stays `started`
 * whether or not anything is audible; freezing the process starves it, and thawing it replays
 * whatever the buffer held.
 *
 * So the lifetime of the output is now the lifetime of the SOUND, decided by events and never by a
 * clock:
 *
 * - Each tone's oscillators are counted in flight; the `ended` of the last one SUSPENDS the context,
 *   which stops the platform stream (`suspend()` is the Web Audio call that powers the hardware down).
 * - The next tone resumes it.
 * - The app leaving the screen (`visibilitychange` hidden, or `canari:foreground` false on Android,
 *   whose visibility API never changes) CLOSES it outright - a frozen process must hold nothing -
 *   and the next tone builds a new one.
 *
 * ONE CONTEXT FOR THE WHOLE APP, held here rather than per `useNotifications()` instance: there are
 * two instances (the background service and the chat page), and each used to open its own.
 */

/**
 * Schedules one tone on `ctx`, starting at `startAt`, and returns every source it started - the
 * palette's oscillators, or the incoming ring's looping buffer. Each must be `start`ed AND end: an
 * oscillator by its scheduled `stop`, a looping source by the `stop()` its owner calls - their
 * `ended` is what releases the output.
 */
export type ToneScore = (ctx: AudioContext, startAt: number) => AudioScheduledSourceNode[];

let context: AudioContext | null = null;
let inFlight = 0;
let screenWatchArmed = false;

/** Closes the context outright, dropping anything still scheduled on it. */
function release(reason: string): void {
  const ctx = context;
  if (!ctx) return;
  Log.d('AUDIO', `tone output closed (${reason}), ${inFlight} tone voice(s) dropped`);
  context = null;
  inFlight = 0;
  ctx.close().catch((e: unknown) => console.warn('[AUDIO] closing the tone output failed:', e));
}

/** Registers, once, the release on the app leaving the screen. */
function armScreenWatch(): void {
  if (screenWatchArmed) return;
  screenWatchArmed = true;
  onAppScreenChange((onScreen) => {
    if (!onScreen) release('the app left the screen');
  });
}

/** One source of `ctx` has ended: the last one in flight suspends the output. */
function voiceEnded(ctx: AudioContext, osc: AudioScheduledSourceNode): void {
  osc.disconnect();
  // A context closed since this voice started: its count is gone with it.
  if (ctx !== context) return;
  inFlight -= 1;
  suspendIfIdle(ctx, 'last tone ended');
}

/** Suspends `ctx` when nothing is in flight on it any more. */
function suspendIfIdle(ctx: AudioContext, reason: string): void {
  if (inFlight > 0) return;
  Log.d('AUDIO', `${reason}, suspending the tone output`);
  ctx
    .suspend()
    .catch((e: unknown) => console.warn('[AUDIO] suspending the tone output failed:', e));
}

/**
 * Plays one tone through the app's shared output, opening (or resuming) it for exactly as long as
 * the tone lasts.
 *
 * The resume is needed twice over: a context built before the page saw a gesture is born
 * `suspended`, and this module suspends it itself between tones. A suspended context accepts every
 * scheduling call and makes no sound. `resume()` may stay pending or reject when no gesture has ever
 * happened, which is the browser's decision and is logged, not reported.
 *
 * A CALL HOLDS THE SOUND (`callSoundGate`): while one rings out, rings in or runs, an `app` tone is
 * not played at all - no output is opened for it - and the skip is logged. Only the call's own ring
 * passes `call`.
 *
 * THE PHONE'S SILENCE HOLDS IT TOO (2026-11-04): on Android an `app` tone is refused unless the
 * ringer is normal (`androidRinger.ts`); on an iPhone the tone plays under the page's `ambient`
 * audio session (`audioSession.ts`), which the silent switch mutes.
 *
 * @param name What the tone is, for the log line.
 * @param score Builds and schedules the tone's oscillators.
 * @param purpose `app` for every app sound (message, send, read); `call` for the call's own ring.
 * @returns the sources started - empty when nothing was played. A looping source is stopped by its
 *   caller (`stop()`), which ends it and so releases the output.
 */
export function playTone(
  name: string,
  score: ToneScore,
  purpose: 'app' | 'call' = 'app'
): readonly AudioScheduledSourceNode[] {
  if (typeof window === 'undefined' || typeof AudioContext === 'undefined') return [];
  if (purpose === 'app' && callHoldsAppSound()) {
    // `Log.d`, one per tone = one per message: the COUNT reaches the in-app log on the gate's release.
    noteToneSilenced();
    Log.d('AUDIO', `${name} tone silenced - a call holds the app's sound`);
    return [];
  }
  if (purpose === 'app' && ringerTonePending()) {
    // Android has not told the ringer mode yet (a message is one-way: the first push follows the
    // document start by one round trip). The tone is neither played nor dropped: it is asked again
    // when the mode arrives, which decides it. No timer.
    whenRingerTold(() => {
      playTone(name, score, purpose);
    });
    return [];
  }
  if (purpose === 'app' && ringerSilencesAppTones()) {
    // `Log.i`: the in-app log keeps it, and a tone is a user event (a message, a send), not a loop.
    Log.i('AUDIO', `${name} tone silenced - the phone's ringer is silent or vibrate`);
    return [];
  }
  // The category is the page's before any output opens: `ambient`, which obeys the iPhone's switch.
  armAudioSession();
  armScreenWatch();
  if (!context) {
    Log.d('AUDIO', `opening the tone output for ${name}`);
    try {
      context = new AudioContext();
    } catch (e) {
      // The platform refused an output (a hardware limit, a sandboxed WebView): no tone, said once
      // per attempt, and nothing held.
      console.warn(`[AUDIO] no tone output could be opened for ${name}:`, e);
      return [];
    }
  }
  const ctx = context;
  if (ctx.state === 'suspended') {
    ctx
      .resume()
      .catch((e: unknown) => Log.d('AUDIO', `the browser kept the tone output suspended: ${e}`));
  }
  let voices: AudioScheduledSourceNode[];
  try {
    voices = score(ctx, ctx.currentTime + 0.01);
  } catch (e) {
    console.warn(`[AUDIO] the ${name} tone could not be scheduled:`, e);
    suspendIfIdle(ctx, `the ${name} tone failed`);
    return [];
  }
  inFlight += voices.length;
  for (const osc of voices) osc.addEventListener('ended', () => voiceEnded(ctx, osc));
  if (voices.length === 0) suspendIfIdle(ctx, `the ${name} tone scheduled nothing`);
  return voices;
}

/** Test seam: forgets the shared context and its count, as a fresh page load would. */
export function resetToneOutputForTest(): void {
  context = null;
  inFlight = 0;
}
