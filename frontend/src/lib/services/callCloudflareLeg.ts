/**
 * THE CLOUDFLARE LEG OF A GROUP CALL (WP-GC4 client, the `cloudflare` flavour, 2026-12-08): ONE peer
 * connection to Cloudflare Realtime's SFU, driven through chat-delivery's proxy
 * (`/api/calls/sfu/*`, the Cloudflare relay of `calls.md`), carrying this device's tracks out and
 * every other participant's tracks in.
 *
 * It is the sibling of {@link CallSfuLeg} (`callSfuLeg.ts`, call-service's relay, which negotiates
 * over the call socket). The room token's mode picks one (`roomTokenMode`: `sfu` or `cloudflare`);
 * both share the hooks the E2E rules fix, so there is ONE implementation of each transform attach.
 * What differs is the protocol, which is Cloudflare's sessions/tracks API, not an offer/answer
 * conversation:
 *
 * - **The seat.** `openSession` claims this user's seat and a Cloudflare session (the proxy checks
 *   the room token and the cap, and replaces a second device of the same user). `others` is the
 *   room's other seats - the fact the empty-room rule reads (`onJoined`).
 * - **Push.** This device's tracks go out on SEND-ONLY transceivers, each sender's encrypt
 *   transform attached in the task that created it (CALL-E2E-BYPASS-MI9T); the one offer carries
 *   them, with track names `<kind>-<n>`, to `tracks` (`location: local`), and Cloudflare's answer
 *   is applied. A track Cloudflare refuses (`errorCode`) ends the leg: a call that cannot send is
 *   not a call.
 * - **Pull.** The leg reads the `roster` (the other seats and the track names each pushed) and pulls
 *   what it does not hold (`location: remote`). Cloudflare answers with an OFFER for them, the leg
 *   applies it, answers, and sends the answer to `renegotiate`. The proxy pushes nothing: WHEN to
 *   call {@link CallCloudflareLeg.syncRoster} (a join, an announcement over the conversation's own
 *   channel) is the owner's, never a timer here.
 * - **Who sent a pulled track** is a fact the leg holds BEFORE the track exists: it asked for it by
 *   (session, track name), and Cloudflare's answer gives each one its `mid`. `ontrack` fires inside
 *   `setRemoteDescription`, so the transceiver's `mid` names the participant whose frames the
 *   RECEIVER transform opens (`CallTransformOptions.peer`). A pulled transceiver no request named
 *   ends the leg (`CallCloudflareTrackUnattributedError`): no key may be chosen for it.
 * - **A participant gone** (its seat left the roster, or its session id changed: a replaced device)
 *   has every pulled track reported gone (`onRemoteTrackGone`), once per `onRemoteTrack`.
 *
 * THE CLIENT CONTRACT THE SEAT'S LIVENESS RESTS ON (the proxy prunes a seat whose every pushed
 * track Cloudflare collected after 30 s without packets): a mute is `track.enabled = false`, NEVER
 * `replaceTrack(null)` and never a non-sending direction. This leg never does either; the owner's
 * microphone switch must not.
 *
 * A REFUSED PULL is logged at ERROR and asked for again at the owner's NEXT syncRoster: deliberate,
 * bounded by the owner's calls (no timer, nothing loops here).
 *
 * WHAT IT DOES NOT OWN, as the SFU leg does not: the worker and its keys, the codec hold, the camera
 * policy, the transport of the announcement. No fallback: a refused proxy step or hook, a `failed`
 * connection, ends the leg through `onFailed`, once. It imports only relative modules with no session
 * behind them, so the CI page can bundle it as it is.
 */
import { configureCallAudioSenders } from '../utils/callAudio';
import type { CallMediaKind } from '../utils/callE2eReport';
import { callMediaKind } from '../utils/callFrameAad';
import { appendLog } from '../utils/sessionLog';
import type { CallSfuLegHooks, CallSfuLegMedia } from './callSfuLeg';

/** An SDP carried verbatim between the leg and the proxy. */
interface CfDescription {
  type: 'offer' | 'answer';
  sdp: string;
}

/** Cloudflare's answer to `tracks`, `renegotiate`, `tracks/close`, as the proxy hands it back. */
export interface CfAnswer {
  sessionDescription?: CfDescription;
  requiresImmediateRenegotiation?: boolean;
  tracks?: { mid?: string; trackName?: string; errorCode?: string; errorDescription?: string }[];
  errorCode?: string;
  errorDescription?: string;
}

/** One OTHER seated participant, as `roster` lists them. */
export interface CfRosterEntry {
  userId: string;
  sessionId: string;
  tracks: string[];
}

/**
 * The proxy, as the leg reads it. The real one is `utils/callCloudflareApi.ts` (HTTP through the
 * app's `apiFetch`); a test or the CI page injects its own. Each method THROWS on a refusal.
 */
export interface CallCloudflareApi {
  openSession(): Promise<{ sessionId: string; others: number }>;
  pushTracks(
    sessionId: string,
    offer: CfDescription,
    tracks: { mid: string; trackName: string }[]
  ): Promise<CfAnswer>;
  pullTracks(
    sessionId: string,
    tracks: { sessionId: string; trackName: string }[]
  ): Promise<CfAnswer>;
  renegotiate(sessionId: string, answer: CfDescription): Promise<CfAnswer>;
  roster(): Promise<{ participants: CfRosterEntry[]; others: number }>;
  leave(sessionId: string): Promise<{ others: number }>;
}

/** A pulled transceiver no request of this leg named: no receive key may be chosen for it. */
export class CallCloudflareTrackUnattributedError extends Error {
  constructor(
    public readonly kind: string,
    public readonly mid: string | null
  ) {
    super(`Cloudflare forwarded a ${kind} track no pull named (mid ${String(mid)})`);
    this.name = 'CallCloudflareTrackUnattributedError';
  }
}

/** The connection to Cloudflare reached `failed`: ICE found no path and will not find one. */
export class CallCloudflareConnectionFailedError extends Error {
  constructor() {
    super('the connection to Cloudflare failed');
    this.name = 'CallCloudflareConnectionFailedError';
  }
}

/** A step of the leg (`step`) was refused by the proxy, by Cloudflare, or by the engine. */
export class CallCloudflareStepError extends Error {
  constructor(
    public readonly step: string,
    options?: { cause?: unknown; detail?: string }
  ) {
    super(`the Cloudflare leg failed at ${step}${options?.detail ? `: ${options.detail}` : ''}`, {
      cause: options?.cause,
    });
    this.name = 'CallCloudflareStepError';
  }
}

/** What the leg asks of its owner: the SFU leg's hooks, minus the call socket (it has none). */
export type CallCloudflareLegHooks = Omit<CallSfuLegHooks, 'sendSignal'> & {
  /**
   * The room's other seats as the proxy counted them at a roster read (the seat's own answer goes
   * to `onJoined`): what the empty-room rule of a hangup reads (WP-GC6). Optional - a CI page needs no rule.
   */
  onOthers?(others: number): void;
};

const TAG = '[Call] [cf]';

/** A track name this leg pushes: `<kind>-<n>`, the kind a puller reads back (see {@link kindOfName}). */
function trackNameOf(kind: CallMediaKind, index: number): string {
  return `${kind}-${index}`;
}

/** The kind a pushed track name states, or null for a name this build did not write. */
function kindOfName(name: string): CallMediaKind | null {
  const kind = name.split('-')[0];
  return kind === 'audio' || kind === 'video' ? kind : null;
}

/** One pulled track: who it belongs to, and the screen's handle once `ontrack` fired. */
interface Pulled {
  peer: string;
  sessionId: string;
  trackName: string;
  kind: CallMediaKind;
  track?: MediaStreamTrack;
}

/** The one connection of a group call through Cloudflare. See the module comment. */
export class CallCloudflareLeg {
  private pc: RTCPeerConnection | null = null;
  private sessionId: string | null = null;
  private readonly own: { transceiver: RTCRtpTransceiver; kind: CallMediaKind }[] = [];
  /** Pulled tracks by the `mid` Cloudflare gave them. */
  private readonly pulled = new Map<string, Pulled>();
  /** `sessionId/trackName` of every track pulled or being pulled: never asked twice. */
  private readonly asked = new Set<string>();
  /** Roster syncs and joins, one at a time, in call order. */
  private chain: Promise<void> = Promise.resolve();
  private ended = false;
  /**
   * The seat claim in flight (`openSession`), or null: settled either way, never rejecting.
   * {@link leave} awaits it, so a hang-up that lands while the seat is being taken releases the
   * session id that arrives late - deterministically, with no timer and no proxy prune.
   */
  private opening: Promise<void> | null = null;
  private readonly self: string;

  /** @param self This device's user id (a roster entry naming it is never pulled). */
  constructor(
    self: string,
    private readonly media: CallSfuLegMedia,
    private readonly api: CallCloudflareApi,
    private readonly hooks: CallCloudflareLegHooks
  ) {
    this.self = self.toLowerCase();
  }

  /** The connection, or null before `open` / after the leg ended. */
  get connection(): RTCPeerConnection | null {
    return this.pc;
  }

  /** This device's Cloudflare session id once seated. */
  get session(): string | null {
    return this.sessionId;
  }

  /**
   * Makes the connection and adds this device's tracks on send-only transceivers, each encrypt
   * transform attached in THIS task. Sends nothing. THROWS what a hook threw, the leg then closed.
   */
  open(): void {
    appendLog(`${TAG} open`);
    if (this.pc) throw new Error('the Cloudflare leg is already open');
    const pc = this.hooks.createPeerConnection();
    this.pc = pc;
    pc.ontrack = (e) => this.onTrack(e);
    pc.onconnectionstatechange = () => {
      if (this.ended) {
        appendLog(`${TAG} connectionState=${pc.connectionState} after the leg ended - ignored`);
        return;
      }
      const state = pc.connectionState;
      appendLog(`${TAG} connectionState=${state}`);
      try {
        this.hooks.onConnectionState(state);
      } catch (err) {
        appendLog(`${TAG} ERROR onConnectionState threw for ${state}: ${String(err)}`);
      }
      if (state === 'failed') this.fail(new CallCloudflareConnectionFailedError());
    };
    try {
      for (const track of this.media.tracks) this.addLocal(pc, track);
    } catch (e) {
      appendLog(`${TAG} ERROR a local track could not be sent encrypted: ${String(e)}`);
      this.close();
      throw e;
    }
    appendLog(`${TAG} opened: ${this.own.length} send-only transceiver(s)`);
  }

  private addLocal(pc: RTCPeerConnection, track: MediaStreamTrack): void {
    const kind = callMediaKind(track.kind);
    if (!kind) {
      appendLog(`${TAG} a local ${track.kind} track is not media - not sent`);
      return;
    }
    const transceiver = pc.addTransceiver(track, {
      direction: 'sendonly',
      streams: [this.media.stream],
    });
    const videoCodec = this.hooks.holdVideoCodec(transceiver, kind);
    if (kind === 'video' && !videoCodec) {
      pc.removeTrack(transceiver.sender);
      appendLog(`${TAG} ERROR the camera is not sent: its transceiver would not hold VP8`);
      this.hooks.cameraRefused(track);
      return;
    }
    this.hooks.attachSenderTransform(transceiver.sender, kind, videoCodec, 'attached');
    this.hooks.senderCreated(transceiver.sender, track);
    this.own.push({ transceiver, kind });
  }

  /**
   * Takes the seat, pushes this device's tracks, then pulls whoever is already there. Resolves once
   * done; a refusal ends the leg (`onFailed`) and resolves anyway - the owner learns it there.
   */
  join(): Promise<void> {
    return this.enqueue('join', async (pc) => {
      const opened = this.api.openSession();
      this.opening = opened.then(
        () => undefined,
        () => undefined
      );
      const { sessionId, others } = await opened;
      // Kept even when the leg ended meanwhile: `leave()` awaits the claim and reads it here.
      this.sessionId = sessionId;
      if (this.ended) {
        appendLog(
          `${TAG} seated after the leg ended: session=${sessionId.slice(0, 8)} - released by leave`
        );
        return;
      }
      appendLog(`${TAG} seated: session=${sessionId.slice(0, 8)} others=${others}`);
      try {
        this.hooks.onJoined(others);
      } catch (err) {
        appendLog(`${TAG} ERROR onJoined threw: ${String(err)}`);
      }
      await this.push(pc, sessionId);
      await this.pullMissing(pc, sessionId);
    });
  }

  /**
   * Reads the roster and pulls the tracks this leg does not hold; reports gone the tracks of a seat
   * that left or was replaced. Called by the owner when something changed (an announcement, a
   * join): never on a timer, the proxy costs up to seven Cloudflare reads per call.
   */
  syncRoster(): Promise<void> {
    return this.enqueue('roster', async (pc) => {
      if (!this.sessionId) {
        appendLog(`${TAG} syncRoster before the seat was taken - nothing to do`);
        return;
      }
      await this.pullMissing(pc, this.sessionId);
    });
  }

  /** Hands the room's seat count to the owner; a throwing owner never ends the leg. */
  private reportOthers(others: number): void {
    try {
      this.hooks.onOthers?.(others);
    } catch (err) {
      appendLog(`${TAG} ERROR onOthers threw: ${String(err)}`);
    }
  }

  private async push(pc: RTCPeerConnection, sessionId: string): Promise<void> {
    if (this.own.length === 0) {
      appendLog(`${TAG} nothing to push (listen only)`);
      return;
    }
    const video = this.own.some((o) => o.kind === 'video');
    await configureCallAudioSenders(pc, video, appendLog);
    await pc.setLocalDescription(await pc.createOffer());
    const local = pc.localDescription;
    if (!local) throw new CallCloudflareStepError('push: no local description');
    const names = new Map<string, number>();
    const tracks = this.own.map(({ transceiver, kind }) => {
      const index = names.get(kind) ?? 0;
      names.set(kind, index + 1);
      if (transceiver.mid === null)
        throw new CallCloudflareStepError('push: a transceiver has no mid');
      return { mid: transceiver.mid, trackName: trackNameOf(kind, index) };
    });
    const answer = await this.api.pushTracks(sessionId, { type: 'offer', sdp: local.sdp }, tracks);
    const refused = (answer.tracks ?? []).find((t) => t.errorCode);
    if (refused) {
      throw new CallCloudflareStepError('push', {
        detail: `track ${refused.trackName ?? refused.mid ?? '?'} refused: ${refused.errorCode}`,
      });
    }
    if (answer.sessionDescription?.type !== 'answer') {
      throw new CallCloudflareStepError('push', { detail: 'Cloudflare answered no description' });
    }
    await pc.setRemoteDescription({ type: 'answer', sdp: answer.sessionDescription.sdp });
    appendLog(`${TAG} pushed ${tracks.length} track(s)`);
  }

  private async pullMissing(pc: RTCPeerConnection, sessionId: string): Promise<void> {
    const { participants, others } = await this.api.roster();
    this.reportOthers(others);
    const live = new Set(participants.map((p) => p.sessionId));
    // A seat that left the roster, or a replaced device (same user, new session): its tracks go.
    for (const [mid, p] of this.pulled) {
      if (live.has(p.sessionId)) continue;
      this.pulled.delete(mid);
      this.goneOf(p);
    }
    const want: Pulled[] = [];
    for (const entry of participants) {
      const peer = entry.userId.toLowerCase();
      if (peer === this.self) continue;
      for (const trackName of entry.tracks) {
        const key = `${entry.sessionId}/${trackName}`;
        if (this.asked.has(key)) continue;
        const kind = kindOfName(trackName);
        if (!kind) {
          appendLog(`${TAG} ERROR a track named "${trackName}" is not ours to read - not pulled`);
          continue;
        }
        want.push({ peer, sessionId: entry.sessionId, trackName, kind });
      }
    }
    if (want.length === 0) {
      appendLog(`${TAG} roster read: nothing new to pull`);
      return;
    }
    for (const w of want) this.asked.add(`${w.sessionId}/${w.trackName}`);
    appendLog(`${TAG} pulling ${want.length} track(s)`);
    const answer = await this.api.pullTracks(
      sessionId,
      want.map((w) => ({ sessionId: w.sessionId, trackName: w.trackName }))
    );
    // Cloudflare names each track's mid BEFORE the offer is applied: `ontrack` reads it. Two
    // participants push the same names (`audio-0`), so a track is matched by POSITION - the answer
    // lists the request's tracks in order - and the name is checked, never trusted.
    const listed = answer.tracks ?? [];
    for (const [i, w] of want.entries()) {
      const t = listed[i];
      if (!t || t.trackName !== w.trackName) {
        throw new CallCloudflareStepError('pull', {
          detail: `the answer's track ${i} is ${t?.trackName ?? 'missing'}, not ${w.trackName}`,
        });
      }
      if (t.errorCode || !t.mid) {
        appendLog(
          `${TAG} ERROR pull of ${w.trackName} from ${w.peer.slice(0, 8)} refused: ${t.errorCode ?? 'no mid'}`
        );
        this.asked.delete(`${w.sessionId}/${w.trackName}`);
        continue;
      }
      this.pulled.set(t.mid, w);
    }
    const offer = answer.sessionDescription;
    if (!offer) {
      appendLog(`${TAG} the pull needed no renegotiation`);
      return;
    }
    if (offer.type !== 'offer') {
      throw new CallCloudflareStepError('pull', { detail: 'Cloudflare answered an answer' });
    }
    await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    const local = pc.localDescription;
    if (!local) throw new CallCloudflareStepError('pull: no local description');
    const done = await this.api.renegotiate(sessionId, { type: 'answer', sdp: local.sdp });
    if (done.errorCode) {
      throw new CallCloudflareStepError('renegotiate', { detail: done.errorCode });
    }
    appendLog(`${TAG} pull renegotiated`);
  }

  /** A pulled track: both transforms attached HERE, in the task `ontrack` fires in. */
  private onTrack(e: RTCTrackEvent): void {
    if (this.ended) {
      appendLog(`${TAG} a pulled ${e.track.kind} track after the leg ended - ignored`);
      return;
    }
    const kind = callMediaKind(e.track.kind);
    if (!kind) {
      appendLog(`${TAG} a pulled ${e.track.kind} track is not media - ignored`);
      return;
    }
    const mid = e.transceiver.mid;
    const entry = mid === null ? undefined : this.pulled.get(mid);
    if (!entry) {
      this.fail(new CallCloudflareTrackUnattributedError(kind, mid));
      return;
    }
    try {
      const videoCodec = this.hooks.holdVideoCodec(e.transceiver, kind);
      this.hooks.attachReceiverTransform(e.receiver, kind, entry.peer, videoCodec);
      this.hooks.attachSenderTransform(
        e.transceiver.sender,
        kind,
        videoCodec,
        'armed, no track yet'
      );
    } catch (err) {
      this.fail(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    entry.track = e.track;
    appendLog(`${TAG} pulled ${kind} track of ${entry.peer.slice(0, 8)} (mid=${String(mid)})`);
    try {
      this.hooks.onRemoteTrack(entry.peer, e.track, e.streams[0] ?? new MediaStream([e.track]));
    } catch (err) {
      appendLog(`${TAG} ERROR onRemoteTrack threw for ${entry.peer.slice(0, 8)}: ${String(err)}`);
    }
  }

  private goneOf(p: Pulled): void {
    this.asked.delete(`${p.sessionId}/${p.trackName}`);
    if (!p.track) {
      appendLog(`${TAG} a ${p.kind} track of ${p.peer.slice(0, 8)} left before it arrived`);
      return;
    }
    appendLog(`${TAG} pulled ${p.kind} track of ${p.peer.slice(0, 8)} gone`);
    try {
      this.hooks.onRemoteTrackGone(p.peer, p.track);
    } catch (err) {
      appendLog(`${TAG} ERROR onRemoteTrackGone threw for ${p.peer.slice(0, 8)}: ${String(err)}`);
    }
  }

  /** Runs one step after the previous, ends the leg on a refusal. */
  private enqueue(step: string, run: (pc: RTCPeerConnection) => Promise<void>): Promise<void> {
    this.chain = this.chain.then(async () => {
      if (this.ended || !this.pc) {
        appendLog(`${TAG} ${step} after the leg ended - dropped`);
        return;
      }
      try {
        await run(this.pc);
      } catch (e) {
        this.fail(
          e instanceof CallCloudflareStepError ? e : new CallCloudflareStepError(step, { cause: e })
        );
      }
    });
    return this.chain;
  }

  private fail(error: Error): void {
    if (this.ended) {
      appendLog(`${TAG} a late failure after the leg ended - ignored: ${error.message}`);
      return;
    }
    appendLog(`${TAG} ERROR the leg ends: ${error.message}`);
    this.close();
    // A throwing owner must not poison the step chain.
    try {
      this.hooks.onFailed(error);
    } catch (err) {
      appendLog(`${TAG} ERROR onFailed threw: ${String(err)}`);
    }
  }

  /**
   * Gives the seat back and closes the connection; resolves how many participants are left (`0` is
   * the empty room, WP-GC6), or `null` when no seat was taken or the proxy refused (logged).
   * Idempotent.
   */
  async leave(): Promise<number | null> {
    appendLog(`${TAG} leave`);
    // Closed FIRST so no later step runs; then the seat claim in flight is awaited, so a session id
    // that arrives late is read below and released instead of staying seated until the proxy prunes it.
    this.close();
    if (this.opening) {
      appendLog(`${TAG} leave waits for the seat claim in flight`);
      await this.opening;
    }
    const sessionId = this.sessionId;
    this.sessionId = null;
    if (!sessionId) return null;
    try {
      return (await this.api.leave(sessionId)).others;
    } catch (e) {
      appendLog(`${TAG} ERROR the seat could not be given back: ${String(e)}`);
      return null;
    }
  }

  /** Closes the connection; later steps are dropped. Idempotent. */
  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.pc?.close();
    this.pc = null;
    appendLog(`${TAG} closed`);
  }
}
