import { Log } from '$lib/utils/Log';
import { primeLoudnessAudio } from '$lib/video/loudnessPlayback';
import { isMobileTauriRuntime } from '$lib/utils/appVersion';

/**
 * WHETHER THE APP'S VIDEOS MAKE SOUND - ONE ANSWER FOR ALL OF THEM (user, 2026-09-29).
 *
 * A video in the feed or in a reel plays by itself as soon as it is on screen, the way Instagram's
 * do, and whatever turns its sound on (a tap on the picture, the speaker button) turns it on for
 * every video in the app: a reader who wants to hear the feed should not have to ask once per post,
 * and the full-screen viewer follows the same answer, including when its own controls change it.
 *
 * REMEMBERED PER DEVICE (owner, 2026-11-09, replacing the session-only rule of 2026-09-29): the
 * reader's last choice survives the next video, the next session and a cold start - stored under
 * {@link VIDEO_SOUND_KEY}, a device preference like the theme (never per account, never wiped by a
 * sign-out). Two things the owner kept from the old rule:
 *
 * - THE FIRST EVER RUN IS SILENT: with nothing stored the answer is muted, until the reader unmutes
 *   once. Only {@link videoSound.setMuted} called from a reader's gesture writes the choice.
 * - UNMUTING IS ALWAYS A GESTURE. A stored "on" is honoured at start only where the engine lets a
 *   video start with sound without one - the phone apps, whose WebViews are configured so
 *   (`mediaPlaybackRequiresUserGesture = false`, WKWebView `mediaTypesRequiringUserActionForPlayback
 *   = []`). A browser refuses an audible autoplay before the page has had a gesture
 *   (`navigator.userActivation.hasBeenActive`), and a refused `play()` leaves the video STILL: so
 *   there, before any gesture, this session starts muted and the stored "on" is left as it is, for the
 *   next tap to restore. That is a fact read at each viewer mount, never a refusal provoked to learn it.
 *
 * A LIVE is the exception (owner, 2026-11-19): it opens audible whatever is stored, unless the reader
 * muted by hand in this page session ({@link decideLiveStart}, `videoSound.startForLive`). It is
 * the LIVE's only: the viewer's `release` puts the app's previous in-memory answer back at unmount.
 *
 * THE DEVICE VOLUME (owner, 2026-11-09): where a phone reports it ({@link deviceVolumeBridge}), a
 * device at volume 0 shows the struck speaker glyph ({@link videoSound.effectiveMuted}), like
 * Instagram on the Mi 9T. It is READ-ONLY here: it never writes the reader's stored choice, so
 * raising the volume again brings the reader's own answer back.
 */

/** The device preference's key: `'on'` or `'off'`; absent on a device that never chose. */
export const VIDEO_SOUND_KEY = 'canari-video-sound';

/** The device preference's key of the LEVEL (a number in (0, 1]); absent on a device that never set one. */
export const VIDEO_VOLUME_KEY = 'canari-video-volume';

/** The level of a device that never chose one: full, the element's own default. */
export const DEFAULT_VIDEO_LEVEL = 1;

/** Clamps to [0, 1]; a non-number is the default. Zero is MUTE, which never replaces the level. */
export function normalizeLevel(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_VIDEO_LEVEL;
  return Math.min(1, Math.max(0, raw));
}

function readStoredLevel(): number {
  try {
    const raw = localStorage.getItem(VIDEO_VOLUME_KEY);
    if (raw === null) return DEFAULT_VIDEO_LEVEL;
    const level = normalizeLevel(Number(raw));
    return level > 0 ? level : DEFAULT_VIDEO_LEVEL;
  } catch (err) {
    console.warn('[VIDEO] the volume level could not be read - starting at full', err);
    return DEFAULT_VIDEO_LEVEL;
  }
}

function writeStoredLevel(level: number): void {
  try {
    localStorage.setItem(VIDEO_VOLUME_KEY, String(level));
  } catch (err) {
    console.warn('[VIDEO] the volume level could not be saved', err);
  }
}

/** What the store remembers, or null when nothing (or something unreadable) is stored. */
function readStored(): 'on' | 'off' | null {
  try {
    const saved = localStorage.getItem(VIDEO_SOUND_KEY);
    return saved === 'on' || saved === 'off' ? saved : null;
  } catch (err) {
    console.warn('[VIDEO] the sound preference could not be read - starting muted', err);
    return null;
  }
}

function writeStored(value: 'on' | 'off'): void {
  try {
    localStorage.setItem(VIDEO_SOUND_KEY, value);
  } catch (err) {
    console.warn('[VIDEO] the sound preference could not be saved', err);
  }
}

/**
 * Whether a video may START with sound before this page has had a gesture: the phone apps' WebViews
 * may, a browser tab that has had no gesture yet may not.
 */
function engineAllowsAudibleStart(): boolean {
  if (isMobileTauriRuntime()) return true;
  const activation = (globalThis.navigator as Navigator | undefined)?.userActivation;
  return activation?.hasBeenActive === true;
}

/** What the engine tells about a user gesture: `unknown` where `userActivation` does not exist. */
export type EngineActivation = 'active' | 'inactive' | 'unknown';

function readEngineActivation(): EngineActivation {
  if (isMobileTauriRuntime()) return 'active';
  const activation = (globalThis.navigator as Navigator | undefined)?.userActivation;
  if (!activation) return 'unknown';
  return activation.hasBeenActive ? 'active' : 'inactive';
}

/** The answer a run starts with: the stored choice, where the engine can honour it at once. */
export function initialVideoMuted(
  stored: 'on' | 'off' | null,
  audibleStartAllowed: boolean
): boolean {
  if (stored !== 'on') return true;
  return !audibleStartAllowed;
}

/**
 * WHAT A LIVE DOES AT OPEN, decided from facts (owner, 2026-11-19: *"activer le son directement"*).
 * Opening a live is the reader's gesture, so it starts AUDIBLE - whatever a past session stored - unless
 * the reader muted by hand in THIS page session (which wins over everything), or the engine SAYS no
 * gesture has happened yet (a deep link opened cold, `userActivation.hasBeenActive` false). Where the
 * engine says nothing (`userActivation` absent) the answer is UNKNOWN, so the start is tried audible
 * and the `NotAllowedError` retry is the net - never muted on a guess.
 */
export type LiveStartDecision = 'audible' | 'muted-by-hand' | 'muted-engine';

/** Pure decision behind {@link videoSound.startForLive}. */
export function decideLiveStart(facts: {
  mutedByHand: boolean;
  activation: EngineActivation;
}): LiveStartDecision {
  if (facts.mutedByHand) return 'muted-by-hand';
  return facts.activation === 'inactive' ? 'muted-engine' : 'audible';
}

let muted = $state(
  typeof localStorage === 'undefined'
    ? true
    : initialVideoMuted(readStored(), engineAllowsAudibleStart())
);

/**
 * The phone's media volume as a fraction, or null where nothing reports it (a browser, a phone whose
 * native producer has not spoken yet). Never persisted: the device owns it.
 */
let deviceVolume = $state<number | null>(null);

/** The level this run starts at, read once: both variables below begin from it. */
const startingLevel = typeof localStorage === 'undefined' ? DEFAULT_VIDEO_LEVEL : readStoredLevel();
/** The last NON-ZERO level: what an unmute restores and what the volume slider rests at. */
let level = $state(startingLevel);
/** What the device has stored (or the default): `commitLevel` writes only a difference. */
let persistedLevel = startingLevel;
/** The reader pressed mute in THIS page session: a live then opens as they left it. */
let mutedByHand = false;
/** The sound is off because the ENGINE would not start it (not the reader): the viewer offers a button. */
let startBlocked = $state(false);
/** How many audible starts the engine refused this session, for the rate (warned at each). */
let refusedStarts = 0;
/** How many live opens the engine SAID no to before any `play()` (`muted-engine`), counted apart. */
let engineBlockedStarts = 0;
/**
 * The live now open, if any: the app's answer BEFORE it, to put back at close, and how many viewers
 * hold it (two lives in a row overlap for a moment when a new one mounts before the old one is
 * destroyed: the old answer is kept, never the first live's audible one).
 */
let liveSession: { previousMuted: boolean; previousLevel: number; holders: number } | null = null;

export const videoSound = {
  /** The app's one volume, in (0, 1], applied to every video's `volume`; mute is separate. */
  get level(): number {
    return level;
  },
  /**
   * Sets the LEVEL only, IN MEMORY (the desktop volume slider, owner 2026-11-11): every video follows
   * at once, a drag ticks this many times, and nothing is written or logged per tick - the gesture
   * ends in {@link videoSound.commitLevel}. Zero is not a level - it is mute - so the last non-zero
   * one is kept and the caller mutes.
   */
  setLevel(next: number): void {
    const clamped = normalizeLevel(next);
    if (clamped <= 0 || clamped === level) return;
    level = clamped;
  },
  /**
   * ENDS A GESTURE: remembers the level on this device and logs it ONCE (the slider's `change`, a
   * wheel notch, a viewer closing). A no-op when what is stored is already the level.
   */
  commitLevel(): void {
    // A level picked INSIDE a live belongs to the live: held in memory, never written, and put back
    // at `release` (owner, 2026-11-19).
    if (liveSession || level === persistedLevel) return;
    Log.d(
      'VIDEO',
      `volume level ${Math.round(level * 100)}% for every video (remembered on this device)`
    );
    persistedLevel = level;
    writeStoredLevel(level);
  },
  /**
   * The slider's answer for EVERY video: dragging to 0 is mute (the level is kept), dragging up from
   * mute unmutes, anything else sets the level (in memory, see {@link videoSound.setLevel}).
   */
  setVolume(next: number): void {
    const clamped = normalizeLevel(next);
    videoSound.setLevel(clamped);
    videoSound.setMuted(clamped <= 0);
  },

  /** True while every video in the app is silent. */
  get muted(): boolean {
    return muted;
  },
  /** The device's media volume in [0, 1], or null where it is not reported. */
  get deviceVolume(): number | null {
    return deviceVolume;
  },
  /** True while the device reports volume 0: the part of {@link videoSound.effectiveMuted} a LOCAL-scope video shares. */
  get deviceSilent(): boolean {
    return deviceVolume === 0;
  },
  /**
   * What the speaker glyph shows: muted by the reader's answer OR by a device at volume 0. Display
   * only - the element's `muted` and the stored choice stay the reader's ({@link videoSound.muted}).
   */
  get effectiveMuted(): boolean {
    return muted || videoSound.deviceSilent;
  },
  /**
   * The native producer's reading. A non-finite value is ignored (logged); a valid one is clamped.
   * Logged only when the device crosses silence, never per volume tick, and NEVER written to storage.
   */
  setDeviceVolume(raw: number): void {
    if (!Number.isFinite(raw)) {
      console.warn(`[VIDEO] a device volume that is not a number was ignored (${String(raw)})`);
      return;
    }
    const next = normalizeLevel(raw);
    if (next === deviceVolume) return;
    if ((deviceVolume === 0) !== (next === 0)) {
      Log.d(
        'VIDEO',
        `device volume ${next === 0 ? 'reached 0: the speaker shows muted' : 'is back above 0'}`
      );
    }
    deviceVolume = next;
  },
  /**
   * Sets the answer for every video and REMEMBERS it on this device - called from a reader's gesture
   * (a tap on a video, the speaker button, the `m` key, a viewer's own sound button). A no-op when it
   * is already that. WHILE A LIVE IS OPEN the choice belongs to the live (owner, 2026-11-19): it is
   * NOT written, only held in memory (`mutedByHand`, so the next lives of the session open as the
   * reader left them), and `release` puts the feed's answer back - so memory and storage never
   * diverge because of a live.
   */
  setMuted(next: boolean): void {
    if (next === muted) return;
    Log.d(
      'VIDEO',
      `sound ${next ? 'off' : 'on'} for every video (${liveSession ? 'inside a live, not remembered' : 'remembered on this device'})`
    );
    muted = next;
    mutedByHand = next;
    startBlocked = false;
    if (!liveSession) writeStored(next ? 'off' : 'on');
    // INSIDE THE READER'S GESTURE: a measured video's AudioContext is resumed here, where WebKit
    // honours it - never later, from the element's `volumechange` (loudnessPlayback.ts).
    if (!next) primeLoudnessAudio();
  },
  /** Flips it - the speaker button's and the tap's action. */
  toggle(): void {
    videoSound.setMuted(!muted);
  },
  /**
   * THE ENGINE REFUSED AN AUDIBLE START and the caller plays muted instead (the live viewer, which
   * must not sit paused behind an autoplay rule): silent for THIS session, and NOT remembered - the
   * reader chose sound, the engine's refusal did not change that choice, and the next run (or the next
   * tap, through {@link videoSound.setMuted}) gets it back. Called BEFORE the element is muted, so the
   * `volumechange` a viewer forwards (`followVideoSound`) finds the answer already muted and writes
   * nothing.
   */
  muteForRefusedStart(): void {
    if (muted) return;
    refusedStarts += 1;
    console.warn(
      `[VIDEO] an audible start was refused (#${refusedStarts} this session) - silent for this session, the stored choice kept`
    );
    muted = true;
    startBlocked = true;
  },
  /** True while the sound is off because the engine refused it, not the reader: "Activer le son" shows. */
  get startBlocked(): boolean {
    return startBlocked;
  },
  /** The live opens the engine said no to up front (`muted-engine`), apart from `play()` refusals. */
  get engineBlockedStarts(): number {
    return engineBlockedStarts;
  },
  /** The audible `play()` starts the engine refused this session. */
  get refusedStarts(): number {
    return refusedStarts;
  },
  /**
   * A LIVE OPENS (see {@link decideLiveStart}): audible in memory, NOT remembered - the stored choice
   * is the feed's, and a reader who muted before has not asked for a silent live. Returns the verdict
   * and `release`, which the viewer calls at unmount: it puts back the answer the app had (a feed
   * video is never made audible by a live), whatever the live did to it. A hand mute inside the live
   * is the reader's gesture but belongs to the live: held in memory, never written (`setMuted`).
   */
  startForLive(): { verdict: LiveStartDecision; release(): void } {
    // EVERY CALL THAT CAN THROW COMES FIRST: the session is taken LAST, with plain assignments, so a
    // throw above never leaves one held with no handle to release it.
    const activation = readEngineActivation();
    const verdict = decideLiveStart({ mutedByHand, activation });
    Log.d('VIDEO', `a live opens: ${verdict} (engine activation: ${activation})`);
    if (verdict === 'audible') {
      primeLoudnessAudio();
    } else if (verdict === 'muted-engine') {
      console.warn(
        `[VIDEO] a live opened with no user gesture on record (#${engineBlockedStarts + 1} this session) - muted, "enable sound" offered`
      );
    }
    if (liveSession) {
      liveSession.holders += 1;
      console.warn(
        `[VIDEO] a live opened while another is still open (${liveSession.holders} holders) - the app's own answer is kept for the close`
      );
    } else {
      liveSession = { previousMuted: muted, previousLevel: level, holders: 1 };
    }
    const session = liveSession;
    if (verdict === 'audible') {
      muted = false;
      startBlocked = false;
    } else if (verdict === 'muted-by-hand') {
      // The reader's mute of this session holds, whatever the app's answer was.
      muted = true;
      startBlocked = false;
    } else {
      engineBlockedStarts += 1;
      muted = true;
      startBlocked = true;
    }
    let released = false;
    return {
      verdict,
      release() {
        if (released) {
          Log.d('VIDEO', 'a live release was asked again - nothing to put back');
          return;
        }
        released = true;
        session.holders -= 1;
        if (session.holders > 0) return;
        liveSession = null;
        level = session.previousLevel;
        Log.d(
          'VIDEO',
          `a live closes: the app's sound answer is back to ${session.previousMuted ? 'off' : 'on'}`
        );
        muted = session.previousMuted;
        startBlocked = false;
      },
    };
  },
};
