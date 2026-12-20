/**
 * THE BROADCASTER'S STATE MACHINE (WP-L5): the pre-live preview, the live on air, a camera away
 * (the app in the background, or the lens taken), and the end - with every dependency injected, so
 * each transition is tested with a fake recorder, camera and server.
 *
 * ```
 * preview --start--> starting --201--> live <--re-acquired-- away
 *    ^                  |                |  \--hidden / lens lost--^
 *    +---- refused -----+                |
 *                                  End / 410 / refusal --> ending? --> ended
 * ```
 *
 * THE CAMERA IS GIVEN BACK WHEN THE APP IS HIDDEN, ON BOTH PLATFORMS - the reel camera's rule. WP-L1
 * measured two different behaviours if it is kept: the Android WebView ENDS the track ~6 s after
 * `hidden` and never brings it back, iOS Safari MUTES it and unmutes on return. Releasing on `hidden`
 * makes both one path - the recorder is stopped (its last chunk still sent), and the return opens the
 * camera again and starts a NEW recorder on the SAME live: the segment index continues, the media time
 * is shifted past the gap (`fmp4Segments.ts`), and viewers see the pause. Nothing records twice: a
 * recorder exists only between an acquisition and its release.
 *
 * WHETHER THE LIVE STILL EXISTS IS THE SERVER'S ANSWER, never a client timer. On return the live is
 * read (`GET /api/lives/:id`): ended (the 60 s window passed, the hour, a moderation cut) is the end
 * screen; anything else re-acquires, and the uploader's next verdict stays the authority. While on
 * air, a `410` from the uploader ends the screen the same way.
 *
 * A START ENDS THE ACCOUNT'S OWN OPEN LIVE on the server, so a live left by a previous screen (a crash,
 * a kill) never blocks the next one. `LIVE_ALREADY_OPEN` now means two starts raced, and is not resumed.
 */

import { generateMediaCek } from '$lib/mediaCrypto';
import type { CameraSession } from '$lib/reels/cameraSession.svelte';
import { isTransportFailure } from '$lib/utils/transportFailure';
import {
  endLive,
  fetchLive,
  fetchLiveLimits,
  fetchLiveRules,
  fetchLiveStanding,
  isLiveCut,
  isLiveEndedByAssociation,
  isLiveRefusal,
  LiveRefusalError,
  LiveSegmentUploader,
  putLivePoster,
  setLiveTitle,
  startLive,
  switchLiveReplayOff,
  type LiveSegmentUploaderOptions,
} from './api';
import { sealLiveSegment } from './liveCrypto';
import { LivePosterSender, posterEverySegments } from './livePoster';
import { deriveLivePosterKey, sealLivePoster } from './livePosterCrypto';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { liveTitleToSend } from './liveTitle';
import { liveScenesAvailable } from './liveDevice';
import { LiveStudio } from './liveStudio.svelte';
import {
  liveRecordingSupported,
  startLiveRecorder,
  type LiveRecorderHandle,
  type LiveRecorderStarter,
} from './liveRecorder';
import { LiveSegmentPipeline } from './liveSegmentPipeline';
import { screenAwakeHolder, type ScreenAwakeHolder } from '$lib/mobile/screenAwake';
import {
  LIVE_BACKLOG_MARGIN_SEGMENTS,
  LIVE_RECORDER_STOP_BOUND_MS,
  LIVE_SEGMENT_MS,
} from './constants';
import type {
  LiveEndResult,
  LiveLimits,
  LiveOwnStanding,
  LiveRulesStatus,
  LiveTitleResult,
  LiveView,
} from './types';

/** Where the broadcast stands; see the diagram in the module comment. */
export type LiveBroadcastPhase = 'preview' | 'starting' | 'live' | 'away' | 'ending' | 'ended';

/** Why a start was refused - one sentence each on the pre-live screen. */
export type LiveStartProblem =
  | 'muted'
  | 'rules-not-accepted'
  | 'suspended'
  | 'withdrawn'
  | 'already-open'
  | 'association-forbidden'
  | 'association-archived'
  | 'rate-limited'
  | 'disabled'
  | 'offline'
  | 'unsupported'
  | 'failed';

/** Why the limits could not be read (the Start button waits for them). */
export type LiveLimitsProblem = 'disabled' | 'offline' | 'failed';

/** Why the broadcast ended - one sentence each on the end screen. */
export type LiveEndCause =
  /** The member pressed End. */
  | 'broadcaster'
  /** The server ended it while on air: the hour, or a moderation cut (a `410`). */
  | 'server'
  /** A moderator cut it (a `410` whose `endReason` is `cut`): its own sentence, never "the hour". */
  | 'cut'
  /**
   * Another holder of the association the live speaks for ended it (a `410` whose `endReason` is
   * `association`, decision 7): the association is named, never the person.
   */
  | 'association'
  /** The server ended it while the camera was away: past the reconnect window, most often. */
  | 'server-while-away'
  /** A refusal the uploader cannot get past, or a recorder that would not start. */
  | 'failed'
  /**
   * The server stored nothing for longer than it keeps a silent live: the connection was lost, and
   * nothing still queued could be watched.
   */
  | 'connection-lost'
  /**
   * The server still stores segments, but slower than they are recorded: the backlog outgrew the
   * reconnect window's worth, so viewers fall further behind every minute.
   */
  | 'upload-too-slow';

/** Whether the segments are getting through: `retrying` is the quiet "reconnecting" badge. */
export type LiveUploadHealth = 'ok' | 'retrying';

/** The uploader as the broadcast uses it. */
export type LiveUploaderLike = Pick<
  LiveSegmentUploader,
  'enqueue' | 'nextIndex' | 'backlog' | 'idle' | 'stop'
>;

/** Everything the broadcast reaches outside itself. */
export interface LiveBroadcastDeps {
  fetchLiveLimits: () => Promise<LiveLimits>;
  fetchLiveRules: () => Promise<LiveRulesStatus>;
  fetchLiveStanding: () => Promise<LiveOwnStanding>;
  startLive: (
    keyHex: string,
    associationId?: string,
    acceptedRulesVersion?: number,
    title?: string | null,
    replay?: boolean
  ) => Promise<LiveView>;
  /** `DELETE /api/lives/:id/replay`: the organiser's "Rediffusion" switch, OFF (owner, 2026-11-20). */
  switchLiveReplayOff: (liveId: string) => Promise<unknown>;
  /** `PATCH /api/lives/:id`: the title edited on air (owner, 2026-11-07). */
  setLiveTitle: (liveId: string, title: string | null) => Promise<LiveTitleResult>;
  /** `PUT /api/lives/:id/poster`: one sealed preview image. */
  putLivePoster: (liveId: string, sealed: Uint8Array<ArrayBuffer>) => Promise<unknown>;
  /** The poster key of a live, from its live key (`livePosterCrypto.ts`, HKDF). */
  derivePosterKey: (liveKeyHex: string, liveId: string) => Promise<string>;
  /** Seals a preview image under the POSTER key (`livePosterCrypto.ts`), never the live key. */
  sealPoster: (
    posterKeyHex: string,
    liveId: string,
    plain: Uint8Array
  ) => Promise<Uint8Array<ArrayBuffer>>;
  fetchLive: (liveId: string) => Promise<LiveView>;
  endLive: (liveId: string) => Promise<LiveEndResult>;
  /** Subscribes to the link coming back (`connectivity.onReconnect`); returns the unsubscribe. */
  onReconnect: (listener: () => void) => () => void;
  createUploader: (liveId: string, options: LiveSegmentUploaderOptions) => LiveUploaderLike;
  seal: (
    keyHex: string,
    liveId: string,
    index: number,
    plain: Uint8Array
  ) => Promise<Uint8Array<ArrayBuffer>>;
  generateKeyHex: () => Promise<string>;
  recordingSupported: () => boolean;
  startRecorder: LiveRecorderStarter;
  /** The screen held on while on air, chosen by platform (`screenAwakeHolder`). */
  wakeLock: ScreenAwakeHolder;
  /** A monotonic clock, in ms. */
  now: () => number;
  /** Resolves after `ms`: the BOUND on a wait that has no verdict of its own, never a decision. */
  sleep: (ms: number) => Promise<void>;
  isHidden: () => boolean;
  /** The scenes' studio on a desktop browser, or null where the camera is recorded directly. */
  createStudio: (camera: CameraSession) => LiveStudio | null;
}

/** The real dependencies. */
export function defaultLiveBroadcastDeps(): LiveBroadcastDeps {
  return {
    fetchLiveLimits,
    fetchLiveRules,
    fetchLiveStanding,
    startLive,
    switchLiveReplayOff,
    setLiveTitle,
    putLivePoster,
    derivePosterKey: deriveLivePosterKey,
    sealPoster: sealLivePoster,
    fetchLive,
    endLive,
    onReconnect: (listener) => connectivity.onReconnect(listener),
    createUploader: (liveId, options) => new LiveSegmentUploader(liveId, options),
    seal: sealLiveSegment,
    generateKeyHex: async () => (await generateMediaCek()).keyHex,
    recordingSupported: liveRecordingSupported,
    startRecorder: startLiveRecorder,
    wakeLock: screenAwakeHolder('live'),
    now: () => performance.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    isHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
    createStudio: (camera) => (liveScenesAvailable() ? new LiveStudio(camera) : null),
  };
}

/** A start refusal, read from its type and code - never its message. */
export function startProblemOf(error: unknown): LiveStartProblem {
  if (error instanceof LiveRefusalError) {
    if (error.code === 'LIVE_MUTED') return 'muted';
    if (error.code === 'LIVE_RULES_NOT_ACCEPTED') return 'rules-not-accepted';
    if (error.kind === 'suspended') return 'suspended';
    if (error.kind === 'withdrawn') return 'withdrawn';
    if (error.code === 'LIVE_ALREADY_OPEN') return 'already-open';
    if (error.code === 'LIVE_ASSOCIATION_FORBIDDEN') return 'association-forbidden';
    if (error.code === 'LIVE_ASSOCIATION_ARCHIVED') return 'association-archived';
    if (error.kind === 'rate-limited') return 'rate-limited';
    if (error.kind === 'disabled') return 'disabled';
    return 'failed';
  }
  if (isTransportFailure(error)) return 'offline';
  console.error('[LIVE-BROADCAST] the start threw something untyped', error);
  return 'failed';
}

/** A limits failure, read the same way. */
function limitsProblemOf(error: unknown): LiveLimitsProblem {
  if (isLiveRefusal(error, 'disabled')) return 'disabled';
  if (isTransportFailure(error)) return 'offline';
  return 'failed';
}

export class LiveBroadcast {
  phase = $state<LiveBroadcastPhase>('preview');
  limits = $state.raw<LiveLimits | null>(null);
  /** The member's standing with the first-live rules (L11), read with the limits. */
  rules = $state.raw<LiveRulesStatus | null>(null);
  /**
   * The member's right to broadcast (`GET /api/lives/standing`), read with the limits: a suspension
   * or a withdrawal is SAID on this screen and Start is not offered, instead of being learnt from a
   * refused start. The server still decides at the start; this is the fact it would answer with.
   */
  standing = $state.raw<LiveOwnStanding | null>(null);
  /** The member tapped "I accept" on THIS screen: the start then sends the version. */
  rulesAcceptedHere = $state(false);
  limitsProblem = $state<LiveLimitsProblem | null>(null);
  startProblem = $state<LiveStartProblem | null>(null);
  /** `suspended`: when the suspension ends (ISO string, as the server sent it), else null. */
  startSuspendedUntil = $state<string | null>(null);
  endCause = $state<LiveEndCause | null>(null);
  health = $state<LiveUploadHealth>('ok');
  /** Segments sealed and waiting for the server. */
  backlog = $state(0);
  liveId = $state<string | null>(null);
  /**
   * Why the screen is `away` when it is not the camera's doing: the recorder's output could not be
   * read or sent (`unsendable`), or a desktop live's sound is not running, without which the recorder
   * writes nothing (`audio`) - Retry, a click, starts a fresh recorder and wakes the sound. Null for
   * a background or a lens taken.
   */
  awayProblem = $state<'unsendable' | 'audio' | null>(null);
  /** Whether this engine records the live's container at all (read once). */
  readonly supported: boolean;
  /**
   * THE SCENES of a desktop live (owner, 2026-11-14), or null on a phone: when set, the recorder
   * records the studio's composed stream for the whole live and every source change is the studio's.
   */
  readonly studio: LiveStudio | null;
  /** A phone's microphone switched off: its track disabled, so the recorder writes silence. */
  #micMuted = $state(false);
  /** A phone's camera switched off: its track disabled, so the recorder writes black frames. */
  #cameraOff = $state(false);
  /** A lens flip ON AIR is in flight on a phone: the recorder is paused for it, not the camera lost. */
  lensSwitching = $state(false);
  /**
   * The TITLE (owner, 2026-11-07): the draft typed on the launch screen, sent with the start; on
   * air, the title the server last confirmed. Empty is "no title".
   */
  title = $state('');
  /**
   * Whether the server keeps THIS live as a replay (`keepsReplay`, fixed at its start). The end texts
   * read it, never the switch as read now: a flip during the live does not change the live.
   */
  keepsReplay = $state(false);
  /** The chat of this live is kept with its replay (the server's `replayChatKept`): the composer says so. */
  replayChatKept = $state(false);
  /**
   * THE SERVER'S VERDICT on the replay, from the answer to `POST /lives/:id/end` (`keepsReplay`),
   * frozen at the first answer; null until then (the screen settles behind no request) and for a
   * server that does not say. The broadcaster's end screen reads it, never a client clock.
   */
  replayVerdict = $state<boolean | null>(null);
  /**
   * The organiser's "Rediffusion" switch AT THE START (owner, 2026-11-20): ON by default, read once by
   * {@link start}. Once the live has started it is no longer a choice but a fact the server holds
   * ({@link keepsReplay}); it can then only be switched off ({@link switchReplayOff}).
   */
  replayChoice = $state(true);
  /**
   * True when the switch is SHOWN (the platform serves replays). A switch the organiser never saw is
   * not a choice: when it is hidden the start asks for NO replay, so a live is never kept behind the
   * back of an organiser who was not offered the choice.
   */
  replayOffered = $state(false);
  /** True while the switch-off is with the server. */
  replayOffSaving = $state(false);
  /** Why the last switch-off was not taken, or null. */
  replayOffProblem = $state<'offline' | 'failed' | null>(null);
  /** True while an on-air title edit is with the server. */
  titleSaving = $state(false);
  /** Why the last on-air title edit was not taken, or null. */
  titleProblem = $state<'invalid' | 'offline' | 'failed' | null>(null);
  /** Grabs the frame the screen shows, for the preview image; set by the screen that owns the video. */
  #posterCapture: (() => Promise<Uint8Array | null>) | null = null;
  #posterSender: LivePosterSender | null = null;

  readonly #deps: LiveBroadcastDeps;
  #keyHex: string | null = null;
  #uploader: LiveUploaderLike | null = null;
  #pipeline: LiveSegmentPipeline | null = null;
  #recorder: LiveRecorderHandle | null = null;
  /** The pipeline generation the current recorder's chunks are pushed to, fixed at its creation. */
  #pipelineGeneration: number | null = null;
  /**
   * The last paused recorder handing over its final chunk (bounded), then its generation closed:
   * a new recorder and the end both wait for it, so nothing of the old one lands after.
   */
  #stopping: Promise<void> = Promise.resolve();
  /** Removes the listeners on the recorded track; replaced per recorder. */
  #trackWatch: AbortController | null = null;
  /** Bumped by every recorder started and every pause: a stale recorder's event is ignored. */
  #recorderGeneration = 0;
  /** Bumped by every re-acquisition and every hide: a stale one stops at its next await. */
  #reacquireGeneration = 0;
  #startedAt: number | null = null;
  /** When the server last STORED a segment (the live's start before the first): what it has heard. */
  #lastStoredAt: number | null = null;
  /** The uploader heard the server's end (`410`) while the End was draining: the server ended it first. */
  /** The cause the server's own `410` gave while the End was draining, or null (the member's end). */
  #serverEndedWhileEnding: LiveEndCause | null = null;
  #firstRecordAt: number | null = null;
  #disposed = false;

  constructor(
    readonly camera: CameraSession,
    readonly associationId: string | null,
    deps: LiveBroadcastDeps = defaultLiveBroadcastDeps()
  ) {
    this.#deps = deps;
    this.supported = deps.recordingSupported();
    this.studio = deps.createStudio(camera);
    this.studio?.onAudioChange((running) => this.#audioChanged(running));
    console.debug(
      `[LIVE-BROADCAST] screen for ${associationId ? `association ${associationId}` : 'the member'}, recordable ${this.supported}, ${this.studio ? 'scenes (composed)' : 'camera (direct)'}`
    );
  }

  /** Milliseconds on air, from a monotonic clock; 0 before the live started. */
  elapsedMs(): number {
    return this.#startedAt === null ? 0 : this.#deps.now() - this.#startedAt;
  }

  /**
   * Reads the server's numbers, the member's standing with the rules and their right to broadcast,
   * together: the Start button waits for the three, and any failing is the same "could not read"
   * with its Retry. Called again by that Retry and by the standing's own "check again".
   */
  async loadLimits(): Promise<void> {
    this.limitsProblem = null;
    try {
      const [limits, rules, standing] = await Promise.all([
        this.#deps.fetchLiveLimits(),
        this.#deps.fetchLiveRules(),
        this.#deps.fetchLiveStanding(),
      ]);
      this.limits = limits;
      this.rules = rules;
      this.standing = standing;
      // A start refused for the standing is now said by the standing itself: one sentence, not two.
      if (this.startProblem !== null && this.startProblem === this.standingBar) {
        this.startProblem = null;
        this.startSuspendedUntil = null;
      }
      console.debug(
        `[LIVE-BROADCAST] rules v${rules.version}, accepted v${rules.acceptedVersion ?? '-'}; ` +
          `standing ${this.standingBar ?? 'clear'}, ${standing.cutsOnRecord} cut(s) on record`
      );
    } catch (e) {
      this.limitsProblem = limitsProblemOf(e);
      console.warn(`[LIVE-BROADCAST] limits not read (${this.limitsProblem})`);
    }
  }

  /**
   * Whether the rules must be accepted on this screen before Start: the account's accepted version
   * is below the current one (never accepted, or the rules changed), and it was not accepted here.
   */
  get rulesPending(): boolean {
    if (this.rules === null || this.rulesAcceptedHere) return false;
    return (this.rules.acceptedVersion ?? 0) < this.rules.version;
  }

  /**
   * What bars the member from broadcasting, as the server answered it: `withdrawn` first (it has no
   * end), else `suspended` while the server names a running suspension, else null. No clock is read
   * here - a suspension that ended since the answer is found by reading the standing again.
   */
  get standingBar(): 'withdrawn' | 'suspended' | null {
    if (this.standing === null) return null;
    if (this.standing.withdrawnAt !== null) return 'withdrawn';
    return this.standing.suspendedUntil !== null ? 'suspended' : null;
  }

  /** The member tapped "I accept the rules": the next start records it with the server. */
  acceptRules(): void {
    if (this.rules === null) return;
    console.log(`[LIVE-BROADCAST] rules v${this.rules.version} accepted on screen`);
    this.rulesAcceptedHere = true;
    if (this.startProblem === 'rules-not-accepted') this.startProblem = null;
  }

  /** Whether Start may be pressed now. */
  get canStart(): boolean {
    return (
      this.phase === 'preview' &&
      this.supported &&
      this.limits !== null &&
      this.rules !== null &&
      !this.rulesPending &&
      this.standing !== null &&
      this.standingBar === null &&
      this.#sourcesReady()
    );
  }

  /**
   * Whether what would be recorded is there: a desktop live's microphone (its picture is always
   * drawn, a missing camera as its card), or a phone's open camera.
   */
  #sourcesReady(): boolean {
    if (this.studio) return this.studio.ready;
    return this.camera.phase === 'live' && this.camera.stream !== null;
  }

  /** The microphone is switched off (the studio's on a desktop, the track's on a phone). */
  get micMuted(): boolean {
    return this.studio ? this.studio.micMuted : this.#micMuted;
  }

  /** The camera is switched off (the studio's on a desktop, the track's on a phone). */
  get cameraOff(): boolean {
    return this.studio ? !this.studio.cameraOn : this.#cameraOff;
  }

  /**
   * Switches the microphone off or back on WITHOUT ending anything: on a desktop the studio's gain,
   * on a phone the track disabled - the recorder keeps recording, silence while it is off.
   */
  toggleMic(): void {
    if (this.studio) {
      this.studio.toggleMic();
      return;
    }
    this.#micMuted = !this.#micMuted;
    console.log(`[LIVE-BROADCAST] microphone ${this.#micMuted ? 'muted' : 'on'}`);
    this.#applyTrackSwitches();
  }

  /**
   * Switches the camera off or back on WITHOUT ending anything: on a desktop the studio draws its
   * card, on a phone the track is disabled and the recorder writes black frames.
   */
  toggleCamera(): void {
    if (this.studio) {
      this.studio.toggleCamera();
      return;
    }
    this.#cameraOff = !this.#cameraOff;
    console.log(`[LIVE-BROADCAST] camera ${this.#cameraOff ? 'off' : 'on'}`);
    this.#applyTrackSwitches();
  }

  /**
   * Writes a phone's two switches onto the tracks of the camera stream NOW - the screen calls it on
   * every new stream (a flip in the preview opens new tracks, which start enabled), and every stream
   * that goes on air gets it too. A desktop's switches are the studio's and never touch a track.
   */
  syncTrackSwitches(): void {
    if (!this.studio) this.#applyTrackSwitches();
  }

  #applyTrackSwitches(): void {
    const stream = this.camera.stream;
    if (!stream) return;
    for (const track of stream.getAudioTracks()) track.enabled = !this.#micMuted;
    for (const track of stream.getVideoTracks()) track.enabled = !this.#cameraOff;
  }

  /**
   * The other lens. In the preview, and on a desktop live at any time (the studio follows the new
   * stream; its recorder never changes), it is the camera's own switch. ON AIR ON A PHONE the
   * recorder records the lens's track, which cannot be swapped under it: the recorder is paused, the
   * lens flipped, and a new recorder starts on the SAME live - the path a return from the background
   * takes (`rebaseFragment`), so viewers see a short gap. A lens that does not open is asked back
   * once (the one that was on air, so nothing new is shown); failing that, the screen is `away` with
   * the camera's fault and its Retry.
   */
  async switchLens(): Promise<void> {
    if (this.studio || this.phase === 'preview') {
      console.debug(`[LIVE-BROADCAST] lens switch in ${this.phase}`);
      await this.camera.switchFacing();
      return;
    }
    if (this.phase !== 'live' || this.lensSwitching) {
      console.warn(`[LIVE-BROADCAST] lens switch ignored in ${this.phase}`);
      return;
    }
    const previous = this.camera.facing;
    const attempt = ++this.#reacquireGeneration;
    console.log(`[LIVE-BROADCAST] switching the lens on air (#${attempt})`);
    this.lensSwitching = true;
    this.#pauseRecording('the lens is switching');
    this.phase = 'away';
    try {
      await this.camera.switchFacing();
      if (attempt !== this.#reacquireGeneration || this.phase !== 'away') return;
      if (this.camera.phase !== 'live') {
        console.warn(
          `[LIVE-BROADCAST] the other lens did not open (${this.camera.fault}) - the ${previous} lens back`
        );
        await this.camera.start(previous);
        if (attempt !== this.#reacquireGeneration || this.phase !== 'away') return;
      }
      if (this.camera.phase !== 'live' || !this.camera.stream) {
        console.warn('[LIVE-BROADCAST] no lens back after the switch - away until Retry');
        return;
      }
      await this.#stopping;
      if (attempt !== this.#reacquireGeneration || this.phase !== 'away') return;
      this.#goOnAir();
    } finally {
      // Whatever superseded this switch (a hide, a Retry, an end) took the screen over: the flag is
      // this switch's alone, so it is lowered on EVERY exit - left up, it would hide the away
      // screen's Retry behind a spinner and refuse every later flip.
      this.lensSwitching = false;
    }
  }

  /**
   * The server refused the start for the rules (a version raised since they were read): read them
   * again, which shows them. A failed read is the limits' own "could not read" with its Retry
   * (Start waits for the rules again), never a guess at the standing.
   */
  async #rulesRefused(): Promise<void> {
    this.rulesAcceptedHere = false;
    try {
      this.rules = await this.#deps.fetchLiveRules();
    } catch (e) {
      this.rules = null;
      this.limitsProblem = limitsProblemOf(e);
      console.warn(`[LIVE-BROADCAST] rules not re-read after the refusal (${this.limitsProblem})`);
    }
  }

  /**
   * The server refused the start for the standing (a cut or a withdrawal landed since it was read):
   * read it again, so the screen says it and stops offering Start. A failed read is the limits'
   * own "could not read" with its Retry - Start waits for the standing again, never a guess.
   */
  async #standingRefused(): Promise<void> {
    try {
      this.standing = await this.#deps.fetchLiveStanding();
    } catch (e) {
      this.standing = null;
      this.limitsProblem = limitsProblemOf(e);
      console.warn(
        `[LIVE-BROADCAST] standing not re-read after the refusal (${this.limitsProblem})`
      );
      return;
    }
    // The standing read again says what the refusal said: its sentence replaces the refusal's. If
    // it does NOT (the suspension ended between the two answers), the refusal's sentence stays.
    if (this.startProblem === this.standingBar) {
      this.startProblem = null;
      this.startSuspendedUntil = null;
    }
  }

  /** Starts the live on the camera already open. */
  async start(): Promise<void> {
    if (!this.canStart) {
      console.warn(`[LIVE-BROADCAST] start refused locally in ${this.phase}`);
      if (!this.supported) this.startProblem = 'unsupported';
      return;
    }
    // Synchronously, inside the Start click: a desktop live's sound may still wait for one.
    this.studio?.wakeAudio();
    console.log(`[LIVE-BROADCAST] starting`);
    this.phase = 'starting';
    this.startProblem = null;
    this.startSuspendedUntil = null;
    let live: LiveView;
    let keyHex: string;
    try {
      keyHex = await this.#deps.generateKeyHex();
      live = await this.#deps.startLive(
        keyHex,
        this.associationId ?? undefined,
        this.rulesAcceptedHere ? this.rules?.version : undefined,
        liveTitleToSend(this.title),
        this.replayOffered ? this.replayChoice : false
      );
    } catch (e) {
      if (this.#disposed) return;
      this.startProblem = startProblemOf(e);
      if (this.startProblem === 'suspended' && e instanceof LiveRefusalError) {
        this.startSuspendedUntil = e.suspendedUntil;
      }
      if (this.startProblem === 'rules-not-accepted') await this.#rulesRefused();
      if (this.startProblem === 'suspended' || this.startProblem === 'withdrawn') {
        await this.#standingRefused();
      }
      if (this.#disposed) return;
      this.phase = 'preview';
      console.warn(`[LIVE-BROADCAST] start refused (${this.startProblem})`);
      return;
    }
    if (this.#disposed) {
      console.warn(`[LIVE-BROADCAST] ${live.id} started after the screen closed - ending it`);
      this.#endBestEffort(live.id);
      return;
    }
    this.#keyHex = keyHex;
    this.liveId = live.id;
    // What the server holds (an older server ignores the field and answers none).
    this.title = live.title ?? '';
    this.keepsReplay = live.keepsReplay === true;
    this.replayChatKept = live.replayChatKept === true;
    console.debug(
      `[LIVE-BROADCAST] ${live.id} keeps a replay: ${this.keepsReplay}, keeps its chat: ${this.replayChatKept}`
    );
    this.#startedAt = this.#deps.now();
    this.#lastStoredAt = this.#startedAt;
    this.#uploader = this.#deps.createUploader(live.id, {
      startIndex: live.nextIndex,
      onStored: () => {
        this.#lastStoredAt = this.#deps.now();
        this.health = 'ok';
        this.#noteBacklog();
      },
      onRetry: () => {
        if (this.health !== 'retrying') console.warn('[LIVE-BROADCAST] reconnecting');
        this.health = 'retrying';
        this.#noteBacklog();
      },
      onStopped: (error) => this.#uploaderStopped(error),
    });
    const limits = this.limits!;
    this.#posterSender = this.#createPosterSender(live.id, keyHex, limits);
    this.#pipeline = new LiveSegmentPipeline({
      seal: (index, plain) => this.#deps.seal(this.#keyHex!, live.id, index, plain),
      nextIndex: () => this.#uploader!.nextIndex,
      enqueue: (index, sealed) => {
        this.#uploader!.enqueue(index, sealed);
        this.#noteBacklog();
        // The preview rides the segment cadence (never awaited: the video does not wait for it).
        void this.#posterSender?.onSegment(index);
      },
      maxSegmentBytes: limits.segmentMaxBytes,
      now: this.#deps.now,
      onBroken: (generation) => this.#pipelineBroken(generation),
    });
    this.#goOnAir();
  }

  /**
   * The screen hands the machine what grabs its preview frame (the `<video>` is the screen's), or
   * null when that element goes. Read at each poster turn, so a capture set after the start counts.
   */
  setPosterCapture(capture: (() => Promise<Uint8Array | null>) | null): void {
    console.debug(`[LIVE-BROADCAST] preview capture ${capture ? 'set' : 'cleared'}`);
    this.#posterCapture = capture;
  }

  /**
   * The preview sender of a live just started, or null when the server serves no poster numbers (a
   * server before them, which would 404 the route): then nothing is captured at all.
   */
  #createPosterSender(liveId: string, keyHex: string, limits: LiveLimits): LivePosterSender | null {
    const period = limits.previewPeriodMs;
    const maxBytes = limits.posterMaxBytes;
    if (!period || !maxBytes) {
      console.debug('[LIVE-BROADCAST] the server serves no poster numbers - no preview image');
      return null;
    }
    // The server's ONE period, in this client's segments (2 s each): the card reads once per period.
    const every = posterEverySegments(period);
    console.debug(`[LIVE-BROADCAST] a preview every ${every} segment(s) (${period} ms)`);
    // The preview is sealed under the DERIVED poster key - the one the list serves without a seat -
    // never the live key. Derived once, at the first turn that needs it - and a derivation that
    // FAILED is not kept: the promise is dropped so the next turn derives again, rather than every
    // later turn re-throwing the one rejection for the rest of the live.
    let posterKey: Promise<string> | null = null;
    return new LivePosterSender({
      capture: () => this.#posterCapture?.() ?? Promise.resolve(null),
      seal: async (plain) => {
        const derivation = (posterKey ??= this.#deps.derivePosterKey(keyHex, liveId));
        let key: string;
        try {
          key = await derivation;
        } catch (e) {
          if (posterKey === derivation) posterKey = null;
          console.warn(
            `[LIVE-BROADCAST] the poster key did not derive (${String(e)}) - the next preview derives it again`
          );
          throw e;
        }
        return this.#deps.sealPoster(key, liveId, plain);
      },
      put: (sealed) => this.#deps.putLivePoster(liveId, sealed),
      everySegments: every,
      maxBytes,
    });
  }

  /**
   * The member edits the title ON AIR (owner, 2026-11-07): sent to the server, and `title` becomes
   * what it confirmed. Answers whether it was taken; a refusal or no answer keeps the previous title
   * and says why in {@link titleProblem}. An ended live is the uploader's verdict to hear, not this.
   */
  async saveTitle(draft: string): Promise<boolean> {
    if ((this.phase !== 'live' && this.phase !== 'away') || !this.liveId || this.titleSaving) {
      console.warn(`[LIVE-BROADCAST] title edit ignored in ${this.phase}`);
      return false;
    }
    const next = liveTitleToSend(draft);
    this.titleSaving = true;
    this.titleProblem = null;
    try {
      const done = await this.#deps.setLiveTitle(this.liveId, next);
      this.title = done.title ?? '';
      console.log(`[LIVE-BROADCAST] title ${done.title === null ? 'cleared' : 'saved'}`);
      return true;
    } catch (e) {
      this.titleProblem = isTransportFailure(e)
        ? 'offline'
        : e instanceof LiveRefusalError && e.code === 'LIVE_TITLE_INVALID'
          ? 'invalid'
          : 'failed';
      console.warn(`[LIVE-BROADCAST] title not saved (${this.titleProblem})`, e);
      return false;
    } finally {
      this.titleSaving = false;
    }
  }

  /**
   * The organiser switches the replay OFF, on air or on the end screen (owner, 2026-11-20): the server
   * deletes what it kept, and nothing can switch it back on. Answers whether the server took it; on a
   * 404 (the live is already purged, so nothing is kept) the verdict is the same and it counts as
   * taken. `keepsReplay` and the end verdict become false only on the server's answer.
   */
  async switchReplayOff(): Promise<boolean> {
    const liveId = this.liveId;
    if (!liveId || !this.keepsReplay || this.replayOffSaving) {
      console.warn(`[LIVE-BROADCAST] replay switch-off ignored in ${this.phase}`);
      return false;
    }
    this.replayOffSaving = true;
    this.replayOffProblem = null;
    try {
      await this.#deps.switchLiveReplayOff(liveId);
    } catch (e) {
      if (!isLiveRefusal(e, 'not-found')) {
        this.replayOffProblem = isTransportFailure(e) ? 'offline' : 'failed';
        console.warn(`[LIVE-BROADCAST] replay not switched off (${this.replayOffProblem})`, e);
        this.replayOffSaving = false;
        return false;
      }
      console.debug(`[LIVE-BROADCAST] ${liveId} already purged: nothing is kept`);
    }
    this.keepsReplay = false;
    this.replayVerdict = false;
    this.replayOffSaving = false;
    console.log(`[LIVE-BROADCAST] ${liveId} replay switched off`);
    return true;
  }

  /** The app left the screen. */
  appHidden(): void {
    if (this.studio) {
      // A hidden tab is the normal state of a desktop live (the member is looking at what they
      // share), a desktop's camera is not taken from a hidden page, and the share cannot be re-opened
      // without a click: nothing is paused, and the worker clock keeps drawing (`liveFrameClock`).
      console.debug('[LIVE-BROADCAST] the page is hidden, the desktop live goes on');
      return;
    }
    console.debug(`[LIVE-BROADCAST] app hidden in ${this.phase}`);
    ++this.#reacquireGeneration;
    if (this.phase === 'live') {
      this.#pauseRecording('the app is in the background');
      this.phase = 'away';
    }
    // 'ending' included: the camera is held there only until the last chunk is out, never past a hide.
    if (this.phase !== 'ended') this.camera.suspend();
  }

  /** The app is back on screen. */
  appVisible(): void {
    if (this.studio) return;
    console.debug(`[LIVE-BROADCAST] app visible in ${this.phase}`);
    if (this.phase === 'preview' || this.phase === 'starting') {
      this.camera.resume();
    } else if (this.phase === 'away') {
      void this.reacquire();
    }
  }

  /**
   * Opens the camera again on the SAME live (the return from the background, or the Retry of a lens
   * that was taken): the server first, then the camera, then a new recorder.
   */
  async reacquire(): Promise<void> {
    if (this.phase !== 'away' || !this.liveId) return;
    // Synchronously, inside the Retry click: a desktop live may be away for its sound.
    this.studio?.wakeAudio();
    const attempt = ++this.#reacquireGeneration;
    const liveId = this.liveId;
    console.log(`[LIVE-BROADCAST] re-acquiring the camera for ${liveId} (#${attempt})`);
    try {
      await this.#deps.fetchLive(liveId);
    } catch (e) {
      if (attempt !== this.#reacquireGeneration || this.phase !== 'away') return;
      if (isLiveRefusal(e, 'ended') || isLiveRefusal(e, 'not-found')) {
        const cause = serverEndCause(e, 'server-while-away');
        console.warn(`[LIVE-BROADCAST] ${liveId} ended while the camera was away (${cause})`);
        this.#finish(cause, false);
        return;
      }
      // No verdict (offline, a 5xx): the camera comes back, and the uploader's next answer decides.
      console.warn(
        '[LIVE-BROADCAST] the live could not be read on return - re-acquiring anyway',
        e
      );
    }
    if (attempt !== this.#reacquireGeneration || this.phase !== 'away') return;
    // A desktop live's sources stayed open (only the recorder stopped): nothing to re-open.
    if (!this.studio) await this.camera.start();
    if (attempt !== this.#reacquireGeneration || this.phase !== 'away') return;
    if (!this.studio && (this.camera.phase !== 'live' || !this.camera.stream)) {
      // Refused, busy, or the app went away again: the screen shows the camera's own fault and a
      // Retry, and the live keeps its window.
      console.warn(`[LIVE-BROADCAST] camera not back (${this.camera.phase}/${this.camera.fault})`);
      return;
    }
    // The previous recorder's last chunk goes into ITS generation before a new one begins.
    await this.#stopping;
    if (attempt !== this.#reacquireGeneration || this.phase !== 'away') return;
    this.#goOnAir();
  }

  /**
   * The member confirmed End. The device's part is over as soon as the last chunk is sealed and
   * queued: the camera, the screen lock and the recorder are given back THEN, not after the network.
   * What is left is the queue reaching the server, waited for at most the server's reconnect window
   * (past it the server has ended the live by absence anyway) - and the screen offers to leave
   * before that, which {@link dispose} honours.
   */
  async end(): Promise<void> {
    if (this.phase !== 'live' && this.phase !== 'away') return;
    const liveId = this.liveId!;
    console.log(`[LIVE-BROADCAST] ending ${liveId}`);
    this.phase = 'ending';
    ++this.#reacquireGeneration;
    this.#pauseRecording('the live is ending');
    await this.#stopping;
    await this.#pipeline?.flush();
    if (this.#disposed) return;
    this.#pipeline?.close();
    this.camera.stop();
    this.studio?.release();
    console.debug(
      `[LIVE-BROADCAST] camera given back; ${this.#uploader?.backlog ?? 0} segments to send`
    );
    const window = this.limits?.reconnectWindowMs ?? 0;
    const drained = await this.#bounded(
      this.#uploader ? this.#uploader.idle() : Promise.resolve(),
      window,
      'the last segments'
    );
    if (this.#disposed) return;
    if (!drained) console.warn(`[LIVE-BROADCAST] ${liveId}: the queue is dropped unsent`);
    this.#release();
    // THE MEMBER'S TAP IS THE DECISION: the screen settles now, behind no request. The end reaches the
    // server durably instead (`#deliverEnd`: idempotent, retried until ANSWERED).
    this.#deliverEnd(liveId);
    // A 410 heard while draining means the server had ended it first (the hour, a moderation cut).
    this.#settle(this.#serverEndedWhileEnding ?? 'broadcaster');
  }

  /** The screen is going away (closed, navigated, the page hidden for good): nothing stays on air. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const open = this.phase === 'live' || this.phase === 'away' || this.phase === 'ending';
    console.debug(`[LIVE-BROADCAST] dispose in ${this.phase}`);
    ++this.#reacquireGeneration;
    this.#pauseRecording('the screen is closing');
    this.#release();
    if (open && this.liveId) this.#endBestEffort(this.liveId);
  }

  /**
   * The live's key, for the chat that seals with it (WP-L6), or null before a start. Set in the same
   * step as `liveId`, so a screen reading both once `liveId` is set reads the pair. Never logged.
   */
  get chatKey(): string | null {
    return this.#keyHex;
  }

  /**
   * The chat's loop heard the server's verdict that the live is over (`410` or the `404` of a purged
   * live) before the uploader did: the SAME end as the uploader's own verdict, never a second rule -
   * so the end screen, a moderation cut's included, does not depend on which request heard it first.
   */
  chatHeardEnd(verdict: unknown): void {
    console.debug(`[LIVE-BROADCAST] the chat heard the end of ${this.liveId} in ${this.phase}`);
    if (this.phase !== 'live' && this.phase !== 'away' && this.phase !== 'ending') return;
    if (!isLiveRefusal(verdict, 'ended') && !isLiveRefusal(verdict, 'not-found')) {
      console.warn('[LIVE-BROADCAST] the chat reported an end that is no end verdict - ignored');
      return;
    }
    this.#uploaderStopped(verdict);
  }

  /** Starts recording the camera in hand, or goes `away` when there is none to record. */
  #goOnAir(): void {
    if (this.studio) {
      this.#goOnAirComposed(this.studio);
      return;
    }
    const stream = this.camera.stream;
    if (this.#deps.isHidden() || this.camera.phase !== 'live' || !stream) {
      console.debug('[LIVE-BROADCAST] no camera to record yet - away until it is back');
      this.phase = 'away';
      // Hidden: the return re-acquires. Visible (the camera was given back and reopened during the
      // start, or is still opening): re-acquire now, since no return is coming to do it.
      if (!this.#deps.isHidden()) void this.reacquire();
      return;
    }
    this.#applyTrackSwitches();
    this.#record(stream);
  }

  /**
   * A desktop live goes on air on the studio's stream, hidden page or not. ITS SOUND MUST RUN: an MP4
   * recorder fed a suspended context's track writes no chunk at all (measured, `liveAudioMixer`), so
   * a sound not running yet is `away` with its own sentence and a Retry - a click, which wakes it -
   * rather than a live on air that sends nothing.
   */
  #goOnAirComposed(studio: LiveStudio): void {
    if (!studio.audioRunning) {
      console.error(
        "[LIVE-BROADCAST] the live's sound is not running - the recorder would write nothing; away until Retry"
      );
      this.phase = 'away';
      this.awayProblem = 'audio';
      return;
    }
    this.#record(studio.stream);
  }

  /**
   * A desktop live's sound started or stopped running (the context's `statechange`). STOPPED ON AIR,
   * the recorder writes nothing from that moment (measured, `liveAudioMixer`): the recorder is paused
   * and the screen is `away` with the sound's sentence - never an 'on air' that sends nothing until
   * the server ends it by absence. RUNNING AGAIN while away for it (the Retry's click, the red button,
   * or the engine itself), a new recorder starts on the same live through {@link reacquire}: the
   * state is the trigger, so the return never depends on which event came first.
   */
  #audioChanged(running: boolean): void {
    if (this.#disposed) return;
    if (!running && this.phase === 'live') {
      console.error(
        "[LIVE-BROADCAST] the live's sound stopped running on air - the recorder would write nothing; away until it runs"
      );
      this.#pauseRecording('the sound stopped running');
      this.phase = 'away';
      this.awayProblem = 'audio';
      return;
    }
    if (running && this.phase === 'away' && this.awayProblem === 'audio') {
      console.log('[LIVE-BROADCAST] the sound runs again - back on air');
      void this.reacquire();
    }
  }

  /** Starts a recorder on `stream` for the live already created, and goes `live`. */
  #record(stream: MediaStream): void {
    const generation = ++this.#recorderGeneration;
    const first = this.#firstRecordAt === null;
    const now = this.#deps.now();
    // Silence is measured ON AIR only: nothing is stored while away, so a clock left running across
    // a background would read the whole absence as a lost connection at the first enqueue.
    this.#lastStoredAt = now;
    this.#firstRecordAt ??= now;
    // The generation is FIXED in this recorder's callback: its last chunk, arriving after a pause,
    // still lands in its own splitter and never in the next recorder's.
    const pipelineGeneration = this.#pipeline!.beginGeneration(
      first ? 0 : now - this.#firstRecordAt
    );
    this.#pipelineGeneration = pipelineGeneration;
    try {
      this.#recorder = this.#deps.startRecorder(
        stream,
        (chunk) => void this.#pipeline?.push(pipelineGeneration, chunk),
        (error) => this.#recorderFailed(generation, error)
      );
    } catch (e) {
      console.error('[LIVE-BROADCAST] no recorder on this stream - ending', e);
      this.#finish('failed', true);
      return;
    }
    this.#watchTrack(stream, generation);
    this.phase = 'live';
    this.health = 'ok';
    this.awayProblem = null;
    void this.#deps.wakeLock.hold();
    console.log(`[LIVE-BROADCAST] on air (recorder ${generation})`);
  }

  /** Listens to the recorded lens: an `ended` while visible is a lens taken (another app, a revoke). */
  #watchTrack(stream: MediaStream, generation: number): void {
    this.#trackWatch?.abort();
    const watch = new AbortController();
    this.#trackWatch = watch;
    const lens = stream.getVideoTracks()[0];
    const opts = { signal: watch.signal };
    lens?.addEventListener?.(
      'ended',
      () => {
        if (generation !== this.#recorderGeneration || this.phase !== 'live') return;
        console.warn('[LIVE-BROADCAST] the lens ended under the live - away until Retry');
        this.#pauseRecording('the lens ended');
        this.phase = 'away';
      },
      opts
    );
    // iOS mutes a track it pauses; the recorder carries on and the unmute resumes the picture. Read
    // so a field log says what happened, never acted on: nothing records twice.
    lens?.addEventListener?.('mute', () => console.warn('[LIVE-BROADCAST] the lens muted'), opts);
    lens?.addEventListener?.('unmute', () => console.debug('[LIVE-BROADCAST] lens unmuted'), opts);
  }

  #recorderFailed(generation: number, error: unknown): void {
    if (generation !== this.#recorderGeneration || this.phase !== 'live') return;
    console.error('[LIVE-BROADCAST] the recorder failed on air - away until Retry', error);
    this.#awayUntilRetry('the recorder failed');
  }

  /**
   * The pipeline could not read or frame a chunk of `generation`, or could not send several of its
   * fragments in a row: that recorder sends nothing any more, so the screen must not go on saying "on air". The camera is given back and Retry starts a
   * fresh recorder - a fresh init - on the same live.
   */
  #pipelineBroken(generation: number): void {
    if (generation !== this.#pipelineGeneration || this.phase !== 'live') {
      console.warn(
        `[LIVE-BROADCAST] pipeline generation ${generation} broke after its recorder was let go - nothing to stop`
      );
      return;
    }
    console.error('[LIVE-BROADCAST] the recorder output cannot be sent - away until Retry');
    this.#awayUntilRetry('the recorder output cannot be sent');
    this.awayProblem = 'unsendable';
  }

  #awayUntilRetry(why: string): void {
    this.#pauseRecording(why);
    // A desktop live keeps its sources: the screen could not be re-opened without a click.
    if (!this.studio) this.camera.stop();
    this.phase = 'away';
  }

  /**
   * Stops the current recorder and forgets it. Its last chunk is still handed over - waited for at
   * most {@link LIVE_RECORDER_STOP_BOUND_MS} - and its pipeline generation is then closed, which
   * LOGS any bytes it still held; {@link #stopping} resolves when both are done.
   */
  #pauseRecording(why: string): void {
    console.debug(`[LIVE-BROADCAST] recording paused: ${why}`);
    ++this.#recorderGeneration;
    this.#trackWatch?.abort();
    this.#trackWatch = null;
    const recorder = this.#recorder;
    const generation = this.#pipelineGeneration;
    this.#recorder = null;
    this.#pipelineGeneration = null;
    this.#deps.wakeLock.release();
    if (!recorder && generation === null) return;
    const lastChunk = recorder
      ? this.#bounded(recorder.stop(), LIVE_RECORDER_STOP_BOUND_MS, "the recorder's last chunk")
      : Promise.resolve(true);
    const previous = this.#stopping;
    this.#stopping = Promise.all([previous, lastChunk]).then(async () => {
      if (generation !== null) await this.#pipeline?.endGeneration(generation);
    });
  }

  /**
   * Resolves true when `work` settles within `ms`, false when the bound came first (logged). A
   * rejection counts as settled and is logged: the wait is over either way.
   */
  async #bounded(work: Promise<unknown>, ms: number, what: string): Promise<boolean> {
    const settled = work.then(
      () => true,
      (e: unknown) => {
        console.warn(`[LIVE-BROADCAST] ${what} failed`, e);
        return true;
      }
    );
    const done = await Promise.race([settled, this.#deps.sleep(ms).then(() => false)]);
    if (!done)
      console.warn(`[LIVE-BROADCAST] ${what}: nothing within ${ms} ms - not waited for longer`);
    return done;
  }

  /**
   * Reads the queue's backlog onto the screen and ends what the server cannot recover - measured on
   * what it last STORED, not on the count alone:
   * - nothing stored for longer than `reconnectWindowMs`: the server ends a live that silent anyway,
   *   so the connection is lost (`connection-lost`);
   * - still storing, but the backlog past the window's worth of segments: the uplink is slower than
   *   real time, viewers fall further behind every minute and memory grows (~23 MB a minute), so
   *   the live ends saying so (`upload-too-slow`) - never that the connection was lost.
   */
  #noteBacklog(): void {
    const backlog = this.#uploader?.backlog ?? 0;
    this.backlog = backlog;
    if ((this.phase !== 'live' && this.phase !== 'away') || !this.limits) return;
    const window = this.limits.reconnectWindowMs;
    const now = this.#deps.now();
    const silentMs = now - (this.#lastStoredAt ?? now);
    if (silentMs > window) {
      console.warn(
        `[LIVE-BROADCAST] nothing stored for ${Math.round(silentMs)} ms, past the ${window} ms the server keeps a silent live - connection lost, ending`
      );
      this.#finish('connection-lost', true);
      return;
    }
    const cap = Math.ceil(window / LIVE_SEGMENT_MS) + LIVE_BACKLOG_MARGIN_SEGMENTS;
    if (backlog <= cap) return;
    console.warn(
      `[LIVE-BROADCAST] ${backlog} segments waiting, over the ${cap} the reconnect window holds, while the server still stores (last ${Math.round(silentMs)} ms ago) - the upload is too slow, ending`
    );
    this.#finish('upload-too-slow', true);
  }

  #uploaderStopped(error: unknown): void {
    const ended = isLiveRefusal(error, 'ended') || isLiveRefusal(error, 'not-found');
    if (this.phase === 'ending') {
      // The End is draining and settles the screen, but must not call the server's end the member's.
      if (ended) {
        const cause = serverEndCause(error, 'server');
        console.warn(
          `[LIVE-BROADCAST] the server ended the live while the End was draining (${cause})`
        );
        this.#serverEndedWhileEnding = cause;
      }
      return;
    }
    if (this.phase === 'ended') return;
    const cause: LiveEndCause = ended
      ? serverEndCause(error, this.phase === 'away' ? 'server-while-away' : 'server')
      : 'failed';
    console.warn(`[LIVE-BROADCAST] the uploader stopped (${cause})`);
    this.#finish(cause, !ended);
  }

  /** Ends the screen at once: nothing recorded or sent any more. */
  #finish(cause: LiveEndCause, endOnServer: boolean): void {
    ++this.#reacquireGeneration;
    this.#pauseRecording(`the live ended (${cause})`);
    this.#release();
    if (endOnServer && this.liveId) this.#endBestEffort(this.liveId);
    this.#settle(cause);
  }

  #settle(cause: LiveEndCause): void {
    const s = this.#pipeline?.stats;
    console.log(
      `[LIVE-BROADCAST] ${this.liveId} ended (${cause}) after ${Math.round(this.elapsedMs() / 1000)} s: ` +
        `${s?.segments ?? 0} segments, ${s?.dropped ?? 0} dropped, ${s?.notOnKeyframe ?? 0} off a keyframe`
    );
    this.endCause = cause;
    this.phase = 'ended';
  }

  /** Gives back everything held: the queue (its unsent bytes dropped), the pipeline, the camera, the screen lock. */
  #release(): void {
    ++this.#recorderGeneration;
    this.#trackWatch?.abort();
    this.#trackWatch = null;
    this.#pipeline?.close();
    this.#uploader?.stop();
    this.#posterSender?.stop();
    this.camera.stop();
    this.studio?.release();
    this.#deps.wakeLock.release();
  }

  #endBestEffort(liveId: string): void {
    this.#deliverEnd(liveId);
  }

  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- an imperative dedupe guard, read only by `#deliverEnd`, never by a template or effect
  #endsInFlight = new Set<string>();

  /**
   * Delivers the End to the server until it ANSWERS. `POST /lives/:id/end` is idempotent (a repeat is
   * the same end, or `not-found` once purged), so a retry is always safe. A status code is an answer
   * and stops the delivery (a moderation cut included, which the screen has already settled past);
   * only a transport failure retries, and it retries on the link coming back (an event), never on a
   * clock. Lost with the page, in which case the server ends the live by absence.
   */
  #deliverEnd(liveId: string): void {
    if (this.#endsInFlight.has(liveId)) return;
    this.#endsInFlight.add(liveId);
    let unsubscribe: (() => void) | null = null;
    const attempt = (): void => {
      console.debug(`[LIVE-BROADCAST] delivering the end of ${liveId}`);
      this.#deps.endLive(liveId).then(
        (r) => {
          console.debug(
            `[LIVE-BROADCAST] ${liveId} end answered (${r.endReason}, replay ${r.keepsReplay ?? 'unsaid'})`
          );
          if (
            liveId === this.liveId &&
            this.replayVerdict === null &&
            r.keepsReplay !== undefined
          ) {
            this.replayVerdict = r.keepsReplay;
          }
          done();
        },
        (e: unknown) => {
          if (e instanceof LiveRefusalError) {
            console.debug(`[LIVE-BROADCAST] ${liveId} end answered with a refusal (${e.code})`);
            // A purged live (404) holds no replay: a replay keeps its live row while it exists.
            if (
              isLiveRefusal(e, 'not-found') &&
              liveId === this.liveId &&
              this.replayVerdict === null
            ) {
              this.replayVerdict = false;
            }
            done();
            return;
          }
          console.warn(
            `[LIVE-BROADCAST] the end of ${liveId} did not reach the server - retried when the link is back`,
            e
          );
          unsubscribe ??= this.#deps.onReconnect(() => attempt());
        }
      );
    };
    const done = (): void => {
      unsubscribe?.();
      unsubscribe = null;
      this.#endsInFlight.delete(liveId);
    };
    attempt();
  }
}

/**
 * THE END SCREEN OF A SERVER VERDICT, one rule for every path that hears one (the uploader, the
 * camera's return, the chat): a moderation cut, an end by the association's other holders
 * (decision 7), or `otherwise` - the hour, a silence.
 */
function serverEndCause(error: unknown, otherwise: LiveEndCause): LiveEndCause {
  if (isLiveCut(error)) return 'cut';
  if (isLiveEndedByAssociation(error)) return 'association';
  return otherwise;
}
