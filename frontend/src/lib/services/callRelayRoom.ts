/**
 * THE ROOM OF A GROUP CALL THROUGH THE CLOUDFLARE RELAY, as `CallService` holds it (WP-GC4 client,
 * 2026-12-08). {@link CallCloudflareLeg} is the connection and its protocol; this class is what the
 * call needs around it, so the 5 000-line service gains a handful of calls and not a second
 * negotiation machine:
 *
 * - **The transform scope.** `CallService`'s attach functions took a mesh `CallLeg` (its epoch, its
 *   one participant); the relay's ONE connection carries every participant, so its receiver
 *   transform names the sender of each pulled track. The scope the leg's hooks hand over is a
 *   {@link CallTransformScope}: the connection's epoch and, for a receiver, that sender.
 * - **The tiles.** A participant's tracks arrive one by one (`onRemoteTrack`) and leave one by one
 *   (`onRemoteTrackGone`); the room keeps ONE stream per participant and states the whole set each
 *   time it changes (`onTiles`), a participant with no track left being a tile no more.
 * - **The E2E evidence.** The relay connection is one connection with one epoch: the call is proven
 *   when its worker saw a frame encrypted AND one decrypted (`noteEvidence`), the rule a mesh leg
 *   follows on its own.
 * - **The seat count** (WP-GC6): `onJoined` and every roster read state how many seats other users
 *   hold, which the owner's empty-room rule reads.
 *
 * No timer, no fallback: the leg's failure is the owner's `onFailed`, once.
 */
import type { CallMediaKind } from '../utils/callE2eReport';
import { appendLog } from '../utils/sessionLog';
import {
  CallCloudflareLeg,
  type CallCloudflareApi,
  type CallCloudflareLegHooks,
} from './callCloudflareLeg';
import type { CallSfuLegMedia } from './callSfuLeg';

/** Which transforms a transform belongs to: the connection's epoch and, for a receiver, its sender. */
export interface CallTransformScope {
  /** The log tag, after `[Call]`. */
  readonly tag: string;
  /** The connection the transform belongs to (`CallTransformOptions.epoch`). */
  readonly epoch: number;
  /** The participant a RECEIVER transform opens; absent for a sender. */
  readonly receivePeer?: string;
}

/** A participant's tracks as the screen draws them. */
export interface CallRelayTile {
  userId: string;
  stream: MediaStream;
}

/** What the room asks of `CallService`: the hooks of the leg, scoped, and the screen's events. */
export interface CallRelayRoomOwner {
  createPeerConnection(): RTCPeerConnection;
  holdVideoCodec(transceiver: RTCRtpTransceiver, kind: CallMediaKind): string | undefined;
  attachSenderTransform(
    scope: CallTransformScope,
    sender: RTCRtpSender,
    kind: CallMediaKind,
    videoCodec: string | undefined,
    how: 'attached' | 'armed, no track yet'
  ): void;
  attachReceiverTransform(
    scope: CallTransformScope,
    receiver: RTCRtpReceiver,
    kind: CallMediaKind,
    videoCodec: string | undefined
  ): void;
  senderCreated(sender: RTCRtpSender, track: MediaStreamTrack): void;
  cameraRefused(track: MediaStreamTrack): void;
  /** The seat is taken; `others` = seats other users hold. */
  onJoined(others: number | null): void;
  /** A roster read counted `others` seats of other users. */
  onOthers(others: number): void;
  /** The set of participants with media changed: every tile, in the order they first appeared. */
  onTiles(tiles: CallRelayTile[]): void;
  onConnectionState(state: RTCPeerConnectionState): void;
  /** The leg cannot go on (closed already). Called once. */
  onFailed(error: Error): void;
}

const TAG = ' [cf]';

/** The relay room of one call. See the module comment. */
export class CallRelayRoom {
  private readonly leg: CallCloudflareLeg;
  private readonly streams = new Map<string, MediaStream>();
  private senderSeen = false;
  private receiverSeen = false;

  /**
   * @param self This device's user id.
   * @param epoch The connection's transform epoch (`CallService`'s counter, never reused).
   */
  constructor(
    self: string,
    readonly epoch: number,
    media: CallSfuLegMedia,
    api: CallCloudflareApi,
    private readonly owner: CallRelayRoomOwner
  ) {
    const own: CallTransformScope = { tag: TAG, epoch };
    const hooks: CallCloudflareLegHooks = {
      createPeerConnection: () => owner.createPeerConnection(),
      holdVideoCodec: (t, kind) => owner.holdVideoCodec(t, kind),
      attachSenderTransform: (s, kind, codec, how) =>
        owner.attachSenderTransform(own, s, kind, codec, how),
      attachReceiverTransform: (r, kind, peer, codec) =>
        owner.attachReceiverTransform({ ...own, receivePeer: peer }, r, kind, codec),
      senderCreated: (s, track) => owner.senderCreated(s, track),
      cameraRefused: (track) => owner.cameraRefused(track),
      onJoined: (others) => owner.onJoined(others),
      onOthers: (others) => owner.onOthers(others),
      onRemoteTrack: (peer, track) => this.trackArrived(peer, track),
      onRemoteTrackGone: (peer, track) => this.trackGone(peer, track),
      onConnectionState: (state) => owner.onConnectionState(state),
      onFailed: (error) => owner.onFailed(error),
    };
    this.leg = new CallCloudflareLeg(self, media, api, hooks);
  }

  /** The connection, or null before `open` / after the room ended. */
  get connection(): RTCPeerConnection | null {
    return this.leg.connection;
  }

  /** Makes the connection and the send-only transceivers (see {@link CallCloudflareLeg.open}). */
  open(): void {
    this.leg.open();
  }

  /** Takes the seat, pushes, pulls whoever is there. */
  join(): Promise<void> {
    return this.leg.join();
  }

  /** Reads the roster: pulls what is new, drops what left. The owner's call, never a timer. */
  syncRoster(): Promise<void> {
    return this.leg.syncRoster();
  }

  /** Gives the seat back; resolves the seats left (`0` = the room is empty), `null` if unknown. */
  async leave(): Promise<number | null> {
    appendLog(`[Call]${TAG} room leave (${this.streams.size} participant(s) with media)`);
    const others = await this.leg.leave();
    this.streams.clear();
    return others;
  }

  /**
   * The worker saw a frame of THIS connection pass through a transform on `side`. The connection is
   * proven once both sides were seen; answers whether this note completed the proof.
   */
  noteEvidence(side: 'sender' | 'receiver'): boolean {
    const was = this.proven;
    if (side === 'sender') this.senderSeen = true;
    else this.receiverSeen = true;
    return !was && this.proven;
  }

  /** A frame was decrypted on this connection (the key-mismatch notice reads it). */
  get receiverProven(): boolean {
    return this.receiverSeen;
  }

  /** A frame was encrypted AND a frame was decrypted on this connection. */
  get proven(): boolean {
    return this.senderSeen && this.receiverSeen;
  }

  private trackArrived(peer: string, track: MediaStreamTrack): void {
    let stream = this.streams.get(peer);
    if (!stream) {
      stream = new MediaStream();
      this.streams.set(peer, stream);
      appendLog(`[Call]${TAG} first media of ${peer.slice(0, 8)} (${this.streams.size} tile(s))`);
    }
    stream.addTrack(track);
    this.publish();
  }

  private trackGone(peer: string, track: MediaStreamTrack): void {
    const stream = this.streams.get(peer);
    if (!stream) {
      appendLog(`[Call]${TAG} WARN a track of ${peer.slice(0, 8)} gone, and no tile held for it`);
      return;
    }
    stream.removeTrack(track);
    if (stream.getTracks().length === 0) {
      this.streams.delete(peer);
      appendLog(`[Call]${TAG} ${peer.slice(0, 8)} has no media left - its tile goes`);
    }
    this.publish();
  }

  private publish(): void {
    this.owner.onTiles([...this.streams].map(([userId, stream]) => ({ userId, stream })));
  }
}
