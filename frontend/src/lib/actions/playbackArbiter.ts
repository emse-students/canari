import { isAppOnScreen, onAppScreenChange } from '$lib/utils/appForeground';
import { isMobileTauriRuntime } from '$lib/utils/appVersion';
import { Log } from '$lib/utils/Log';
import { callHoldsAppSound, callSoundHeld } from '$lib/utils/callSoundGate';
import { armAudioSession, reportAudibleMedia } from '$lib/utils/audioSession';

/**
 * ONE MEDIA PLAYS AT A TIME, IN THE WHOLE APP (user, 2026-10-02: *"commencer une video doit en
 * arreter une autre ... pareil pour l'audio, les vocaux, etc."* - #1341 had let several conversation
 * videos play together, which is a wall of sound).
 *
 * THE ONE REGISTRY. Every `<video>` and `<audio>` that can make sound registers on mount and
 * unregisters on destroy: a conversation's video, a voice note, an audio attachment, a post's or a
 * reel's video, the full-screen viewer. A registered element CLAIMS on its own `play` event - so a
 * native control, a programmatic `play()` and a button all claim alike - and every other element then
 * playing is PAUSED. Paused, never reset: it keeps its position, its own `pause` handler flips its
 * button back to "play", and no `ended` fires.
 *
 * AMBIENT ELEMENTS (the feed's muted looping videos, `playWhileVisible`) are the background: they
 * claim only against each other, and they YIELD to everything else - a foreground media that starts
 * pauses them, and one scrolling into view does not start while a foreground media plays
 * ({@link isForegroundPlaying}). They never steal playback back from what the reader chose; they pick
 * up again once the foreground goes quiet ({@link onPlaybackIdle}).
 *
 * THE APP LEAVING THE SCREEN (2026-10-09, `toneOutput.ts` has the measurement): the app holds no
 * audio output when it is not playing something, and a frozen process plays nothing. So on leaving
 * the screen ({@link onAppScreenChange}) the AMBIENT videos are paused everywhere - nobody watches a
 * muted feed in the background - and on a native phone, which Android freezes in the background,
 * EVERY registered media is paused too: playback there would stop mid-stream and leave the output
 * `started`. A web or desktop tab keeps a voice note the reader started playing behind another tab.
 * Coming back resumes only the ambient video on screen, through {@link onPlaybackIdle}.
 *
 * A CALL HOLDS THE SOUND (`callSoundGate`, 2026-10-31): when a call starts ringing out or in, every
 * registered media playing WITH sound is paused, and one that starts with sound during the call (an
 * autoplaying reel, a live, a tap on a voice note) is paused on its `play`. Muted ones play on - until
 * they are unmuted (`volumechange`), which pauses them too.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: a refused `play()` raises no `play` event, so it claims nothing and
 * pauses nothing; notification sounds and a call's streams are not registered, so they are untouched.
 */
export interface PlaybackOptions {
  /** Background playback (muted feed videos): yields to every foreground media. */
  ambient?: boolean;
}

const registry = new Map<HTMLMediaElement, { ambient: boolean }>();
const idleListeners = new Set<() => void>();

function isPlaying(el: HTMLMediaElement) {
  return !el.paused && !el.ended;
}

/**
 * Whether `el` is registered here. The loudness route (`video/loudnessPlayback.ts`) routes only a
 * registered element: the pause this registry gives every media on a native app leaving the screen
 * is what releases its audio output.
 */
export function isArbitrated(el: HTMLMediaElement): boolean {
  return registry.has(el);
}

/** Whether a registered `<video>` (not an audio-only media) is playing right now. */
export function isVideoPlaying(): boolean {
  for (const el of registry.keys()) {
    if (el instanceof HTMLVideoElement && isPlaying(el)) return true;
  }
  return false;
}

/** Whether a non-ambient registered media (other than `except`) is playing right now. */
export function isForegroundPlaying(except?: HTMLMediaElement): boolean {
  for (const [el, { ambient }] of registry) {
    if (el !== except && !ambient && isPlaying(el)) return true;
  }
  return false;
}

/**
 * Tells the audio session (`audioSession.ts`) whether a registered media plays WITH SOUND - its
 * `playback` category, under which an explicitly unmuted reel or a voice note plays with the silent
 * switch on. Re-read on every event that can change it: play, pause, end, volume, a new source
 * (`emptied` / `loadstart`: a load resets `paused` without a `pause` event), unmount. A volume of 0
 * is silence, like `muted`.
 */
function reportAudible() {
  let audible = false;
  for (const el of registry.keys()) {
    if (isPlaying(el) && !el.muted && el.volume > 0) {
      audible = true;
      break;
    }
  }
  reportAudibleMedia(audible);
}

function isAnythingPlaying(): boolean {
  for (const el of registry.keys()) if (isPlaying(el)) return true;
  return false;
}

/**
 * Pauses every registered media playing but `except`, restricted to the ambient ones when
 * `ambientOnly`. `videoOnly` leaves audio-only media (a voice note) alone. Also what a recorder calls (without `except`): a microphone open next to a speaker
 * is feedback, and a clip with the previous one in it.
 */
export function pausePlayback(
  except?: HTMLMediaElement,
  ambientOnly = false,
  reason = 'claim',
  videoOnly = false
) {
  for (const [el, { ambient }] of registry) {
    if (el === except || !isPlaying(el)) continue;
    if (ambientOnly && !ambient) continue;
    if (videoOnly && !(el instanceof HTMLVideoElement)) continue;
    Log.d('VIDEO', `playback arbiter: pausing a ${el.tagName.toLowerCase()} (${reason})`);
    el.pause();
  }
}

/**
 * Pauses every registered media that is playing WITH SOUND: a call holds the app's sound
 * (`callSoundGate`). A muted one (the feed's ambient videos, a muted reel) plays on - it makes none.
 */
function pauseAudible(reason: string) {
  for (const el of registry.keys()) {
    if (!isPlaying(el) || el.muted) continue;
    Log.d('VIDEO', `playback arbiter: pausing a ${el.tagName.toLowerCase()} (${reason})`);
    el.pause();
  }
}

/** `el` starts playing: it takes the app's one playback, or - if ambient - gives way. */
export function claimPlayback(el: HTMLMediaElement) {
  const entry = registry.get(el);
  if (!entry) return;
  if (!el.muted && callHoldsAppSound()) {
    // An autoplay (a reel opened, a live joined) or a tap during a call: the call keeps the sound.
    Log.d(
      'VIDEO',
      `playback arbiter: a ${el.tagName.toLowerCase()} started with sound during a call - paused`
    );
    if (isPlaying(el)) el.pause();
    return;
  }
  if (entry.ambient) {
    if (isForegroundPlaying(el)) {
      // Raced a foreground media that started first: the background yields, it does not steal.
      Log.d(
        'VIDEO',
        'playback arbiter: an ambient video started under a foreground media, pausing it'
      );
      if (isPlaying(el)) el.pause();
      return;
    }
    pausePlayback(el, true, 'another ambient video took over');
    return;
  }
  pausePlayback(el, false, 'another media started');
}

/**
 * Subscribes to "nothing registered is playing any more" - after a pause, an end or an unmount. The
 * feed uses it to bring back the video on screen. Returns the unsubscribe.
 */
export function onPlaybackIdle(listener: () => void) {
  idleListeners.add(listener);
  return () => idleListeners.delete(listener);
}

function notifyIfIdle() {
  if (isAnythingPlaying()) return;
  // Off screen, "idle" brings nothing back: the pauses below would otherwise restart the feed.
  if (!isAppOnScreen()) return;
  for (const listener of idleListeners) listener();
}

let screenWatchArmed = false;

/** Registers, once, the pause on leaving the screen and the ambient resume on coming back. */
function armScreenWatch() {
  if (screenWatchArmed) return;
  screenWatchArmed = true;
  onAppScreenChange((onScreen) => {
    if (onScreen) {
      Log.d('VIDEO', 'playback arbiter: back on screen, the ambient video may resume');
      notifyIfIdle();
      return;
    }
    const everything = isMobileTauriRuntime();
    Log.d(
      'VIDEO',
      `playback arbiter: the app left the screen, pausing ${everything ? 'every media' : 'ambient videos'}`
    );
    pausePlayback(undefined, !everything, 'the app left the screen');
  });
  // A call starting (ringing out or in) silences whatever plays with sound. Nothing resumes it when
  // the call ends: the reader left it paused at its position and presses play again.
  callSoundHeld.subscribe((held) => {
    if (held) pauseAudible('a call holds the sound');
  });
}

/**
 * Registers a media element - a Svelte action (`{@attach fromAction(arbitratePlayback)}`) or called directly.
 * Unregisters on `destroy`, so nothing outlives its element.
 */
export function arbitratePlayback(el: HTMLMediaElement, options: PlaybackOptions = {}) {
  armScreenWatch();
  armAudioSession();
  registry.set(el, { ambient: options.ambient === true });
  const onPlay = () => {
    claimPlayback(el);
    reportAudible();
  };
  const onQuiet = () => {
    reportAudible();
    notifyIfIdle();
  };
  // A muted media playing during a call (a reel, the feed) that is UNMUTED becomes a sound: the
  // call keeps it. `play` does not fire for that, `volumechange` does.
  const onVolume = () => {
    reportAudible();
    if (!isPlaying(el) || el.muted || !callHoldsAppSound()) return;
    Log.d(
      'VIDEO',
      `playback arbiter: a ${el.tagName.toLowerCase()} was unmuted during a call - paused`
    );
    el.pause();
  };
  el.addEventListener('play', onPlay);
  el.addEventListener('pause', onQuiet);
  el.addEventListener('ended', onQuiet);
  el.addEventListener('volumechange', onVolume);
  el.addEventListener('emptied', reportAudible);
  el.addEventListener('loadstart', reportAudible);
  return {
    destroy() {
      el.removeEventListener('emptied', reportAudible);
      el.removeEventListener('loadstart', reportAudible);
      el.removeEventListener('volumechange', onVolume);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onQuiet);
      el.removeEventListener('ended', onQuiet);
      registry.delete(el);
      reportAudible();
      notifyIfIdle();
    },
  };
}
