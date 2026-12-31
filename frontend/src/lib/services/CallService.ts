import { playAppSound } from '$lib/utils/appSound';
import { writable, get } from 'svelte/store';
import { sendFrameFromThisTab } from '$lib/mls-client/frameFromAnyTab';
import type { EventTime } from '$lib/utils/chat/visibleNotices';
import type { CallEndTime } from '$lib/utils/chat/callSystemMessages';
import { setCallRecordOwner } from '$lib/utils/chat/callRecordOwner';
import { onConversationRetired } from '$lib/utils/chat/conversationRetiredEvents';
import { registerGroupFollower } from '$lib/utils/chat/groupFollowers';
import { untilOwnMembershipCommitSettled } from '$lib/utils/chat/ownMembershipCommit';
import type { CallFocusState } from '$lib/mobile/androidCallService';
import { resolveServiceUrl } from '$lib/utils/apiUrl';
import type { IMlsService } from '$lib/mls-client';
import type { ServerCallRing } from '$lib/mls-client/IMlsService';
import { holdLeafRefresh } from '$lib/mls-client/leafRefresh';
import { canari } from '../proto/canari.js';
import {
  callEndReasonFromWire,
  groupHangupEndsRecord,
  groupHangupStopsRing,
  encodeAppMessage,
  mkCallAnswered,
  mkCallBusy,
  mkCallHangup,
  mkCallInvite,
  asGroupCallSignal,
  type CallEndReason,
} from '../proto/codec';
import EncryptionWorker from '../workers/encryption.worker?worker';
import { appendLog } from '$lib/utils/sessionLog';
import { Log } from '$lib/utils/Log';
import { flushAppLogAtMilestone } from '$lib/utils/appLog';
import { resolveMlsPublicUrls } from '$lib/mls-client/mlsDeliveryHttp';
import { apiFetch } from '$lib/utils/apiFetch';
import { countVideoInputs } from '$lib/reels/cameraAccess';
import {
  takePendingCallAccept,
  whenNextCatchUp,
  type PendingCallAccept,
} from '$lib/stores/pendingCallAccept';
import {
  MlsSessionEndedError,
  mlsReadyClient,
  whenMlsReady,
} from '$lib/composables/session/mlsReadiness';
import { mlsGestureHost } from '$lib/mls-client/mlsGestureHost';
import {
  callSocketQuery,
  mintCallSocketTicket,
  withinDeadline,
} from '$lib/mls-client/socketTicket';
import { getTabLeadership } from '$lib/mls-client/tabLeader';
import {
  CallGroupSessionEndedError,
  CallGroupUnprovenError,
  callGroupUnreachable,
  sessionEnded,
  waitForCallGroupCurrent,
  type CallGroupWait,
  type CallGroupWaitingFor,
} from './callGroupCurrent';
import { getToken } from '$lib/stores/auth';
import { AccountSuspendedError } from '$lib/stores/authErrors';
import { currentUserId } from '$lib/stores/userState.svelte';
import {
  isAccountSuspended,
  noteSuspensionFromCloseCode,
  onAccountSuspended,
} from '$lib/stores/accountSuspension';
import {
  buildCallAudioConstraints,
  configureCallAudioSenders,
  logCallAudioTrackSettings,
} from '$lib/utils/callAudio';
import { publishCallPresence } from '$lib/utils/callPresence';
import {
  deriveCallKeys,
  deriveGroupCallKeysForRoster,
  deriveSenderKeyAt,
  keyFingerprint,
  type CallKeys,
  type CallRole,
  type EpochGroupCallKeys,
} from '$lib/utils/callKeys';
import { watchCallKeyEpoch, whenGroupMayHaveMoved } from '$lib/utils/callKeyRollover';
import {
  GROUP_CALL_VERSION,
  RoomTokenModeUnsupportedError,
  roomTokenMode,
  roomTokenSeats,
  type CallRoomMode,
} from '$lib/utils/callRoomToken';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { createCallCloudflareApi } from '$lib/utils/callCloudflareApi';
import { CallLeg, ONE_TO_ONE_LEG, peerAwayCauseOf, peerUserOf } from './callLeg';
import { CallRoomOccupancy } from './callRoomOccupancy';
import { CallRelayRoom, type CallRelayRoomOwner, type CallTransformScope } from './callRelayRoom';
import { callMediaKind, type CallTransformOptions } from '$lib/utils/callFrameAad';
import {
  CallE2eBypassedError,
  CallE2eSetupError,
  CallKeyExportError,
  CallKeyMembershipLostError,
  CallSetupAbandonedError,
  CallE2eUnsupportedError,
  CallInitiateError,
  CallRelayWithheldError,
  CallSignallingRefusedError,
  describeCallFailure,
  TURN_DISABLED_CODE,
} from '$lib/utils/callFailure';
import { cappedReconnectDelayMs } from '$lib/utils/reconnectBackoff';
import { showToast } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';
import { CALLS_ENABLED, CALLS_VIDEO_ENABLED } from '$lib/features';
import { callsAvailableAnswered } from '$lib/utils/callsAvailability';
import { isAppOnScreen, onAppScreenChange } from '$lib/utils/appForeground';
import { serverCallsMode } from '$lib/stores/appVersionCheck.svelte';
import { isBlockedWith, refusalCodeOf } from '$lib/users/blocks';
import { notificationPreferences } from '$lib/stores/notificationPreferences.svelte';
import {
  audioCodecOrder,
  buildCallReport,
  callReportEngine,
  countCandidate,
  describeAudioCodecs,
  describeCandidateCounts,
  selectedPathToLog,
  describeVideoStats,
  emptyCandidateCounts,
  iceCandidateKindOf,
  iceServerHost,
  refusedCallReport,
  relayGapIsSuspect,
  type CallReportContext,
  type MediaSnapshot,
} from '$lib/utils/callStats';
import { isAndroidTauriRuntime, isIosTauriRuntime } from '$lib/utils/appVersion';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { nextPageRingHolder, reportPageRingingCall } from './pageGatewaySocket';
import { reportCallSoundPhase, retireCallSoundHolder } from '$lib/utils/callSoundGate';
import { captureUserMedia } from '$lib/utils/audioSession';
import {
  callVideoConstraints,
  canHoldVideoToVp8,
  preferVp8,
  type CameraFacing,
} from '$lib/utils/callVideo';
import { CallVideoQualityLoop } from '$lib/utils/callVideoQuality';
import {
  CALL_VIDEO_MIME_TYPE,
  negotiatedCodecMismatch,
  negotiatedMediaCodec,
} from '$lib/utils/callVideoFrame';
import {
  buildCallMicPipeline,
  CALL_NOISE_SUPPRESSION_DEFAULT,
  CallMicSwitch,
  initialNoiseSuppressionView,
  type NoiseSuppressionView,
} from '$lib/utils/callNoiseSuppression';
import { callMicPipelineDeps } from '$lib/utils/callNoiseSuppressionAssets';
import {
  describeE2eReport,
  e2eBypassedSides,
  framesFor,
  describePacketCounts,
  inconclusiveMedia,
  readE2eEngineFacts,
  rtpPacketCounts,
  type E2eWorkerReport,
  type RtpPacketCounts,
} from '$lib/utils/callE2eReport';

/**
 * A group call the server lists as joinable in a conversation (`GET /api/calls/ongoing`): ids and
 * the kind only. Not a statement that anyone is in the room - the join's `others` count is that.
 */
export interface OngoingGroupCall {
  callId: string;
  callerId: string;
  hasVideo: boolean;
}

export type CallState = 'idle' | 'calling' | 'incoming' | 'incall' | 'ended';

/** Remote participant shown on the call UI (avatar + name). */
export interface CallParticipant {
  userId: string;
  displayName: string;
}

/** Remote participant media keyed by sender user id. */
export type RemoteStreams = Map<string, MediaStream>;

interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** What `ice-servers` answered: the servers, and the server's code when it withheld the relay (B7). */
interface FetchedIceServers {
  iceServers: RTCIceServer[];
  turnWithheldCode: string | null;
}

/** Optional hook to mirror call lifecycle events into the chat timeline. */
export interface CallChatNotifier {
  /** `at`: the invite this device sent - its `sentAt` and the server's acceptance of it. */
  onCallStarted: (groupId: string, callId: string, at: EventTime) => void | Promise<void>;
  /**
   * A call this device ended (or lost) LOCALLY. `outcome` is the typed reason it ended unanswered,
   * absent for an answered call; `starterId` is the caller, absent when it is this account. The
   * notifier hands it to the ONE call-record writer; remote hangups never come through here.
   */
  onCallEnded: (
    groupId: string,
    callId: string,
    /** The instant this device ended the call - the one its hangup frame carries as `sentAt`. */
    at: CallEndTime,
    outcome?: CallEndReason,
    starterId?: string,
    /**
     * `not-connected` only: this device's end was a FAILURE (a terminal failure, the other party's
     * seat lost, ICE failed), never a deliberate hangup - the record then says the connection could
     * not be made. A deliberate quick hangup is a neutral "not completed".
     */
    failed?: boolean
  ) => void | Promise<void>;
  /**
   * This device's hangup was meant to be sent and answered NO server time (its send failed, or the
   * server's acceptance carried none): the record's pending patch is dropped, never kept waiting.
   */
  onCallEndUnsent?: (callId: string) => void;
  /**
   * Whether the conversation row of `groupId` is retired as removed: the durable fact the retiring
   * paths write (an eviction on a server or outbound refusal, discovery's `markRemoved`, a
   * self-leave, a repair that ended for good). A call reads it FIRST: a retired row is the removal
   * whatever the MLS state says, held or dropped. False for a row that is not retired (a repair in
   * flight) and for a group no row carries; a purge deletes the row, so it is heard as a group
   * follower event instead.
   */
  isConversationRemoved?: (groupId: string) => boolean;
  /** The server accepted this device's hangup at `serverTimestamp`: patched onto the record. */
  onCallEndAnswered?: (
    groupId: string,
    callId: string,
    serverTimestamp: number
  ) => void | Promise<void>;
}

/**
 * Whether this engine can run the E2E frame transform. It is the ONLY way call media is encrypted
 * end to end, so its absence refuses the call ({@link CallE2eUnsupportedError}) - there is no
 * legacy `createEncodedStreams` path and no "transport-only" call any more.
 */
export function canUseRtpScriptTransform(): boolean {
  return typeof RTCRtpScriptTransform !== 'undefined';
}

/**
 * A transform's media as its attach line names it: the kind, and for video the codec the worker
 * frames it on (`CallTransformOptions.videoCodec`) - or that none is held, so it fails closed.
 */
function describeTransformMedia(kind: string, videoCodec: string | undefined): string {
  if (kind !== 'video') return kind;
  return videoCodec ? `video, ${videoCodec}` : 'video, no codec held - framed whole';
}

/**
 * The ICE policy of a 1:1 call: DIRECT first (host, then server-reflexive), the Cloudflare TURN
 * relay last. Decided by the user on 2026-10-16 - the production host cannot carry media (no UDP
 * out, realtime-media-feasibility section 8) and a direct path costs nothing. The trade, stated
 * once: each party can learn the other's public IP address. `'relay'` would hide it and bill every
 * call through Cloudflare.
 */
export const CALL_ICE_TRANSPORT_POLICY: RTCIceTransportPolicy = 'all';

/**
 * How many times the signalling socket is re-opened after it drops mid-call, on the shared
 * reconnect ladder CAPPED at {@link CALL_SIGNALLING_RESUME_MAX_DELAY_MS} (1, 2, 4, 4, 4... s: on a
 * network that refuses at once, attempt n starts `3 + 4 (n - 2)` s after the loss, the 15th at
 * 55 s). A BUDGET BY COUNT, never by wall time. `call-service` keeps the away seat 60 s
 * (`DEFAULT_P2P_SEAT_GRACE`) counted from when IT holds the socket dead - up to 30 s after the
 * loss on a half-open socket (`MISSED_PONGS_LIMIT`) - so the server MAY still give up first on a
 * black-holed network where every attempt runs its full timeout. Then the resume is answered
 * `call-over` and the call ends - the same outcome the budget would have reached.
 *
 * Was 5 on the UNCAPPED ladder (1, 2, 4, 8, 16 s) until the 2026-10-19 bench reading: a 14 s
 * Wi-Fi outage was only resumed by attempt 5, at +32 s, and a 90 s one was given up at +30 s.
 */
export const CALL_SIGNALLING_RESUME_ATTEMPTS = 15;

/**
 * The longest wait between two resume attempts. A call cannot wait 8 or 16 s for a network that
 * came back - the shared ladder's upper rungs are for a chat socket nobody is listening to.
 */
export const CALL_SIGNALLING_RESUME_MAX_DELAY_MS = 4_000;

/**
 * One resume attempt's deadline, for the socket to open AND the relay to answer `Joined`. Past it
 * the attempt counts as ONE failure and the next is armed. A RESOURCE bound, not a verdict: a
 * socket stuck CONNECTING on a black-holed network would otherwise hold the ladder past the seat
 * grace; a wrong value only costs one attempt of the budget, never the call by itself.
 */
export const CALL_SIGNALLING_RESUME_TIMEOUT_MS = 5_000;

/**
 * How many ICE restarts the initiator makes for ONE loss of the media path, ACROSS signalling
 * pairings (the count resets only when ICE connects again, or the peer connection is rebuilt). An
 * offer that went into a dead socket costs one: that is the price of a bound a flapping peer cannot
 * escape, now that the keepalive can break a pairing every 20-30 s. Each restart after the first is
 * triggered by ICE reporting `failed` or by a re-formed pairing finding the path still down - events,
 * not a clock.
 */
export const CALL_ICE_RESTART_ATTEMPTS = 3;

/**
 * How many times an E2E path check that could not judge some media (an m-line not negotiated yet,
 * a kind with no packet yet - `inconclusiveMedia`) re-arms itself, `E2E_REPORT_DELAY_MS` apart. A
 * BUDGET BY COUNT, never a verdict: past it the check waits for the next completed negotiation,
 * or an event that starts media (`recheckE2eOnMediaStart`). A wrong value costs a later look and a
 * withdrawn claim, never a call.
 */
export const CALL_E2E_PATH_RECHECKS = 6;

/**
 * How often a live call writes its `[CALL_REPORT]` (revival plan section 6, WP-C2). Each tick is
 * armed when the previous one has been WRITTEN, so two never overlap; a wrong value costs lines,
 * never a call.
 */
export const CALL_REPORT_INTERVAL_MS = 10_000;

/** The `engine=` field of every `[CALL_REPORT]` from this device. */
function currentEngine(): string {
  const shell = isAndroidTauriRuntime() ? 'android' : isIosTauriRuntime() ? 'ios' : null;
  return callReportEngine(typeof navigator === 'undefined' ? '' : navigator.userAgent, shell);
}

/** The suffix of an unjudged kind with packets and no frame yet: its verdict is the next check. */
const CARRIED_NO_FRAME_YET = ' carried packets, no frame yet';

/**
 * The media path of `pc` is down by EITHER of its two state machines. Both are read because they
 * disagree in the field: on the Mi 9T (Android Chromium, 2026-10-19) `connectionState` reached
 * `failed` while `iceConnectionState` stayed `disconnected`.
 */
export function mediaPathDown(pc: RTCPeerConnection): boolean {
  const ice = pc.iceConnectionState;
  const conn = pc.connectionState;
  return ice === 'disconnected' || ice === 'failed' || conn === 'disconnected' || conn === 'failed';
}

/**
 * Audio RTP packets received so far on `pc`, summed over its inbound streams - the LIVENESS
 * evidence of a media path, read twice around an outage: a count that did not grow across it is a
 * path that carried nothing, whatever its state machines still say. `null` when there is no
 * inbound audio stream to read (nothing to compare), or the read failed (logged).
 */
export async function inboundAudioPackets(pc: RTCPeerConnection): Promise<number | null> {
  try {
    const stats = await pc.getStats();
    let total = 0;
    let seen = false;
    stats.forEach((report: { type?: string; kind?: string; packetsReceived?: number }) => {
      if (
        report.type === 'inbound-rtp' &&
        report.kind === 'audio' &&
        typeof report.packetsReceived === 'number'
      ) {
        total += report.packetsReceived;
        seen = true;
      }
    });
    return seen ? total : null;
  } catch (e) {
    appendLog(`[Call] reading inbound packet counts failed: ${String(e)}`);
    return null;
  }
}

/**
 * A server-to-client frame of the signalling socket (`apps/call-service`, `SignalMessage`). `peer`
 * names the other party's seat on `PeerReady` / `PeerLeft` / `PeerAway`, and `from` the sender of a
 * relayed frame - both always sent; a 1:1 call reads neither, a group call (a mesh, WP-GC2) routes
 * every frame to its leg by them.
 */
export type SignalFrame =
  | {
      type: 'Joined';
      room_id?: string;
      resume_token?: string;
      others?: number;
      handoff?: boolean;
    }
  | { type: 'PeerReady'; initiator: boolean; resumed?: boolean; peer?: string }
  | { type: 'PeerLeft'; peer?: string }
  | { type: 'PeerAway'; peer?: string; disposition?: string }
  | { type: 'IceRestartRequest'; from?: string }
  | { type: 'MicSuspended'; suspended: boolean; from?: string }
  | { type: 'Refused'; reason: string }
  | { type: 'Offer' | 'Answer'; sdp: string; from?: string }
  | { type: 'IceCandidate'; candidate: string; from?: string };

/** One participant of a group call as the call screen draws it: a tile (WP-GC2). */
export interface GroupCallTile {
  /** The participant's user id (lowercased). */
  userId: string;
  /** Their tracks (audio + video), or null before the first arrived. */
  stream: MediaStream | null;
  /** Their OS holds their microphone, as they said over the relay (`MicSuspended`). */
  micSuspended: boolean;
  /** This leg's media path is connected. */
  connected: boolean;
}

/**
 * A session description as it travels inside an `Offer`/`Answer` frame's `sdp` string. `seq` is
 * the offer's IDENTITY: the offerer numbers each offer it sends, the answerer echoes the number of
 * the offer it answers, so an answer is matched to ITS offer and never to a later one (an answer to
 * an offer rolled back after its socket died would otherwise pair with the restart offer that
 * replaced it). It lives inside the string the relay already forwards verbatim, so `call-service`
 * is unchanged; a client older than it sends no `seq` and its answers are matched by signaling
 * state alone, as before.
 */
export type WireDescription = RTCSessionDescriptionInit & { seq?: number };

/** Serialises a local description for the relay, carrying the offer number it is or answers. */
export function wireDescription(
  desc: RTCSessionDescriptionInit | null,
  seq: number | undefined
): string {
  return JSON.stringify({ type: desc?.type, sdp: desc?.sdp, seq });
}

/**
 * Manages 1:1 calls: MLS signalling for ring/answer/hangup, a PEER-TO-PEER media path negotiated
 * through `call-service`'s two-person relay (`/api/call`, `mode: "p2p"`), MLS-derived keys for the
 * mandatory E2E frame transform, and Cloudflare TURN as the last-resort relay.
 */
/**
 * A call service read its client after it was RETIRED, or while the session holds another account
 * than the one it was built for: nothing it would send may leave as that other account. Typed at
 * the throw (`CallService.mlsService`), never told by its message.
 */
class CallServiceRetiredError extends Error {
  constructor(why: string) {
    super(`the call service is retired: ${why}`);
    this.name = 'CallServiceRetiredError';
  }
}

export class CallService {
  /**
   * THE CALL'S LEGS (WP-GC2): one peer connection, and its whole negotiation, per other participant
   * (`callLeg.ts`). A 1:1 call has ONE leg, {@link ONE_TO_ONE_LEG}; a group call has one per other
   * participant, keyed by user id, opened by its `PeerReady` and closed by its `PeerLeft`. The 1:1
   * leg built during the caller's ring (`CallLeg.awaitingPeer`) gathers candidates and negotiates
   * nothing until `PeerReady` adopts it; every end of the ring closes it at once, since it holds a
   * TURN allocation for a call nobody answered.
   */
  private legs = new Map<string, CallLeg>();
  /**
   * This call is a GROUP call - a mesh (WP-GC2). Decided ONCE per call from the server's own word,
   * the room token's `max_seats` claim (`utils/callRoomToken.ts`): the caller reads it from the
   * token `initiate` answered, a callee from its `room-token`, so the two ends cannot disagree.
   */
  private groupCall = false;
  /**
   * What the ringing invite said the call is, before its token is in hand: `group` for a
   * `group_call` signal, `direct` for a `call` one, `null` for an answer from a system surface,
   * which carries no invite - its kind is then read from the token alone.
   */
  private incomingKind: 'direct' | 'group' | null = null;
  /** This account's user id in a group call (lowercased): whose send key the worker holds. */
  private selfUserId: string | null = null;
  private signaledWs: WebSocket | null = null;
  /** ICE servers fetched for this call before ringing, so a missing TURN key fails the call early. */
  private iceServers: RTCIceServer[] | null = null;
  /**
   * The server's code when it withheld the TURN relay for this call (`ice-servers` answered STUN
   * only, B7), else null. Kept so a call that then NEVER connects says why - see
   * {@link neverConnectedCause}.
   */
  private turnWithheldCode: string | null = null;
  /**
   * The ring window's timer, on either side. Its LENGTH is never this file's: it is the
   * `ringTimeoutMs` chat-delivery returned to the caller, relayed to the callee in the invite. A
   * wrong timer only stops a ring early or late; whether a callee may still answer is decided by
   * the server's own deadline (`room-token` answers 410), which no timer here can overrule.
   */
  private ringTimer: number | null = null;
  /** The invite reached the group, so an unanswered end IS a missed call (F7). */
  private inviteSent = false;
  /**
   * The relay paired this device with another party at least once (any leg's `PeerReady`): the
   * ring is over whatever the media then does.
   */
  private peerArrived = false;
  /**
   * The caller's ring window is open: the invite left and its timer is armed ({@link armRingTimer}).
   * One of the three facts {@link syncRingingOut} reads; cleared when the call ends.
   */
  private ringWindowOpen = false;
  /** `performance.now()` at the user's tap (call or answer): the origin of `dur_ms`. */
  private tapAt: number | null = null;
  /**
   * Epoch ms of the NATIVE tap that answered this call on a system surface (the intent's
   * `acceptedAt`), or `null` for an answer in the page. The origin of the `[CallAccept] timing:`
   * lines that say where an answer from the ring spends its time.
   */
  private nativeTapAt: number | null = null;
  /** The join's wait for the call's own group ({@link waitForCallGroupCurrent}), while it runs. */
  private callGroupWait: CallGroupWait | null = null;
  /**
   * Hangup notices held behind their group's proof after their call ended here ({@link endCall}),
   * by call id: each leaves at the proof, or is dropped by {@link dropHeldHangup}. `caller` and
   * `group` say whose hangup ends that call for everyone.
   */
  private readonly heldHangups = new Map<
    string,
    { wait: CallGroupWait; caller: string | null; group: boolean }
  >();
  /**
   * Every call this service ended, for the session (`endCall`): an invite of one still queued
   * behind its hangup - the ghost ring of an answer from the ring hung up during the wait - is
   * never admitted again. Call ids are unique per call, so the set needs no clock.
   */
  private readonly endedCallIds = new Set<string>();
  /** The call screen shapes already timed for this call ({@link noteCallScreenShown}). */
  private screenShapesTimed = new Set<string>();
  /**
   * `performance.now()` when the ring started: on the caller once the ring LEFT (the server's
   * fan-out answered, then the invite - the setup before it is the app's time, not the human's), on
   * the callee its page starting to ring (an answer from a system surface rings the page only as long as the join takes;
   * the native ring before it is not seen here).
   */
  private ringStartAt: number | null = null;
  /** `performance.now()` at the answer: the callee's tap, or the caller's first `PeerReady`. */
  private answeredAt: number | null = null;
  /**
   * The report's `ring_ms` (ring start to the answer) and `connect_ms` (the answer to the first
   * E2E proof). ONE `setup_ms` from the tap held both, so a person taking 40 s to answer read as a
   * 40 s setup (owner, 2026-10-31). `ring_ms` is a human; `connect_ms` is the app.
   */
  private ringMs: number | null = null;
  private connectMs: number | null = null;
  /**
   * Which call setup is the live one: bumped when `startCall`/`acceptCall` begins and at every
   * `cleanup`, so a setup step resuming after its call ended can tell (`assertSetupLive`).
   */
  private callSetupSeq = 0;
  /** Settles the pending `ensureWorkerKeyReady` wait, if any (`cleanup` calls it). */
  private abandonWorkerKeyWait: (() => void) | null = null;
  /**
   * The relay's token for THIS device's seat (`Joined.resume_token`): what lets a new socket take
   * the seat back after the old one dropped. Replaced by every `Joined`.
   */
  private resumeToken: string | null = null;
  /**
   * The last `Joined` was a HAND-OFF: the replica holding this seat is leaving and is about to close
   * the socket, and the seat travels in `resumeToken` to the replica that replaces it. The first
   * resume attempt then runs at once, not after the ladder's first rung.
   */
  private handedOff = false;
  /**
   * This device answered a group call, was told `others: 0`, and the server still holds the call
   * joinable: the caller is on its way back (a hand-off), so the call waits for a pairing instead of
   * ending. Ends on the caller's own hangup or on the relay's statement that the room is empty.
   */
  private waitsForCaller = false;
  /**
   * Who else holds a seat in this call's room, as the relay's frames say it - never as this
   * device's legs say it (a leg that failed is not a participant gone). A group call's answer into
   * an empty room and its `roomEmpty` hangup are read from it.
   */
  private readonly room = new CallRoomOccupancy(() => this.publishWaitingForCaller());
  /**
   * How this call's media travels, as its room token says (`roomTokenMode`): `p2p` until a token
   * said otherwise. `cloudflare` = ONE connection to the relay, no call socket ({@link relay}).
   */
  private roomMode: CallRoomMode = 'p2p';
  /**
   * The Cloudflare relay's room of this call (WP-GC4 client), or null: set once the seat is being
   * taken, cleared by `cleanup`. A call through it has NO legs - its tiles, its E2E evidence and
   * its seat count are the room's.
   */
  private relay: CallRelayRoom | null = null;
  /** The signalling socket dropped after the room was joined and has not been resumed yet. */
  private signallingLost = false;
  /** Resume attempts since the loss; reset when a resume is joined. See the attempt budget. */
  private resumeAttempts = 0;
  private resumeTimer: number | null = null;
  private resumeInFlight = false;
  /*
   * Per leg (`CallLeg`): the state of perfect negotiation (W3C WebRTC 10.5 - `polite` yields on a
   * collision: the callee, or a group's newcomer, as `PeerReady { initiator: false }` says); the
   * pairing epochs (`pairEpoch` is bumped every time the leg's signalling PAIR breaks - this socket
   * lost, `PeerAway` - or re-forms, `PeerReady`; a restart offer or request belongs to the pairing it
   * was sent in, so one sent in an earlier pairing never blocks a new one); the ICE restart budget;
   * the inbound packet counts read around an outage (`packetsAtLoss`, and `packetsAtRestart` -
   * packets counted ABOVE it later prove the restart worked even if ICE never left `connected`);
   * and the offer numbers (see {@link WireDescription}).
   */
  /** The call whose queued steps were last dropped as stale - logged once per call. */
  private staleStepsOfCall: string | null = null;
  /**
   * EVERY negotiation step runs here, one at a time, in order: the relay's frames AND this side's
   * own offers (`negotiationneeded`, an ICE restart). An offer made beside the frame chain could be
   * rolled back or replaced while an answer frame was half applied - the race the async fake of
   * `CallService.p2p.test.ts` reproduces.
   */
  private signalQueue: Promise<void> = Promise.resolve();
  private localStream: MediaStream | null = null;
  /**
   * The microphone sender's track, raw or through RNNoise (`utils/callNoiseSuppression.ts`), and
   * the user's per-call switch. One per call: built with the microphone, closed by `cleanup`.
   */
  private micSwitch: CallMicSwitch | null = null;
  private encryptionWorker: Worker | null = null;
  private workerKeyReady: Promise<void> | null = null;
  /**
   * The worker ANSWERED `keyReady` for this call's key. Read synchronously by
   * `attachSenderTransform` / `attachReceiverTransform`, which may not await anything: Chromium
   * short-circuits a transform assigned one task after its sender or transceiver was created
   * (CALL-E2E-BYPASS-MI9T), so the key is in the worker BEFORE the first track is added.
   */
  private workerKeyApplied = false;
  /**
   * Which peer connection a transform belongs to, passed in its options and echoed by the worker
   * (`inPath`, `framesInBy`): each leg's peer connection takes the next value (`CallLeg.epoch`).
   * Incremented by every `initPeerConnection` and NEVER reset, so a rebuilt peer connection, another
   * leg, or a late message from the previous call's worker can never lend its evidence to this one.
   *
   * The evidence itself is PER LEG (`CallLeg`): which sides of its peer connection were seen in the
   * worker, its pending path check and the triggers it covers, its re-check budget (a BUDGET BY
   * COUNT: run out, the leg's claim is withdrawn and the check waits for an event that starts media
   * - `recheckE2eOnMediaStart`), the packet counts its previous check read (the PROOF a bypass is
   * judged against, `checkE2eInPath`), and whether its claim was WITHDRAWN (only an answered,
   * conclusive path check brings it back).
   */
  private transformEpoch = 0;
  /** The worker missed its last report request: the ERROR was logged once, until it answers again. */
  private e2eWorkerSilent = false;
  /**
   * Whether a path check (`scheduleE2ePathCheck`) RAN in this call - media had its delay to flow.
   * The end report judges a side with no frame only when this is true (`diagnoseE2eReport`).
   */
  private e2eReportFired = false;
  /** This call's media keys, one per direction (`utils/callKeys.ts`); raw bytes, for the worker. */
  private callKeys: CallKeys | null = null;
  /**
   * A GROUP call's media keys (WP-GC1): this device's send key and one receive key per other
   * participant, derived over the conversation's members (`deriveGroupCallKeys`). Exactly one of
   * {@link callKeys} and this is set in a keyed call.
   */
  private groupKeys: EpochGroupCallKeys | null = null;
  /** Ends the loop that rolls the group keys on an epoch move (`startKeyEpochWatch`); null outside one. */
  private keyEpochWatch: AbortController | null = null;
  /**
   * Lives from the start of a group call's key setup to its cleanup: the subscriptions that learn
   * this device left the call's group ({@link watchGroupRemoval}). Separate from the key watch so a
   * removal during the setup, before the watch exists, is heard too.
   */
  private groupRemovalWatch: AbortController | null = null;
  /** The next `rollGroupKeys` command's id: its `keysRolled` / `keyError` echo it (`rollId`). */
  private nextRollId = 1;
  /**
   * The send key is withdrawn from the worker because a rollover failed (`holdSending`): nothing is
   * sealed until a roll succeeds. Reset by the next roll, and by `cleanup`.
   */
  private sendHeld = false;
  /** Whether the current withdrawal came from a FAILED roll (said at ERROR, toasted once). */
  private sendHeldReported = false;
  /**
   * The `getEpoch` reading the watch last found DISAGREEING with the held keys while one export
   * proved they were current (a lagging cache, `rollGroupKeys`): said once per distinct reading, not
   * once per wake. Reset by `cleanup`.
   */
  private laggingEpochReading: number | null = null;
  /**
   * The cause of the hold already said at ERROR (`holdSending`) and how many wakes since were
   * refused for the same reason: a refusal that repeats (a digest mismatch is deterministic) is said
   * once per distinct cause, like the toast, never once per group frame. Reset by a roll that lands
   * and by `cleanup`, which say the count.
   */
  private holdCause: string | null = null;
  private holdRepeats = 0;
  /** Settled by the next rollover (or by the call's end): what a late participant's key waits on. */
  private rollWaits = new Set<{ resolve: () => void; reject: (e: unknown) => void }>();
  /** Settles the receive-key waits of late participants (`ensureReceiveKey`); `cleanup` calls each. */
  private receiveKeyWaits = new Set<() => void>();
  /** The key-mismatch notice (`onUndecryptable`) was shown in this call: once per call. */
  private keyMismatchShown = false;

  /** The call this device rings, joins or runs - read and written through {@link currentCallId}. */
  private _currentCallId: string | null = null;
  /** The call this device rings, joins or runs, or null. */
  public get currentCallId(): string | null {
    return this._currentCallId;
  }
  /**
   * Every write re-judges the call this page rings ({@link syncPageRingingCall}), so the native side
   * hears of the call whichever of the two - the id or the state - moves last.
   */
  public set currentCallId(next: string | null) {
    this._currentCallId = next;
    this.syncPageRingingCall();
  }
  public currentGroupId: string | null = null;
  /** Room access token issued by chat-delivery-service, sent in the SFU Join message. */
  private currentRoomToken: string | null = null;
  /** User id of the peer who rang (incoming); used for avatar when no conversation is selected. */
  public incomingCallerId: string | null = null;
  /** The ringing invite asked for VIDEO (`CallMsg.hasVideo === true`): accepting opens the camera. */
  public incomingHasVideo = false;

  private callHasVideo = false;
  /**
   * Whether this call carries VIDEO: set with the microphone (before `localStreamStore` publishes it,
   * so a reader woken by the stream sees it already), and true once the camera joined mid-call.
   */
  public get hasVideo(): boolean {
    return this.callHasVideo;
  }
  /** Unsubscribes the on-screen listener installed during a call (`onAppScreenChange`); cleanup calls it. */
  private backgroundUnsubscribe: (() => void) | null = null;
  /** True while the camera was auto-paused because the tab/app went to the background. */
  private videoPausedByBackground = false;
  /**
   * When the OS took the microphone (`performance.now()`, monotonic: a wall clock moved by the
   * network time while the phone was locked would misstate the duration), while it holds it;
   * `null` otherwise.
   */
  private micSuspendedSince: number | null = null;
  /**
   * When Android took the call's AUDIO FOCUS (`performance.now()`), while it is gone; `null`
   * otherwise. A cellular call ringing in takes it: the microphone is HELD (its track disabled) until
   * the focus comes back, then the member's own mute state ({@link isMuted}) is given back - never a
   * hang-up (D056, decided by the lead on 2026-11-12). A second source of {@link localMicSuspended},
   * beside {@link micSuspendedSince}; neither clears the other ({@link micHeldBySystem}).
   */
  private focusLostSince: number | null = null;
  /** Asks Android for the focus again ({@link setAudioFocusAsker}); `null` with no session. */
  private audioFocusAsker: ((why: string) => void) | null = null;
  /** Removes the listeners {@link watchSystemMicrophone} put on the capture track. */
  private micWatchCleanup: (() => void) | null = null;
  /*
   * Each leg's `cameraTransceiver` is the transceiver the camera SENDS on in its peer connection:
   * the `addTrack` one of a call that started with video, or the FRESH one `toggleVideo` made. Kept
   * across camera off/on and switches - its sender keeps its E2E transform, and `replaceTrack` only
   * changes the capture (measured fed in the rig, rows `video-switch` and `video-off-on`). Null
   * before a camera ever went on in that peer connection. Its `videoQuality` is that camera sender's
   * quality ladder (`utils/callVideoQuality.ts`).
   */
  /** A camera operation (on, off, switch) is running; another tap is dropped, except OFF (`offPending`). */
  private cameraBusy = false;
  /**
   * An OFF asked while an on or a switch was in flight: applied when that operation ends, so the
   * last word is OFF whatever the order the two finished in (off always wins).
   */
  private offPending = false;
  /** Where the running camera operation leads: `on` (on, switch) or `off`. */
  private cameraOpTarget: 'on' | 'off' = 'off';
  /** The worker's `videoCodecUnexpected` was logged in this call: one ERROR line, not one per post. */
  private videoCodecUnexpectedLogged = false;
  /** The codec each VIDEO sender and receiver's transform was told (`undefined` = none held). */
  private videoTransformCodecs = new WeakMap<RTCRtpSender | RTCRtpReceiver, string | undefined>();
  /** A negotiated video codec that differs from its transform's was reported in this call. */
  private negotiatedCodecMismatchLogged = false;

  public callState = writable<CallState>('idle');
  /**
   * THE CALLER HEARS IT RING (owner, 2026-10-31): `true` from the moment the invite has left and the
   * ring window opened, until the callee answers (the relay pairs the two), declines, is busy, the
   * caller cancels, the window closes unanswered or the setup fails - every one of them a STATE
   * TRANSITION, each written by {@link syncRingingOut} with its reason. `CallOverlay` plays the
   * ringback (`utils/callRingback.ts`) exactly while it is `true`; it has no timer of its own.
   * Never `true` on the callee: only the `calling` side opens a ring window.
   */
  public ringingOut = writable<boolean>(false);
  /**
   * This device answered a group call into an empty room the server still holds, and waits for its
   * caller ({@link waitsForCaller}): the call screen says so, so the way out (hang up) is obvious
   * when the caller never comes. DERIVED, never kept in step by hand: {@link waitsForCaller} AND the
   * room still reads empty ({@link publishWaitingForCaller}), so it drops the moment anyone arrives.
   */
  public waitingForCaller = writable<boolean>(false);
  /**
   * THE UI's "Reconnexion..." flag (`m.call_reconnecting()`): `true` while a call that had
   * connected is getting its connection back - this device's signalling is being resumed, the
   * other party's is (`PeerAway`), or the media path is down and being restarted. A network blip
   * no longer ends the call; this is what the screen shows instead. Always `false` outside a call,
   * and while a call has not connected yet (that is `calling`, not reconnecting).
   */
  public reconnecting = writable<boolean>(false);
  /**
   * What a call answered on the ring waits for while it connects ({@link waitForCallGroupCurrent}):
   * the network, or the conversation catching up - said on the call screen. `null` otherwise.
   */
  public connectingWaitsFor = writable<CallGroupWaitingFor | null>(null);
  /**
   * THE UI's "<name> a perdu la connexion..." flag (`m.call_peer_lost()`): `true` while the other
   * party of a 1:1 call is AWAY (`PeerAway`: the relay saw its signalling socket die and holds its
   * seat for a resume) BEFORE this call's media ever connected. {@link reconnecting} is the
   * connected call's word; before the first connection the screen said a silent "Connexion..." for
   * as long as the other side was gone (27 s, Android 1.7.2, 2026-11-22). Never set in a group
   * call, whose tiles name each participant's own state.
   */
  public peerLost = writable<boolean>(false);
  /**
   * THE EVIDENCE behind the screen's "end-to-end encrypted": `true` once this call's worker has
   * encrypted one frame AND decrypted one, both posted from inside the transforms. Never set from a
   * transform being ATTACHED - on Chromium an attached transform could be short-circuited and see
   * nothing while the screen said encrypted (CALL-E2E-BYPASS-MI9T, 2026-10-20). `false` outside a call.
   */
  public e2eProven = writable<boolean>(false);
  /** @deprecated Use remoteStreams for multi-party; kept for single-remote fallback. */
  public remoteStream = writable<MediaStream | null>(null);
  public remoteStreams = writable<RemoteStreams>(new Map());
  public localStreamStore = writable<MediaStream | null>(null);
  public isMuted = writable<boolean>(false);
  /**
   * The microphone's noise suppression for THIS call: the user's switch (OFF at every call, owner
   * 2026-11-01, `CALL_NOISE_SUPPRESSION_DEFAULT`) and what the sender carries - `unavailable` when
   * the pipeline could not be built on this engine, and the call screen then offers no switch.
   */
  public noiseSuppression = writable<NoiseSuppressionView>(initialNoiseSuppressionView());
  /**
   * THIS device's operating system holds the microphone: the capture track is `muted`, which no
   * button here set (that is {@link isMuted}). The other party hears nothing meanwhile. Measured on
   * the iPhone, locked or in the background (CALL-IOS-MIC-HIDDEN, 2026-10-20). `false` outside a call.
   */
  public localMicSuspended = writable<boolean>(false);
  /**
   * Android's audio focus is held for a loss (D056, {@link onAudioFocus}): the microphone is silent
   * whatever {@link isMuted} says. The ongoing notification shows the call muted meanwhile.
   */
  public audioFocusHeld = writable<boolean>(false);
  /**
   * The OTHER party's operating system holds ITS microphone, as it said over the relay
   * (`MicSuspended`). Cleared when the other party goes away (`PeerAway`: no fresh evidence) and
   * rebuilt at every pairing from the sender's own truth (see {@link announceMicOnPairing}), never
   * inferred from silence. `false` outside a call.
   */
  public peerMicSuspended = writable<boolean>(false);
  public isVideoOff = writable<boolean>(true);
  /**
   * THIS side's picture is sent reduced: the quality ladder stands at or below
   * `CALL_VIDEO_REDUCED_FROM_RUNG` because the link or the CPU could not carry more. The screen
   * says so while the camera is on. `false` outside a call and while no ladder runs.
   */
  public videoSendReduced = writable<boolean>(false);
  /** Which camera is sending (`user` = the screen side, mirrored in the self view). */
  public cameraFacing = writable<CameraFacing>('user');
  /** The device has more than one camera, so the switch is offered (read once the camera is open). */
  public canSwitchCamera = writable<boolean>(false);
  /**
   * When the media path FIRST reached `connected` (epoch ms), or null before. The call UI derives its
   * timer from this one timestamp (`utils/callClock.ts`) rather than counting ticks, so a frozen
   * background tab or a throttled WebView reads the right duration the moment it paints again, and
   * a transient `disconnected` -> `connected` does not restart it. `incall` is not the moment: the
   * callee enters `incall` at the tap, seconds before any media flows.
   */
  public connectedAt = writable<number | null>(null);
  /** This call is a GROUP call (WP-GC2): the screen draws a tile per participant. */
  public isGroupCall = writable<boolean>(false);
  /** A group call's participants, one tile per leg, in the order they joined. Empty in a 1:1 call. */
  public groupTiles = writable<GroupCallTile[]>([]);
  /**
   * A group call's voice: ONE stream holding every leg's live audio track, for the call's ONE audio
   * sink (`CallOverlay`), which plays all of them. `null` in a 1:1 call, whose sink plays
   * {@link remoteStreams}' one stream as before.
   */
  public remoteAudioMix = writable<MediaStream | null>(null);
  /** When the call reached `ended` (epoch ms): the summary shows a duration that no longer runs. */
  public endedAt = writable<number | null>(null);

  private chatNotifier: CallChatNotifier | null = null;

  /** Releases the leaf-refresh hold this service took on its call's group, when it holds one. */
  private releaseLeafRefreshHold: (() => void) | null = null;
  /** The group {@link releaseLeafRefreshHold} is for. */
  private leafRefreshHeldGroup: string | null = null;

  /** This instance's name in the native ring's facts (`page_ring.rs`) and in `callSoundGate`. */
  private readonly pageRingHolder = nextPageRingHolder('call-service');
  /** The call last told to the native side as ringing in this page, or null. */
  private pageRingingCall: string | null = null;
  /**
   * Whether this instance tells the native side the call it rings: in Tauri, until it is retired
   * ({@link retireFromPageRing}). Set in the constructor, so the field initializers that run before
   * it (`_currentCallId`) report nothing.
   */
  private reportsPageRinging = false;
  /** Ends the `callState` subscription that feeds {@link syncPageRingingCall}. */
  private pageRingUnsubscribe: (() => void) | null = null;

  /** The session's client, read at each use: a login may replace it after this service was built. */
  private readonly mlsSource: () => IMlsService;
  /** The session's signed-in account, read at each use; `null` when the service is not bound. */
  private readonly sessionAccount: (() => string | null) | null;
  /** The account this service serves: the session's at construction, or its first one after. */
  private boundAccount: string | null;
  /** Set by {@link retire}: nothing is read or sent through this service any more. */
  private retired = false;

  /**
   * The account this service is bound to, or `null` while it has served none yet. The session reads
   * it to tell a service of the account that signed out from the one that signed in
   * (`useChatSession.ensureCallService`).
   */
  public servedAccount(): string | null {
    return this.boundAccount;
  }

  /**
   * The session's CURRENT client ({@link mlsSource}) - ONLY while the session holds the account
   * this service was built for, and until it is retired.
   *
   * @throws {CallServiceRetiredError} once retired, or while another account holds the session: a
   *   hangup or a key derivation of account A's call must never leave as account B.
   */
  private get mlsService(): IMlsService {
    if (this.retired) throw new CallServiceRetiredError('a newer service holds the session');
    if (this.sessionAccount) {
      const now = this.sessionAccount();
      if (this.boundAccount === null) this.boundAccount = now;
      else if (now !== this.boundAccount) {
        throw new CallServiceRetiredError('the session holds another account');
      }
    }
    return this.mlsSource();
  }

  /**
   * @param mls the session's client, or a getter of it - the session passes its holder's, so an
   *   answer given before a login replaced the client joins on the live one.
   * @param account the session's signed-in account: the client is read only while it is the one
   *   this service was built for. Left out, the service is bound to no account (a test's client).
   */
  constructor(mls: IMlsService | (() => IMlsService), account?: () => string | null) {
    this.mlsSource = typeof mls === 'function' ? mls : () => mls;
    // A SUSPENSION ENDS THE CALL AT ONCE: the signalling socket was upgraded before the account was
    // suspended and the edge does not ask again, so this service closes it itself, with no hangup
    // notice and no record (nothing is sent in the name of an account that is refused everywhere).
    // The peer learns it from the relay's `PeerLeft`. Unregistered by `retire`.
    this.suspensionUnsubscribe = onAccountSuspended(() => this.endForSuspension());
    this.sessionAccount = account ?? null;
    this.boundAccount = account?.() ?? null;
    // NO LEAF REFRESH IN A GROUP WHILE ONE OF ITS CALLS RINGS, IS SET UP OR RUNS. Each end derives
    // the media keys from the group's CURRENT epoch (`setupEncryption`), the caller before the
    // ring and the callee after the answer: a refresh in between - a read receipt sent while it
    // rings is enough - gives the two ends different keys. Held from leaving `idle` until the
    // call is over (`idle` or `ended`); a commit a person asked for is not delayed by it.
    this.callState.subscribe((state) => this.syncLeafRefreshHold(state));
    // A CALL HOLDS THE APP'S SOUND from ringing (out or in) to its end (`callSoundGate`), and the
    // ringback stops on ANY move out of `calling` - the second line is the backstop of the explicit
    // stops, which name their reason first.
    this.callState.subscribe((state) => {
      reportCallSoundPhase(this.pageRingHolder, state);
      this.syncRingingOut(`state=${state}`);
    });
    // THE CALL THIS PAGE RINGS, told to the native side (`page_ring.rs`): the iPhone's handover ends
    // an unanswered CallKit ring only when the page rings THAT call. Holding the socket does not
    // say it: the invite of a call rung at the PIN gate was skipped, and the socket the unlock then
    // opens rings nothing (calls-answer-from-ring.md, "The handover ends an unanswered ring only when the page rings
    // that call").
    if (isTauriRuntime()) {
      this.reportsPageRinging = true;
      this.pageRingUnsubscribe = this.callState.subscribe(() => this.syncPageRingingCall());
    }
  }

  /**
   * Tells the native side the call this page rings - the one it is `incoming` on - on every change,
   * never on a repeat. Run on every move of the state AND every write of {@link currentCallId}, so it
   * holds whatever order the two are written in.
   */
  private syncPageRingingCall(): void {
    if (!this.reportsPageRinging) return;
    const ringing = get(this.callState) === 'incoming' ? this._currentCallId : null;
    if (ringing === this.pageRingingCall) return;
    this.pageRingingCall = ringing;
    reportPageRingingCall(this.pageRingHolder, ringing);
  }

  /**
   * Retires this instance from the native ring's facts: withdraws the call it said it rings, and
   * says nothing more. Called when the instance is REPLACED (an account switch builds a new one,
   * `useChatSession.initServices`) - a replaced service left `incoming` would otherwise keep a
   * holder nobody withdraws until the next page load.
   */
  public retireFromPageRing(): void {
    // The app's sound gate too (on every platform, hence before the Tauri-only return): a replaced
    // service left in a call would otherwise hold the app's sound until the next page load.
    retireCallSoundHolder(this.pageRingHolder);
    if (!this.reportsPageRinging) return;
    this.reportsPageRinging = false;
    this.pageRingUnsubscribe?.();
    this.pageRingUnsubscribe = null;
    if (this.pageRingingCall !== null) {
      this.pageRingingCall = null;
      reportPageRingingCall(this.pageRingHolder, null);
    }
  }

  /**
   * RETIRES this instance: the session replaced it (an account switch, a new client). Its call,
   * if any, ends LOCALLY - the screen closes, nothing is sent, no record is written - because every
   * send would leave through the session's client, which may now be another account's
   * ({@link mlsService} throws from here on). Hangup notices held behind a group wait are dropped
   * with their waits. Then it leaves the native ring's facts ({@link retireFromPageRing}).
   * Idempotent.
   */
  public retire(why: string): void {
    if (this.retired) return;
    this.retired = true;
    this.suspensionUnsubscribe?.();
    this.suspensionUnsubscribe = null;
    const state = get(this.callState);
    if (state !== 'idle') {
      appendLog(
        `[Call] WARN call=${this.currentCallId} ended locally (state=${state}) - its service is retired: ${why}`
      );
    }
    for (const [callId, held] of this.heldHangups) {
      appendLog(`[Call] WARN hangup notice of ${callId} dropped - its service is retired`);
      held.wait.stop();
    }
    this.heldHangups.clear();
    if (state !== 'idle') this.cleanup();
    this.retireFromPageRing();
  }

  /** The registration of {@link endForSuspension}, dropped when this instance retires. */
  private suspensionUnsubscribe: (() => void) | null = null;

  /** Ends any call locally the moment the account is known suspended (see the constructor). */
  private endForSuspension(): void {
    const state = get(this.callState);
    appendLog(`[Call] the account is suspended - call ended locally (state=${state})`);
    if (state === 'idle') return;
    this.endCall(false, undefined, false, false, false);
  }

  /** Takes, moves or releases the leaf-refresh hold to follow the call's state and group. */
  private syncLeafRefreshHold(state: CallState): void {
    const groupId = state === 'idle' || state === 'ended' ? null : this.currentGroupId;
    if (groupId === this.leafRefreshHeldGroup) return;
    this.releaseLeafRefreshHold?.();
    this.releaseLeafRefreshHold = groupId ? holdLeafRefresh(groupId, 'call') : null;
    this.leafRefreshHeldGroup = groupId;
  }

  /** Registers callbacks that insert call system messages into the chat timeline. */
  public setChatNotifier(notifier: CallChatNotifier | null): void {
    this.chatNotifier = notifier;
    // The record of a 1:1 call this device is IN is written by this device, from its own facts:
    // the signal path defers to it (`handleCallSignalForChat`), whatever arrives first.
    setCallRecordOwner(notifier ? (callId) => this.ownsCallRecord(callId) : null);
  }

  /**
   * Whether this device writes the record of `callId` itself: it is in that 1:1 call now - answered
   * here (`incall`), or a caller whose callee reached the room. Read synchronously by the signal
   * path BEFORE this service handles the same frame, so the answer is the state the frame met.
   */
  private ownsCallRecord(callId: string): boolean {
    if (this.groupCall || this.currentCallId !== callId) return false;
    const state = get(this.callState);
    return state === 'incall' || (state === 'calling' && this.peerArrived);
  }

  /**
   * Handles an incoming MLS `CallMsg` for a specific group conversation.
   * Ignores invites from the same user (other device) and dismisses sibling rings on `answered`.
   *
   * Hangups and `answered` frames are handled synchronously; an invite rings only after the
   * block check of {@link admitInvite}, so the returned promise settles once that is decided.
   *
   * `group`: the signal came as a GROUP call's (`group_call`, WP-GC2). One member's decline, busy
   * answer or hangup does not end a group call (WP-C11, decided 2026-11-13): only the caller's
   * unanswered end stops a ring, and the call ends here when the last other participant has left
   * the room ({@link closeLeg}).
   */
  public async handleCallSignal(
    senderId: string,
    groupId: string,
    callMsg: canari.ICallMsg,
    currentUserId: string,
    currentDeviceId: string,
    group: boolean = false
  ): Promise<void> {
    if (!callMsg?.callId) return;

    // Calls are held off (see CALLS_ENABLED). This device no longer initiates, but a peer still
    // running an older build does, and its invite arrives here as an ordinary MLS frame - so the
    // guard belongs at the signal, not at the button. Logged rather than dropped in silence: this
    // line is the only evidence that legacy callers are still out there, and it is what tells a
    // later reader whether the server also needs to refuse the ring.
    if (!CALLS_ENABLED) {
      appendLog(
        `[Call] calls disabled - ignoring signal from ${senderId} in ${groupId} call=${callMsg.callId}`
      );
      return;
    }

    appendLog(
      `[Call] ${group ? 'group call ' : ''}signal from ${senderId} in ${groupId} call=${callMsg.callId}`
    );

    const senderNorm = senderId.toLowerCase();
    const userNorm = currentUserId.toLowerCase();
    const signalDeviceId = (callMsg.deviceId ?? '').trim();

    if (callMsg.hangup) {
      // The call's own end, from another device: a notice of ours still held for it says nothing
      // more to anyone.
      if (signalDeviceId !== currentDeviceId) this.dropHeldHangupOnEnd(senderNorm, callMsg);
      if (this.currentCallId === callMsg.callId) {
        if (group) {
          this.onGroupHangup(senderNorm, callMsg);
          return;
        }
        // Remote origin. A device that was IN the 1:1 call writes its record from its own facts
        // (`endCall`); otherwise `handleCallSignalForChat` writes it from the same frame.
        this.endCall(false, callEndReasonFromWire(callMsg.endReason), true);
      }
      return;
    }

    if (callMsg.busy && group) {
      // A member busy elsewhere is one member: the others are still rung (WP-C11).
      appendLog(
        `[Call] busy answer from ${senderId} in group call ${callMsg.callId} - the ring goes on`
      );
      return;
    }

    if (callMsg.busy) {
      // The callee's device is in another call: only the caller's device, still ringing THIS call,
      // acts on it. Our own other devices (a sibling of the caller, or a busy sibling of the callee
      // answering for itself) have nothing to end.
      if (
        senderNorm !== userNorm &&
        callMsg.callId === this.currentCallId &&
        get(this.callState) === 'calling' &&
        !this.peerArrived
      ) {
        appendLog(`[Call] ${senderId} is busy - ending call ${callMsg.callId} at once`);
        showToast(m.call_busy(), 'info');
        this.endCall(true, 'busy');
      } else {
        appendLog(
          `[Call] busy answer for ${callMsg.callId} ignored (state=${get(this.callState)})`
        );
      }
      return;
    }

    if (callMsg.answered) {
      if (
        callMsg.callId === this.currentCallId &&
        signalDeviceId &&
        signalDeviceId !== currentDeviceId &&
        senderNorm === userNorm &&
        get(this.callState) === 'incoming'
      ) {
        appendLog('[Call] picked up on another device - stopping ring');
        this.dismissIncomingCall();
      }
      return;
    }

    if (callMsg.offerSdp === 'START' || (callMsg.callId && !this.currentCallId)) {
      if (senderNorm === userNorm) {
        appendLog('[Call] ignoring invite from own account on another device');
        return;
      }
      // A CALL THIS DEVICE ALREADY ENDED never rings again: its invite still queued behind the
      // answer (an answer from the ring, hung up while the group caught up) is history.
      if (this.endedCallIds.has(callMsg.callId)) {
        appendLog(`[Call] invite ${callMsg.callId} not rung - this device already ended that call`);
        return;
      }
      // The server's kill switch (`calls_mode`, B12): with calls closed the server refuses every
      // call request, so an invite that reaches us anyway (a caller on an older client, or one
      // that skipped the server) must not ring a call this estate does not allow.
      if (!(await callsAvailableAnswered())) {
        appendLog(
          `[Call] invite ${callMsg.callId} in ${groupId} not rung - calls are off on the server (mode=${serverCallsMode()})`
        );
        return;
      }
      // The conversation's call permission: the server already withheld the ring push, and the
      // in-app invite is the half it cannot read. The missed-call line is `handleCallSignalForChat`'s
      // to write, from the same predicate, so the timeline has one writer. NEVER AWAITED: a ring does
      // not wait on the network (missing a call is worse than an unwanted ring), so it reads the set in
      // memory - the server's answer, else the device copy of the last one, else the default (rings).
      if (!notificationPreferences.callsAllowed(groupId)) {
        appendLog(
          `[Call] invite ${callMsg.callId} in ${groupId} not rung - calls are not allowed in this conversation`
        );
        return;
      }
      // An invite with no window comes from a build before the ring window existed: it would
      // ring here for as long as nobody touched it. Calls are dev-only, so it is refused, named.
      const ringTimeoutMs = callMsg.ringTimeoutMs ?? 0;
      if (ringTimeoutMs <= 0) {
        appendLog(
          `[Call] WARN invite ${callMsg.callId} carries no ring window - an older build, not rung`
        );
        return;
      }

      if (!(await this.admitInvite(senderNorm, callMsg.callId))) return;

      // Only an ADMITTED invite (permission, ring window, no block) can meet a busy device: busy is
      // answered only for an admitted invite. Re-read AFTER the await above, which another invite
      // may have used to take the slot.
      if (get(this.callState) !== 'idle' || this.currentCallId) {
        if (
          !(await this.yieldToOrAnswerBusy(
            senderNorm,
            groupId,
            callMsg.callId,
            currentDeviceId,
            group
          ))
        ) {
          return;
        }
      }

      this.currentCallId = callMsg.callId;
      this.currentGroupId = groupId;
      this.incomingCallerId = senderNorm;
      this.incomingKind = group ? 'group' : 'direct';
      // The ring screen says it is a group call before any token: the invite's kind is the fact.
      this.isGroupCall.set(group);
      // Video only when the invite ASKS for it: an invite that says nothing never opens a camera.
      // And only on a build that carries video: an audio-only build (production, 2026-10-21) rings
      // a video invite as an AUDIO call - accepting it never opens the camera.
      this.incomingHasVideo = CALLS_VIDEO_ENABLED && callMsg.hasVideo === true;
      if (callMsg.hasVideo === true && !CALLS_VIDEO_ENABLED) {
        appendLog(
          `[Call] invite ${callMsg.callId} asks for video - this build is audio only, it rings as audio`
        );
      }
      this.callState.set('incoming');
      this.ringStartAt = performance.now();
      this.armRingTimer(callMsg.callId, ringTimeoutMs, 'incoming');
      // An answer already given on a system surface is not looked for here: it joins on its own
      // facts the moment the session can ({@link answerFromSystemSurface}), and this invite, if it
      // arrives after, meets that call as its own redelivery.
    }
  }

  /**
   * RINGS A GROUP CALL THE SERVER SAYS IS RINGING IN A GROUP THIS DEVICE WAS JUST ADMITTED TO.
   *
   * The call's MLS `group_call` invite was sealed at the epoch before this device's leaf, so it can
   * never be read here; the delivery service, told of the admission, hands the ids instead
   * (`call_ring`, no MLS content, no key). It is raised through {@link handleCallSignal} as the
   * invite it stands for, so the kill switch, the call permission, a block, a busy device and an
   * ended call are decided in ONE place. A call this device already rings or holds is not rung twice
   * (the invite may arrive after all, or the frame twice).
   *
   * Answering waits for the call's group to be current (`acceptCall`'s `awaitCallGroup`), which is
   * what lets a member answer before its Welcome has been processed.
   */
  public async ringFromServer(
    ring: ServerCallRing,
    currentUserId: string,
    currentDeviceId: string
  ): Promise<void> {
    appendLog(`[Call] server ring call=${ring.callId} group=${ring.groupId}`);
    if (this.currentCallId === ring.callId) {
      appendLog(`[Call] server ring call=${ring.callId} not rung - this device already holds it`);
      return;
    }
    await this.handleCallSignal(
      ring.callerId,
      ring.groupId,
      {
        callId: ring.callId,
        offerSdp: 'START',
        hasVideo: ring.hasVideo,
        ringTimeoutMs: ring.ringTimeoutMs,
      } as canari.ICallMsg,
      currentUserId,
      currentDeviceId,
      true
    );
  }

  /**
   * Re-derives {@link waitingForCaller} from the two facts the guards already read: this device
   * answered into a room the server still holds ({@link waitsForCaller}), and the relay's roster
   * still says nobody else is seated (`room.leavesEmpty`). Called on every roster change.
   */
  private publishWaitingForCaller(): void {
    const waiting = this.waitsForCaller && this.room.leavesEmpty;
    if (get(this.waitingForCaller) === waiting) return;
    appendLog(`[Call] waiting alone for the caller: ${waiting}`);
    this.waitingForCaller.set(waiting);
  }

  /**
   * THE RELAY SAYS THE ROOM OF A GROUP CALL IS EMPTY (`call_ring_end`, reason `room-empty`): the
   * ring this device shows for it is over. Two last participants hanging up together each read the
   * other as seated, so neither hangup said `roomEmpty`; call-service saw the true occupancy at the
   * last `Leave` and said it. Stops only a GROUP ring still sounding for THAT call on this device,
   * as the CALLER's end does here, and writes the missed record this device owes
   * ({@link missIncomingGroupCall}). A call this device holds, answered or connecting, or another
   * call's ring, is untouched: its own hangups end it.
   */
  public endRingFromServer(callId: string, reason: 'room-empty'): void {
    const state = get(this.callState);
    const ringing =
      state === 'incoming' && this.currentCallId === callId && this.incomingKind === 'group';
    // The same statement also ends a call this device answered into an empty room and waits in,
    // alone, for a caller that is not coming back ({@link waitsForCaller}): the relay says the room
    // it was told about is over. Never a call with a participant: the room is then not empty.
    const waitingAlone =
      this.waitsForCaller &&
      this.currentCallId === callId &&
      state !== 'idle' &&
      state !== 'ended' &&
      this.room.leavesEmpty;
    appendLog(
      `[Call] server ring-end call=${callId} reason=${reason} - ${ringing ? 'the ring stops here' : waitingAlone ? 'this device waits alone in the room, the call ends here' : 'no such ring on this device, ignored'}`
    );
    if (ringing) {
      this.missIncomingGroupCall(callId, 'stopped ringing: the relay states the room is empty');
    } else if (waitingAlone) {
      showToast(m.call_group_already_over(), 'info');
      this.endCall(true);
    }
  }

  /**
   * JOINS A CALL THE USER ANSWERED ON A SYSTEM SURFACE (the Android ring, iOS CallKit), from the
   * facts that answer carries - never from the caller's MLS `call_invite`.
   *
   * That invite is a TRANSPORT frame: the server hands it only to a device online when it is sent
   * (`TRANSPORT_SKIPPED_OFFLINE`), and a phone the native ring reached was, by construction, closed.
   * Waiting for it made every answer from a closed phone ring out its window into "missed" on both
   * sides (1.5.2-alpha.1, Mi 9T). Nothing the invite carries is needed to join: the conversation,
   * the call and whether it is video came with the ring, and every rule the invite's admission
   * applies here was applied by the server before it rang (calls_mode, the conversation's
   * permission, blocks) and is applied AGAIN by the room token this join asks for - a closed window
   * or a block set since is its `410`/`403`, an answer, not a guess.
   *
   * Called by `pendingCallAccept.ts` AS SOON AS an intent is held and this service is registered,
   * whichever comes second; the intent is taken once ({@link takePendingCallAccept}). The call
   * screen shows at once, connecting; only the join waits, and only for the call's OWN group to be
   * proven current ({@link waitForCallGroupCurrent}) - never for the catch-up of every conversation,
   * which was 10.7 s of a 1.8.2 answer (calls-answer-group-current.md, "The answer joins on its own group").
   *
   * @param why What called it, for the log.
   */
  public answerFromSystemSurface(why: string): void {
    if (!CALLS_ENABLED) return;
    const intent = takePendingCallAccept();
    if (!intent) return;
    // THE NATIVE RING IS THE LEADER'S: the leader holds the socket and the MLS state the join reads,
    // and a follower never drains the native answer (`drainNativePendingCallAccept`). A follower
    // that holds one anyway cannot join it and cannot hand it on: it is dropped, said at ERROR, and
    // the call's ring is ended so the native call does not hang on an answer nobody serves.
    if (getTabLeadership() === 'follower') {
      appendLog(
        `[Call] ERROR system-surface answer of call=${intent.callId} (${why}) reached a FOLLOWER tab - dropped, its ring ended`
      );
      showToast(m.call_answer_not_joinable_here(), 'error');
      void this.endServerRing(intent.groupId, intent.callId, 'ended');
      return;
    }
    this.joinFromFacts(intent, why);
  }

  /**
   * Joins a call from the facts of a ring or of the server's own list, with no invite awaited: the
   * ONE tail of {@link answerFromSystemSurface} and {@link joinOngoingGroupCall}. The call screen
   * shows at once, connecting; only the room token waits (and the call's group being current).
   */
  private joinFromFacts(intent: PendingCallAccept, why: string): void {
    const state = get(this.callState);
    if (state !== 'idle' && state !== 'incoming' && this.currentCallId === intent.callId) {
      // This answer's call is already being joined, held, or just ended here: a second answer of
      // it is a duplicate - no warning, no second setup, and never a rejoin of a call ended.
      console.debug(`[Call] system-surface answer of call=${intent.callId} - already ${state}`);
      return;
    }
    appendLog(
      `[Call] system-surface answer of call=${intent.callId} (${why}) meets state=${state} call=${this.currentCallId}`
    );
    if (state === 'incoming' && this.currentCallId === intent.callId) {
      // The invite did reach this device (it was online when it left): the same call, answered.
      this.nativeTapAt = intent.acceptedAt;
      void this.acceptCall(intent.groupId, intent.callId, undefined, { awaitCallGroup: true });
      return;
    }
    if (state === 'ended') this.cleanup();
    if (get(this.callState) !== 'idle') {
      // In another call: the answer cannot be honoured without dropping that one, which only the
      // user decides. Its ring rings out; said, never silent.
      appendLog(
        `[Call] WARN system-surface answer of call=${intent.callId} dropped - this device is in call=${this.currentCallId}`
      );
      return;
    }
    this.currentCallId = intent.callId;
    this.currentGroupId = intent.groupId;
    this.incomingCallerId = intent.callerId ? intent.callerId.toLowerCase() : null;
    this.incomingHasVideo = CALLS_VIDEO_ENABLED && intent.hasVideo;
    this.nativeTapAt = intent.acceptedAt;
    this.callState.set('incoming');
    this.ringStartAt = performance.now();
    appendLog(
      `[Call] joining call=${intent.callId} from the system-surface answer - no invite awaited`
    );
    void this.acceptCall(intent.groupId, intent.callId, undefined, { awaitCallGroup: true });
  }

  /**
   * THE GROUP CALL OF `groupId` THIS MEMBER MAY JOIN RIGHT NOW, or `null` (`GET /api/calls/ongoing`):
   * asked when a conversation opens, never on a clock. A call that rang here and was missed, or
   * declined, stays joinable while it lasts - the ring's window is not the call's life. A failed
   * read is logged and reads as none: the bar is an offer, and never offered on a guess.
   */
  public async findOngoingGroupCall(groupId: string): Promise<OngoingGroupCall | null> {
    appendLog(`[Call] ongoing group call asked for group=${groupId}`);
    try {
      const { historyUrl } = resolveMlsPublicUrls();
      const url = new URL('/api/calls/ongoing', historyUrl);
      url.searchParams.set('groupId', groupId);
      url.searchParams.set('groupCallVersion', String(GROUP_CALL_VERSION));
      const res = await apiFetch(url.toString(), { method: 'GET', credentials: 'include' });
      if (!res.ok) {
        appendLog(`[Call] ongoing group call of group=${groupId}: answered ${res.status} - none`);
        return null;
      }
      const data = (await res.json()) as { ongoing?: Partial<OngoingGroupCall> | null };
      const o = data.ongoing;
      if (!o || typeof o.callId !== 'string' || typeof o.callerId !== 'string') {
        appendLog(`[Call] ongoing group call of group=${groupId}: none`);
        return null;
      }
      appendLog(`[Call] ongoing group call of group=${groupId}: call=${o.callId}`);
      return { callId: o.callId, callerId: o.callerId, hasVideo: o.hasVideo === true };
    } catch (e) {
      appendLog(`[Call] ERROR ongoing group call of group=${groupId} not read: ${String(e)}`);
      return null;
    }
  }

  /**
   * JOINS A GROUP CALL ALREADY UNDER WAY from the bar of its conversation ({@link
   * findOngoingGroupCall}): the same join as an answer from the system ring, on the facts the
   * server listed. The relay's `others` count at the join is the proof the call is still there - a
   * room that emptied unstated is ended at once ({@link endIfAnsweredIntoEmptyRoom}).
   */
  public joinOngoingGroupCall(groupId: string, ongoing: OngoingGroupCall): void {
    if (!CALLS_ENABLED) return;
    appendLog(`[Call] joining the ongoing group call=${ongoing.callId} of group=${groupId}`);
    // The join needs this document's own MLS state (the call's media key): a tab that does not run
    // gestures on it (a follower) cannot join, and says so.
    if (!mlsGestureHost().runsHere()) {
      appendLog(`[Call] ongoing call=${ongoing.callId}: this tab runs no MLS state - not joined`);
      showToast(m.call_answer_not_joinable_here(), 'error');
      return;
    }
    this.joinFromFacts(
      {
        groupId,
        callId: ongoing.callId,
        hasVideo: ongoing.hasVideo,
        callerId: ongoing.callerId,
        acceptedAt: Date.now(),
      },
      'the ongoing-call bar'
    );
  }

  /**
   * ` (N ms after the native tap)` for an answer given on a system surface, empty otherwise - the
   * suffix of every step line, so one reading of the log says where the time between the tap and the
   * media went.
   */
  private sinceNativeTap(): string {
    return this.nativeTapAt === null
      ? ''
      : ` (${Date.now() - this.nativeTapAt} ms after the native tap)`;
  }

  /**
   * Said by the call screen whenever what it shows changes (`CallOverlay`): for an answer from the
   * ring, the first moment the user sees the call in each shape - the full screen, or the banner the
   * PIN lock leaves - timed once per shape. An invite that arrived first had the screen up already:
   * the answer's own state change says it again, now that the tap is known.
   */
  public noteCallScreenShown(shape: 'full screen' | 'banner'): void {
    if (this.nativeTapAt === null || this.screenShapesTimed.has(shape)) return;
    this.screenShapesTimed.add(shape);
    appendLog(`[CallAccept] timing: call screen shown as ${shape}${this.sinceNativeTap()}`);
  }

  /**
   * Drops the hangup notice still held for `callId` ({@link endCall}): the call's end already
   * reached the others by another way - `why` names it - so the notice would only repeat it. Its
   * wait stops with it. A call with no held notice is a no-op.
   */
  private dropHeldHangup(callId: string, why: string): void {
    const held = this.heldHangups.get(callId);
    if (!held) return;
    this.heldHangups.delete(callId);
    appendLog(`[Call] hangup notice of ${callId} dropped - ${why}`);
    held.wait.stop();
  }

  /**
   * A hangup frame met a notice of ours still held for its call: dropped only when that frame
   * ENDED the call for everyone - the 1:1 peer's hangup, or in a group call the caller's that ends
   * the ring for all (`groupHangupEndsRecord`). Any other member leaving a group call ends nothing,
   * and our notice still tells the others we left.
   */
  private dropHeldHangupOnEnd(senderNorm: string, callMsg: canari.ICallMsg): void {
    const callId = callMsg.callId;
    const held = callId ? this.heldHangups.get(callId) : undefined;
    if (!callId || !held) return;
    const fromCaller = held.caller !== null && senderNorm === held.caller;
    const ends =
      fromCaller &&
      (!held.group || groupHangupEndsRecord(callEndReasonFromWire(callMsg.endReason)));
    if (!ends) {
      appendLog(
        `[Call] hangup of ${callId} from ${senderNorm} ends nothing for everyone - our held notice stays`
      );
      return;
    }
    this.dropHeldHangup(callId, `${senderNorm}'s hangup already ended the call`);
  }

  /**
   * Whether an invite from `senderNorm` may ring here. The server refuses `initiate` and `ring`
   * across a block, so an honest caller never sends this invite; a client that skips them can
   * still send the MLS `call_invite` itself, and THIS is where that ring is stopped - a block must
   * not ring the in-app UI either. A failure to ASK is not an answer, so it does not ring and says
   * so at error level. It checks the block ONLY: the caller re-reads the slot after it.
   */
  private async admitInvite(senderNorm: string, callId: string): Promise<boolean> {
    try {
      if (await isBlockedWith(senderNorm)) {
        appendLog(`[Call] invite ${callId} from ${senderNorm} dropped: a block stands between us`);
        return false;
      }
    } catch (e) {
      console.error(`[Call] invite ${callId} not rung: could not ask whether a block stands`, e);
      return false;
    }
    return true;
  }

  /**
   * A new admitted invite meets a device that is not idle. BUSY means THIS DEVICE is in a call.
   *
   * - The invite of the call this device is already in (a redelivery) is itself: ignored, no answer.
   * - The ENDED summary is not a call: it is cleared at once (its timer too) and the invite RINGS,
   *   as a glare loser's does. Dropping it would leave the caller ringing into nothing.
   * - GLARE (both sides calling each other in one conversation): the LOWER callId wins. The winner
   *   ignores the other invite and sends no busy; the loser drops its own call and rings the
   *   winner's. Both sides decide from the two ids alone, so they cannot both yield or both stay.
   * - Otherwise a typed busy frame answers it, which ends the caller's ring at once (a hangup would
   *   have reached every device of the conversation).
   *
   * @returns True when this device is idle again and the invite may ring (a glare it lost).
   */
  private async yieldToOrAnswerBusy(
    senderNorm: string,
    groupId: string,
    callId: string,
    deviceId: string,
    group: boolean = false
  ): Promise<boolean> {
    const state = get(this.callState);
    appendLog(
      `[Call] invite ${callId} in ${groupId} meets state=${state} call=${this.currentCallId}`
    );
    if (callId === this.currentCallId) return false;
    if (state === 'ended') {
      appendLog(`[Call] invite ${callId} meets the ended summary - clearing it to ring`);
      this.cleanup();
      return get(this.callState) === 'idle';
    }
    // 'calling' with no id yet is a call still in its setup (`startCall` takes the id from the
    // server after it sets the state): it has rung nobody, so it loses any glare in its conversation.
    if (state === 'calling' && this.currentGroupId === groupId) {
      if (this.currentCallId && this.currentCallId < callId) {
        appendLog(`[Call] glare with ${callId}: this call wins (lower id), no busy sent`);
        return false;
      }
      // The loser's own hangup reaches the winner, whose record writer files it as a missed call
      // from the loser (the loser did call, and the winner never rang for it): accepted.
      appendLog(
        `[Call] glare with ${callId}: this call loses (higher id or none yet) - dropping it to ring`
      );
      this.endCall(true, 'cancelled');
      this.cleanup();
      return get(this.callState) === 'idle';
    }
    if (group) {
      // A busy answer ends nothing in a group call (WP-C11): this device simply does not ring.
      appendLog(`[Call] group call ${callId} not rung - this device is in another call`);
      return false;
    }
    try {
      await this.sendMlsNotification(groupId, mkCallBusy(callId, deviceId));
    } catch (e) {
      console.error(`[Call] busy answer for ${callId} to ${senderNorm} not sent`, e);
    }
    return false;
  }

  /** Stops an incoming ring without notifying the group (sibling device answered). */
  private dismissIncomingCall() {
    this.cleanup();
  }

  /**
   * A GROUP call's hangup from `senderNorm` (WP-C11, decided 2026-11-13, reversible). One member's
   * decline, or a participant leaving, ends nothing for the others - the call ends when the last
   * other participant has left the room ({@link closeLeg}). A ring still sounding here stops on two
   * facts only ({@link groupHangupStopsRing}): the CALLER's unanswered end (cancelled, or its window
   * closed) - its outcome closes the record - or the LAST participant leaving an answered call
   * (`roomEmpty`): no room is left to join, and this device writes its own missed record.
   */
  private onGroupHangup(senderNorm: string, callMsg: canari.ICallMsg): void {
    const outcome = callEndReasonFromWire(callMsg.endReason);
    const ringing = get(this.callState) === 'incoming';
    const stop = ringing
      ? groupHangupStopsRing(callMsg, senderNorm === this.incomingCallerId)
      : null;
    const verdict =
      stop === 'caller-ended'
        ? 'the caller ended the ring, it stops here'
        : stop === 'room-empty'
          ? 'the last participant left the room, the ring stops here'
          : 'the call goes on for this device';
    appendLog(
      `[Call] group call ${callMsg.callId}: hangup from ${senderNorm} (outcome=${outcome ?? 'answered'}${callMsg.roomEmpty ? ', room empty' : ''}) - ${verdict}`
    );
    if (
      !ringing &&
      this.waitsForCaller &&
      this.currentCallId === callMsg.callId &&
      senderNorm === this.incomingCallerId &&
      this.room.leavesEmpty
    ) {
      // The caller we were waiting for ended its call: nobody is coming, and this device is alone.
      appendLog(
        `[Call] group call ${callMsg.callId}: the caller hung up while this device waited alone - the call ends here`
      );
      showToast(m.call_group_already_over(), 'info');
      this.endCall(true);
      return;
    }
    if (stop === 'caller-ended') {
      // Remote origin: `handleCallSignalForChat` writes this call's record from the same frame.
      this.endCall(false, outcome, true);
    } else if (stop === 'room-empty') {
      this.missIncomingGroupCall(callMsg.callId!, 'stopped ringing: the room it rang for is empty');
    }
  }

  /**
   * The ring window closed on THIS device without an answer. In a 1:1 call the caller's own timer
   * ends the call for both and writes the missed record, so the ring only stops here. In a GROUP
   * call someone else answered (the caller's timer stops at the first answer): nobody will hang up
   * for this device, so it writes its own missed record, then stops ringing.
   */
  private ringOutIncoming(callId: string): void {
    if (this.incomingKind === 'group') {
      this.missIncomingGroupCall(callId, 'rang out here');
      return;
    }
    this.dismissIncomingCall();
  }

  /**
   * A GROUP call stops ringing on this device unanswered while the others' hangups carry no outcome
   * (someone else answered it): nobody writes this device's record, so it writes its own missed
   * one, then stops ringing. `why` names the fact that stopped it.
   */
  private missIncomingGroupCall(callId: string, why: string): void {
    const groupId = this.currentGroupId;
    appendLog(`[Call] group call ${callId} ${why} - recorded as missed on this device`);
    if (groupId) {
      void this.chatNotifier?.onCallEnded(
        groupId,
        callId,
        { timestamp: new Date(), ownAct: true },
        'not-answered',
        this.incomingCallerId ?? undefined
      );
    }
    this.dismissIncomingCall();
  }

  /**
   * Takes the call's kind from its room token's `max_seats` claim (WP-GC2), the one fact both ends
   * read alike: present = a group call. On the callee the invite already said which kind it rang
   * as (`expected`); a token that disagrees is refused, typed, rather than carried on a wrong
   * wire (a 1:1 key derivation in a group room opens nobody's frames).
   */
  private adoptCallKind(roomToken: string, from: string, expected?: 'direct' | 'group' | null) {
    let seats: number | null;
    try {
      seats = roomTokenSeats(roomToken);
    } catch (e) {
      throw new CallE2eSetupError(`${from} carried an unreadable room token`, { cause: e });
    }
    const group = seats !== null;
    if (expected && (expected === 'group') !== group) {
      throw new CallE2eSetupError(
        `${from} says a ${group ? 'group' : '1:1'} call, the invite rang a ${expected === 'group' ? 'group' : '1:1'} one`
      );
    }
    let mode: CallRoomMode;
    try {
      mode = roomTokenMode(roomToken);
    } catch (e) {
      throw new CallE2eSetupError(`${from} carried a room mode this build cannot read`, {
        cause: e,
      });
    }
    // The SFU flavour (call-service's relay over the call socket) has no owner in this service yet:
    // a token naming it is refused, typed, rather than joined as a mesh the relay would then refuse
    // `mode-mismatch`. A server only signs it for a build declaring `groupCallVersion` 3 (`GROUP_CALL_SFU_VERSION`).
    if (mode === 'sfu') {
      throw new CallE2eSetupError(`${from} signed the SFU relay, which this build does not carry`, {
        cause: new RoomTokenModeUnsupportedError(mode),
      });
    }
    if (mode !== 'p2p' && !group) {
      throw new CallE2eSetupError(`${from} signed the ${mode} relay for a call with no seat cap`);
    }
    this.roomMode = mode;
    this.groupCall = group;
    this.isGroupCall.set(group);
    if (group) appendLog(`[Call] group call (${seats} seats, ${mode}, from ${from})`);
  }

  /**
   * Sends one MLS call signal (invite, answered, hangup). A GROUP call's signal travels as the
   * `group_call` kind (WP-GC2): a build before group calls drops an unknown kind in silence, so it
   * never rings for a call it could not carry; a 1:1 call's is the `call` kind, unchanged.
   *
   * The kind is `groupCall` once the room token said it, and the INVITE's kind while this device
   * is only ringing: a member's decline leaves before any token, and sent as `call` it would reach
   * the caller as a 1:1 hangup and end the whole group call (review of #3501).
   */
  private sendCallSignal(
    groupId: string,
    appMsgPartial: canari.IAppMessage,
    sentAt?: number
  ): Promise<EventTime> {
    return this.sendMlsNotification(groupId, this.callSignalFrame(appMsgPartial), sentAt);
  }

  /** The frame {@link sendCallSignal} sends, shaped NOW for the call's kind (a held send keeps it). */
  private callSignalFrame(appMsgPartial: canari.IAppMessage): canari.IAppMessage {
    const group = this.groupCall || this.incomingKind === 'group';
    return group ? asGroupCallSignal(appMsgPartial) : appMsgPartial;
  }

  /**
   * Ends the ring when the server's window closes. On the caller nobody answered: the call ends
   * as a missed one, for both parties (hangup + ring-end). On the callee the caller's own timer
   * does the same, so this only covers a caller that vanished without saying so - the ring stops
   * and nothing is written, the missed-call line being the caller's to write.
   */
  private armRingTimer(callId: string, ringTimeoutMs: number, side: 'calling' | 'incoming') {
    this.clearRingTimer();
    if (side === 'calling') {
      // The invite has left and the caller's window opens: from here the caller hears it ring.
      this.ringWindowOpen = true;
      this.syncRingingOut('the invite left');
    }
    this.ringTimer = window.setTimeout(() => {
      this.ringTimer = null;
      if (this.currentCallId !== callId || get(this.callState) !== side || this.peerArrived) {
        return;
      }
      appendLog(`[Call] ring window (${ringTimeoutMs} ms) closed unanswered - call=${callId}`);
      if (side === 'calling') void this.closeUnansweredRing(callId);
      else this.ringOutIncoming(callId);
    }, ringTimeoutMs);
  }

  /**
   * The caller's window closed with nobody in the room. Before filing the call as missed it asks the
   * server whether a callee answered ON THE NATIVE RING in time and is still on the way (unlocking
   * the phone, opening the app - the late-answer fix of 2026-12-05): if so, the ring is re-armed for
   * exactly the time the server still holds that answer, and asked again when it runs out - the
   * server's bound (`CALL_ANSWER_JOIN_SEC` per answer) is what ends it, never a timer of this side.
   * A read that fails is no answer: the call ends missed, as it did before, said as a warning.
   */
  private async closeUnansweredRing(callId: string): Promise<void> {
    const groupId = this.currentGroupId;
    let waitMs: number | null = null;
    if (groupId) {
      try {
        waitMs = await this.fetchAnsweredOnRing(groupId, callId);
      } catch (e) {
        appendLog(
          `[Call] WARN answered-on-ring read failed for call=${callId} - ended as missed: ${String(e)}`
        );
      }
    }
    if (this.currentCallId !== callId || get(this.callState) !== 'calling' || this.peerArrived) {
      return;
    }
    if (waitMs !== null && waitMs > 0) {
      appendLog(
        `[Call] a callee answered call=${callId} on the ring and is on the way - the ring holds ${waitMs} ms more`
      );
      this.armRingTimer(callId, waitMs, 'calling');
      return;
    }
    this.endCall(true, 'not-answered');
  }

  /**
   * Writes {@link ringingOut} from the three facts that decide it - the caller's ring window is open,
   * nobody answered yet, and the call is still `calling` - and logs every change with `why`. Called at
   * each transition that can move it; a repeat changes nothing and says nothing.
   */
  private syncRingingOut(why: string): void {
    const on = this.ringWindowOpen && !this.peerArrived && get(this.callState) === 'calling';
    if (on === get(this.ringingOut)) return;
    appendLog(
      `[Call] ringback ${on ? 'starts' : 'stops'} - ${why} (call=${this.currentCallId ?? 'none'})`
    );
    this.ringingOut.set(on);
  }

  private clearRingTimer() {
    if (this.ringTimer !== null) {
      window.clearTimeout(this.ringTimer);
      this.ringTimer = null;
    }
  }

  /** Starts an outgoing call in the given MLS group. */
  public async startCall(groupId: string, video: boolean = true) {
    // The buttons that call this are not rendered while calls are held off (see CALLS_ENABLED);
    // this guard is the API boundary saying so, so a future caller cannot reopen the surface by
    // accident without reading why it was closed.
    if (!CALLS_ENABLED) {
      appendLog('[Call] calls disabled - startCall refused');
      return;
    }
    if (get(this.callState) !== 'idle') return;
    // Refused BEFORE any request: no room, no ring, nothing the other party could answer.
    if (!canUseRtpScriptTransform()) {
      appendLog(refusedCallReport('-', currentEngine()));
      throw new CallE2eUnsupportedError();
    }

    this.currentGroupId = groupId;
    // An audio-only build never places a video call, whatever its caller asked: the default of
    // `video` is `true`, so this is the boundary that holds it, not the buttons.
    if (video && !CALLS_VIDEO_ENABLED) {
      appendLog('[Call] startCall asked for video - this build is audio only, calling as audio');
      video = false;
    }
    this.tapAt = performance.now();
    const seq = ++this.callSetupSeq;
    void flushAppLogAtMilestone('call start');

    try {
      this.callState.set('calling');
      // NO CALL SIGNAL IS SEALED BEHIND THIS CLIENT'S OWN MEMBERSHIP COMMIT: an invitation of this
      // client still being built would seal the invite at the old epoch, where its invitee is not a
      // member and never receives it. Waits for the invitation's end (an event, no clock), BEFORE
      // the initiate so the server's ring reads the new roster too (`ownMembershipCommit.ts`).
      await untilOwnMembershipCommitSettled(groupId);
      this.assertSetupLive(seq, 'after the own membership commit');
      // Get server-issued room ID and access token before connecting.
      const { roomId, roomToken, ringTimeoutMs } = await this.fetchInitiateCall(groupId, video);
      this.assertSetupLive(seq, 'after the initiate');
      this.currentCallId = roomId;
      this.currentRoomToken = roomToken;
      this.adoptCallKind(roomToken, 'the initiate');
      // Before ringing: a server without TURN credentials (503) fails the call here, not after
      // the callee has answered into a call that can never connect.
      const ice = await this.fetchIceServers(groupId, roomId);
      this.assertSetupLive(seq, 'after the ICE servers');
      this.adoptIceServers(ice);
      await this.setupMedia(video, seq);
      this.installBackgroundHandler();
      await this.setupEncryption(groupId, roomId, 'caller', seq);
      // The caller joins first, so the relay makes it the initiator when the callee arrives.
      await this.joinRoom(roomId, seq);
      // Before the ring: a call that ended while the socket joined must ring nobody.
      this.assertSetupLive(seq, 'after the join');
      // A 1:1 call's peer connection is built NOW and gathers its candidates through the ring, its
      // negotiation held until `PeerReady` adopts it - so the answer meets candidates in hand. A
      // group call builds each leg on its own `PeerReady`: nobody is known to pair with before.
      if (!this.groupCall) {
        await this.initPeerConnection(this.openLeg(ONE_TO_ONE_LEG, null), { awaitingPeer: true });
        this.assertSetupLive(seq, 'after the peer connection was built');
      }
      // The ring OPENS the server's answer window, and it goes BEFORE the invite: no callee can
      // learn of the call before the server would hand it a token, so an early answer (a quick tap,
      // an auto-accept) can never meet a 410 and hang up a call that was fine. Nothing the caller
      // did before (ICE servers, a first microphone prompt, the join) eats into the window. The
      // server's clock therefore starts a little BEFORE the callee's timer (armed on the invite's
      // arrival): the ends differ by the invite's delivery time, and a callee answering in that
      // last stretch is told the call is over. WP-XP-5: the ring also fans out call_ring (Android)
      // / APNs VoIP (iOS CallKit) for killed devices.
      await this.triggerServerRing(groupId, roomId, video);
      // From here on devices may be ringing: an unanswered or failed end is a missed call, and the
      // hangup + ring-end must go out. Before it (initiate refused, no ICE servers, no microphone,
      // a refused ring - the server opens the window BEFORE it fans out) nobody was rung.
      this.inviteSent = true;
      // `ring_ms` starts HERE, where the ring left (the server's fan-out, then the invite): the
      // setup before it is the app's, and a callee can answer from its system ring before the
      // invite's own send resolves - so not later than this either.
      this.ringStartAt = performance.now();
      if (!this.stillCalling(roomId, 'after the ring')) {
        // The hangup's ring-end left while this ring was still fanning out, so it may have reached
        // the server FIRST; this one is ordered after a fan-out known to be complete.
        void this.endServerRing(groupId, roomId, 'cancelled');
        return;
      }
      const deviceId = this.mlsService.getDeviceId();
      const invite = await this.sendCallSignal(
        groupId,
        mkCallInvite(roomId, video, deviceId, ringTimeoutMs)
      );
      if (!this.stillCalling(roomId, 'after the invite')) return;
      // The caller's timer starts after the window opened, so it never gives up before the server.
      this.armRingTimer(roomId, ringTimeoutMs, 'calling');
      // Dated by the invite just sent - the frame every member's record is dated by - and ordered by
      // the server's acceptance of it, as an own text row is (`patchServerTimestamp`).
      void this.chatNotifier?.onCallStarted(groupId, roomId, invite);
      this.syncCallPresence(true);
    } catch (e) {
      // The call already ended (and was cleaned up, or is showing its summary): nothing to undo,
      // and a step that failed BECAUSE it ended (its socket closed under it) is no failure to show.
      if (e instanceof CallSetupAbandonedError) return;
      if (!this.setupLive(seq)) {
        appendLog(`[Call] a setup step failed after its call ended: ${String(e)} - not reported`);
        return;
      }
      const msg = String(e);
      appendLog(`[Call] startCall failed: ${msg}`);
      console.error('Error starting call:', e);
      // Once the invite has left, the other party is ringing: hang up so it stops, rather than
      // leaving it to ring into a call that will never answer.
      // A setup that failed AFTER the invite left is a call nobody answered, not one the user cancelled.
      this.endCall(this.inviteSent, 'not-answered', false, true);
      throw e;
    }
  }

  /** Marks the answer once per call: `ring_ms` closes, `connect_ms` starts (see {@link ringMs}). */
  private markAnswered(who: string): void {
    if (this.answeredAt !== null) return;
    this.answeredAt = performance.now();
    if (this.ringStartAt !== null) this.ringMs = this.answeredAt - this.ringStartAt;
    appendLog(
      `[Call] answered (${who}) ring_ms=${this.ringMs === null ? '-' : Math.round(this.ringMs)}`
    );
  }

  /**
   * Runs one setup step and logs its own duration. The callee's steps run SIDE BY SIDE, so the
   * total says nothing about which one was long: each says its own time, or its failure.
   */
  private async timedStep<T>(step: string, run: () => Promise<T>): Promise<T> {
    const startedAt = performance.now();
    const took = () => Math.round(performance.now() - startedAt);
    try {
      const value = await run();
      appendLog(`[Call] setup step ${step}: ${took()} ms`);
      return value;
    } catch (e) {
      // A step stopped because its call ended - a sibling step failed, or a hang-up - did not fail:
      // the line names the step that did, once, and this one says it was abandoned.
      appendLog(
        e instanceof CallSetupAbandonedError
          ? `[Call] setup step ${step} abandoned after ${took()} ms (the call ended)`
          : `[Call] setup step ${step} failed after ${took()} ms: ${String(e)}`
      );
      throw e;
    }
  }

  /**
   * Whether the call `roomId` is still this service's ringing call after an await. A hangup (or a
   * peer leaving) during the await has already cleaned up; going on would arm a timer for nothing
   * or publish presence `active: true` with no call behind it.
   */
  private stillCalling(roomId: string, when: string): boolean {
    if (this.currentCallId === roomId && get(this.callState) === 'calling') return true;
    appendLog(
      `[Call] call ${roomId} ended ${when} (state=${get(this.callState)}) - not arming the ring`
    );
    return false;
  }

  /**
   * THROWS `CallSetupAbandonedError` unless the setup `seq` is still the live one and its call is
   * neither over nor showing its summary. Called after EVERY await of a call's setup: a hangup
   * during the microphone prompt used to let `startCall` resume after `cleanup`, key a NEW worker
   * whose memo outlived the call, and leave the NEXT call's keys unsent - a silent call that the
   * mismatch notice then blamed on the app's version.
   */
  private assertSetupLive(seq: number, step: string): void {
    if (this.setupLive(seq)) return;
    const state = get(this.callState);
    appendLog(`[Call] the call ended during its setup (${step}, state=${state}) - setup abandoned`);
    throw new CallSetupAbandonedError(step);
  }

  /** Whether the setup `seq` is still the live one and its call neither over nor in its summary. */
  private setupLive(seq: number): boolean {
    const state = get(this.callState);
    return seq === this.callSetupSeq && state !== 'idle' && state !== 'ended';
  }

  /**
   * Accepts an incoming call after the user taps accept.
   *
   * @param opts.awaitCallGroup the answer came from a system surface, possibly while this device is
   *   still catching up: the screen goes to `incall` (connecting) at once, and the setup waits for
   *   the call's own group to be proven current first ({@link waitForCallGroupCurrent}).
   */
  public async acceptCall(
    groupId: string,
    callId: string,
    video?: boolean,
    opts: { awaitCallGroup?: boolean } = {}
  ) {
    if (get(this.callState) !== 'incoming') return;

    this.currentGroupId = groupId;
    this.currentCallId = callId;
    // Answered: the server's deadline, not this timer, now decides (a late token is a 410).
    this.clearRingTimer();
    this.tapAt = performance.now();
    // `incomingHasVideo` is already false on an audio-only build; an explicit `video` is held too.
    const useVideo = CALLS_VIDEO_ENABLED && (video ?? this.incomingHasVideo);
    const seq = ++this.callSetupSeq;
    void flushAppLogAtMilestone('call accept');

    try {
      if (!canUseRtpScriptTransform()) {
        appendLog(refusedCallReport(callId, currentEngine()));
        throw new CallE2eUnsupportedError();
      }
      this.callState.set('incall');
      this.markAnswered('this device answered');
      /** What the keys and the "answered" notice wait for: the call's group proven current. */
      let groupProof: Promise<unknown> = Promise.resolve();
      if (opts.awaitCallGroup) {
        appendLog(`[CallAccept] timing: call screen asked for${this.sinceNativeTap()}`);
        // THE KEYS AND THE "ANSWERED" NOTICE NEED THE CALL'S GROUP AT ITS CURRENT EPOCH, and nothing
        // else the session catches up on changes them: only they wait for the proof. The token, the
        // ICE servers and the microphone wait only for MLS to be up for this session, so nothing
        // reaches the server or the hardware for a session that is not there (a cold start's PIN).
        const wait = waitForCallGroupCurrent(
          {
            // THE SESSION'S CURRENT CLIENT, read when MLS is up: an answer given at the PIN gate,
            // whose login was retried on a new client, joins on the live one.
            mls: () => {
              try {
                return this.mlsService;
              } catch (e: unknown) {
                if (e instanceof CallServiceRetiredError) {
                  throw new CallGroupSessionEndedError(groupId, e);
                }
                throw e;
              }
            },
            whenMlsReady,
            isReadyClient: (client) => mlsReadyClient() === client,
            whenNextCatchUp,
            onWaiting: (reason) => {
              if (this.setupLive(seq)) this.connectingWaitsFor.set(reason);
            },
            log: appendLog,
          },
          groupId,
          callId
        );
        this.callGroupWait = wait;
        await this.timedStep('mls-ready', () => wait.mlsReady);
        this.assertSetupLive(seq, 'after MLS was ready');
        appendLog(`[CallAccept] timing: the setup starts${this.sinceNativeTap()}`);
        groupProof = this.timedStep('call-group-current', () => wait.proof).then(() => {
          // Only THIS call's handle: a later call may hold the field by now.
          if (this.callGroupWait === wait) this.callGroupWait = null;
          // A hang-up during the wait keeps it running for its own notice (`endCall`): the proof
          // then reaches a call that is over, and nothing of the join may follow it.
          if (get(this.callState) !== 'incall' || !this.setupLive(seq)) {
            throw new CallSetupAbandonedError('its group was proven after the call ended');
          }
          appendLog(`[CallAccept] timing: the keys may be derived${this.sinceNativeTap()}`);
        });
      }
      // FOUR STEPS SIDE BY SIDE, joined before the room: none needs another's result. Serial, they
      // were 1.2-2.6 s of "connecting" (Android 1.5.3, 2026-10-31). Each logs its own duration.
      // - The token is where the server refuses (a block set while the call rang, a closed window),
      //   and a refused answer must not have told anyone it was answered: the "answered" notice and
      //   the ring-end leave only once it is in hand.
      // - The ICE servers need only membership (`calls.service.ts` getIceServers).
      // - The microphone (and camera): one granted for an answer the server then refuses is
      //   released by `setupMedia`'s own `assertSetupLive`, as for a hangup during the prompt.
      // - The keys: zeroed by `setupEncryption` when derived for a call that ended meanwhile.
      // Any one failing fails the answer; the others settle into the same `seq` guard.
      // - THE KIND (WP-GC2) is the token's: an invite's kind lets the keys run beside it, and an
      //   answer from a system surface - no invite - derives them once the token said which kind.
      const kindFromInvite = this.incomingKind;
      if (kindFromInvite) this.groupCall = kindFromInvite === 'group';
      const token = this.timedStep('room-token', async () => {
        const roomToken = await this.fetchRoomToken(groupId, callId);
        this.assertSetupLive(seq, 'after the room token');
        this.currentRoomToken = roomToken;
        this.adoptCallKind(roomToken, 'the room token', kindFromInvite);
      });
      // The notice leaves once the token is in hand (a refused answer tells nobody) AND the group is
      // current (it is sent in that group, at that epoch).
      const answered = Promise.all([token, groupProof]).then(() => {
        this.assertSetupLive(seq, 'before the answered notice');
        this.announceAnswered(groupId, callId);
      });
      const keys = () => this.setupEncryption(groupId, callId, 'callee', seq);
      const [, ice] = await Promise.all([
        token,
        this.timedStep('ice-servers', () => this.fetchIceServers(groupId, callId)),
        this.timedStep('media', () => this.setupMedia(useVideo, seq)),
        this.timedStep('keys', () =>
          groupProof.then(() => (kindFromInvite ? keys() : token.then(keys)))
        ),
        answered,
      ]);
      this.assertSetupLive(seq, 'after the parallel setup');
      this.adoptIceServers(ice);
      this.installBackgroundHandler();
      await this.timedStep('join', () => this.joinRoom(callId, seq));
      this.assertSetupLive(seq, 'after the join');
      if (await this.endIfAnsweredIntoEmptyRoom(callId)) return;
      if (opts.awaitCallGroup) {
        appendLog(`[CallAccept] timing: joined the room${this.sinceNativeTap()}`);
      }
      this.syncCallPresence(true);
    } catch (e) {
      // The call already ended (and was cleaned up, or is showing its summary): nothing to undo,
      // and a step that failed BECAUSE it ended (its socket closed under it) is no failure to show.
      if (e instanceof CallSetupAbandonedError) return;
      // THE GROUP CANNOT BE PROVEN CURRENT - an answer, not a wait: the call fails visibly, and
      // nothing is sent in a group at an epoch nobody else holds (the server's ring-end still stops
      // the rings). What happens to the group was decided once, at the wait's settlement.
      if (e instanceof CallGroupUnprovenError) {
        const unreachable = callGroupUnreachable(e.kind);
        appendLog(
          `[Call] ${unreachable ? 'WARN' : 'ERROR'} call=${callId} not joined (${e.kind}) - ${e.message}`
        );
        if (!this.setupLive(seq)) return;
        showToast(unreachable ? m.call_group_unreachable() : m.call_group_not_current(), 'error');
        void this.endServerRing(groupId, callId, 'ended');
        this.endCall(false, undefined, false, true);
        return;
      }
      // THE SESSION ENDED UNDER THE WAIT (a sign-out, an account switch): no failure to show, and
      // nothing sent through a client that is gone - the screen simply closes.
      if (e instanceof CallGroupSessionEndedError || e instanceof MlsSessionEndedError) {
        appendLog(`[Call] call=${callId} set aside - the session ended before it could join`);
        if (this.setupLive(seq)) this.cleanup();
        return;
      }
      if (!this.setupLive(seq)) {
        appendLog(`[Call] a setup step failed after its call ended: ${String(e)} - not reported`);
        return;
      }
      const msg = String(e);
      appendLog(`[Call] acceptCall failed: ${msg}`);
      showToast(describeCallFailure(e), 'error');
      this.endCall(true, undefined, false, true);
    }
  }

  /**
   * An answer to a GROUP call whose room every other participant already left: the relay's
   * `Joined` said `others: 0`, so no `PeerReady` will ever come and nothing else would end it - a
   * room holding nobody, microphone open. The fact ends it, never a timer: the call ends here as an
   * answered call (no missed record - this device did answer), and its hangup says the room is
   * empty. The CALLER never comes here: its room is empty by design until someone answers. A relay
   * older than the count states nothing, and the call waits for a pairing as it always did.
   * Returns whether the call was ended.
   */
  private async endIfAnsweredIntoEmptyRoom(callId: string): Promise<boolean> {
    if (!this.groupCall) return false;
    const others = this.room.statedAtJoin;
    if (others === null) {
      appendLog(
        `[Call] group call ${callId}: the relay states no seat count (a relay older than its others field) - waiting for a pairing, an empty room cannot be told`
      );
      return false;
    }
    if (others > 0) {
      appendLog(`[Call] group call ${callId}: answered, ${others} other seat(s) held in the room`);
      return false;
    }
    // `others: 0` is the replica's word about ITS room. A caller handed to this replica by a release
    // has not re-joined yet (its socket was closed with a token), so the room reads empty while the
    // call is alive - and the replica cannot tell the two apart. The server can: a call whose room
    // emptied is marked over (the relay's own statement), and one that is not is still the caller's.
    const groupId = this.currentGroupId;
    const stillHeld =
      groupId !== null && (await this.findOngoingGroupCall(groupId))?.callId === callId;
    // The ask took a round trip: a call that ended or changed meanwhile is nothing to decide on.
    if (this.currentCallId !== callId || get(this.callState) === 'idle') return true;
    if (stillHeld) {
      this.waitsForCaller = true;
      this.publishWaitingForCaller();
      appendLog(
        `[Call] group call ${callId}: answered into an empty room (others=0) but the server still holds the call - its caller may be handed to this replica, waiting for the pairing`
      );
      return false;
    }
    appendLog(
      `[Call] group call ${callId}: answered into an EMPTY room (others=0) - every other participant already left, the call ends here`
    );
    showToast(m.call_group_already_over(), 'info');
    this.endCall(true);
    return true;
  }

  /**
   * Tells this account's other devices, and every system-surface ring (WP-XP-5), that the call was
   * answered here. NOT AWAITED by the join: the one thing that reads the MLS notice is a SIBLING
   * device still ringing this call (`handleCallSignal`, `callMsg.answered`), whose ring stops when it
   * lands - nothing on the caller or in the record waits for it, and the server's ring-end stops the
   * system surfaces on its own path. Awaited, it held the media path 0.3-0.7 s. A notice that fails
   * leaves those siblings ringing until their window closes, so it is said at ERROR.
   */
  private announceAnswered(groupId: string, callId: string): void {
    const sentAt = performance.now();
    this.sendCallSignal(groupId, mkCallAnswered(callId, this.mlsService.getDeviceId())).then(
      () =>
        appendLog(
          `[Call] answered notice sent to our other devices: ${Math.round(performance.now() - sentAt)} ms`
        ),
      (e: unknown) =>
        appendLog(
          `[Call] ERROR answered notice for ${callId} not sent - our other devices keep ringing until their window closes: ${String(e)}`
        )
    );
    void this.endServerRing(groupId, callId, 'answered');
  }

  /**
   * Ends the active call and optionally notifies the group via MLS.
   *
   * @param reason Why a call that was never answered ended (typed, sent on the hangup). Left out,
   *   it is inferred from what this device was doing: a ring refused is 'declined', a ring the user
   *   abandoned is 'cancelled'. A call whose media connected carries none. A 1:1 call whose
   *   callee answered (or reached the room, `peerArrived`) but whose media NEVER connected is
   *   `not-connected`, whatever `reason` says, read from THIS device's `connectedAt`.
   * @param remoteOrigin True when the OTHER party ended it (its MLS hangup). A device that was in
   *   the 1:1 call still writes its own record, from its own facts, so the record cannot depend on
   *   whether the relay's `PeerLeft` or the MLS hangup arrives first, nor on the other side's
   *   build; any other device leaves the record to the signal path, which has that frame.
   * @param failed True when this end is a FAILURE (a terminal failure, a lost seat, ICE failed),
   *   never a person's hangup: a `not-connected` record then says the connection could not be made.
   * @param ownRecord False when this device must write no call record of its own: it LEFT the
   *   conversation (removed from the group), and a record would land in a thread it is out of.
   */
  public endCall(
    notify: boolean = true,
    reason?: CallEndReason,
    remoteOrigin: boolean = false,
    failed: boolean = false,
    ownRecord: boolean = true
  ) {
    const groupId = this.currentGroupId;
    const callId = this.currentCallId;
    // Guard against double-calls: if cleanup already ran - or the call is already showing its
    // ended summary - do not re-enter. A peer-to-peer hangup arrives TWICE (the MLS `call_hangup`
    // and the relay's `PeerLeft`), and a second pass would write a second "call ended" message.
    const state = get(this.callState);
    if (state === 'idle' || state === 'ended') return;
    if (callId) this.endedCallIds.add(callId);
    // A KEY WAIT STILL RUNNING is taken off the call here, not by the summary's cleanup. If a hangup
    // notice is to leave, it is held behind that wait's proof - sent at the group's current epoch,
    // never at one the caller may have left - and the wait goes on for it alone; otherwise it stops.
    const pendingWait = this.callGroupWait;
    this.callGroupWait = null;
    const holdNotice = notify && pendingWait !== null && !pendingWait.settled;
    if (pendingWait && !holdNotice) pendingWait.stop();
    // Priority in the drain serves a live call only: the held notice waits without it.
    if (holdNotice) pendingWait?.releaseLead();
    // Captured BEFORE cleanup: 'calling' means nobody answered yet (ring cancellation).
    const wasCalling = state === 'calling';
    // Typed, and only for a call nobody answered: incoming = a ring this device refused; calling =
    // a ring someone was actually rung by (a call that failed before its invite rang nobody), AND
    // whose callee never reached the room: `peerArrived` means it ANSWERED and the media had not
    // connected yet, which is an answered call (a duration), not an unanswered one.
    // A 1:1 call ANSWERED (the callee tapped, or the relay paired the two) whose media never
    // connected did not happen: it is written `not-connected`, never as an answered call with a
    // duration (2026-11-22: 27 s of "Connexion..." then a record that read "answered"). Both ends
    // compute it from their own connection, and the hangup carries it to the other.
    const inOneToOne = !this.groupCall && (state === 'incall' || (wasCalling && this.peerArrived));
    const neverConnected = inOneToOne && get(this.connectedAt) === null;
    const outcome: CallEndReason | undefined =
      state === 'incoming'
        ? (reason ?? 'declined')
        : wasCalling && this.inviteSent && !this.peerArrived
          ? (reason ?? (notify ? 'cancelled' : 'not-answered'))
          : neverConnected
            ? 'not-connected'
            : undefined;
    // No typed outcome is one of TWO facts, and the log names which: a ring that never left (a
    // call that failed before its invite: still `calling`, nobody arrived) rang nobody; anything
    // else was ANSWERED. One label for both read as a doubt on every answered call (#2706).
    const ended = outcome ?? (wasCalling && !this.peerArrived ? 'unrung' : 'answered');
    appendLog(
      `[Call] ending call ${callId} state=${state} outcome=${ended} notify=${notify} remote=${remoteOrigin} failed=${failed}`
    );
    // The ringback stops FIRST, with the outcome as its reason: declined, busy, cancelled, not
    // answered (the window closed, or the setup failed after the invite).
    this.ringWindowOpen = false;
    this.syncRingingOut(`the call ends (outcome=${ended})`);
    // The ended summary is not a reconnection, and a resume must not be attempted behind it.
    this.clearResumeTimer();
    this.reconnecting.set(false);
    // ONE ACT, ONE INSTANT: this device ending the call is the event, so its clock HERE is the
    // event's time - taken once, and carried by both the hangup frame every member dates the record
    // by and this device's own record, so the two cannot disagree.
    const endedAt = Date.now();
    // The record is written AT THE ACT, never held for the send (a catch-up gate or an epoch barrier
    // can hold it for minutes, and a kill meanwhile would leave the row unfinalised); the server's
    // acceptance is patched in once the send answers (`onCallEndAnswered`).
    let hangup: Promise<EventTime | null> = Promise.resolve(null);
    // A GROUP call's room, as the relay last said it: whether other users still hold seats, and
    // whether this device leaving it leaves it EMPTY - which its hangup says, so a member still rung
    // for a room nobody is in stops ringing. A device that never sat in the room (a decline, a
    // setup that failed before its join) claims nothing.
    const othersInRoom = this.groupCall ? this.room.count : 0;
    const roomEmpty = this.groupCall && this.room.leavesEmpty;
    /** This device's id for the hangup - none when the service may no longer send. */
    let ownDeviceId: string | null = null;
    if (notify && groupId && callId) {
      try {
        ownDeviceId = this.mlsService.getDeviceId();
      } catch (e: unknown) {
        if (!(e instanceof CallServiceRetiredError)) throw e;
        appendLog(`[Call] WARN hangup of ${callId} not sent - ${e.message}`);
      }
    }
    if (ownDeviceId !== null && groupId && callId) {
      const frame = this.callSignalFrame(mkCallHangup(callId, ownDeviceId, outcome, roomEmpty));
      const send = () => this.sendMlsNotification(groupId, frame, endedAt);
      if (holdNotice && pendingWait) {
        appendLog(
          `[Call] hangup notice of ${callId} held until its group is proven current - the screen and the record do not wait`
        );
        this.heldHangups.set(callId, {
          wait: pendingWait,
          caller: this.incomingCallerId,
          group: this.groupCall || this.incomingKind === 'group',
        });
      }
      /** Whether the held notice is still owed: not dropped, never sent twice. */
      const stillHeld = () => {
        if (this.heldHangups.get(callId)?.wait !== pendingWait) return false;
        this.heldHangups.delete(callId);
        return true;
      };
      hangup = (
        holdNotice && pendingWait
          ? pendingWait.proof.then(
              () => (stillHeld() ? send() : null),
              (e: unknown) => {
                if (stillHeld()) {
                  const ended =
                    e instanceof CallGroupSessionEndedError || e instanceof MlsSessionEndedError;
                  appendLog(
                    `[Call] ${ended ? 'WARN' : 'ERROR'} hangup notice of ${callId} not sent - its group was never proven current: ${String(e)}`
                  );
                }
                return null;
              }
            )
          : send()
      ).catch((e: unknown) => {
        console.error(
          `[Call] hangup of ${callId} not sent - its record carries no server time: ${String(e)}`
        );
        return null;
      });
      // WP-XP-5: stop the system-surface rings on every device (cancelled before pickup,
      // or a late ring after the call ended). In a GROUP call (WP-C11) the CALLER's ring-end stops
      // every member's ring, so it is not sent while other participants are still in the call: a
      // member still ringing may join them. A member's own ring-end stops only that member's
      // devices on the server, as a decline should.
      if (othersInRoom > 0) {
        appendLog(
          `[Call] group call ${callId}: ${othersInRoom} participant(s) still in the room - no ring-end, the members still rung may join them`
        );
      } else {
        if (roomEmpty) {
          appendLog(
            `[Call] group call ${callId}: this device leaves the room empty - said on its hangup`
          );
        }
        // `room-empty` (WP-GC7) names the fact that closed the ring: the answered call's last
        // participant left. The server decides what it reaches (the caller's: every member).
        void this.endServerRing(
          groupId,
          callId,
          wasCalling && !this.peerArrived ? 'cancelled' : roomEmpty ? 'room-empty' : 'ended'
        );
      }
    }
    if (ownRecord && groupId && callId && (!remoteOrigin || inOneToOne)) {
      // The one record writer, told WHY the call ended. A call that failed before its invite
      // (initiate refused, no ICE servers, no microphone) rang nobody: no outcome, no record.
      // The starter is the caller: the one who rang THIS device (`incomingCallerId`, kept through
      // the answered call), or this account when it placed the call.
      const starterId = this.incomingCallerId ?? undefined;
      const notifier = this.chatNotifier;
      const recorded = Promise.resolve(
        notifier?.onCallEnded(
          groupId,
          callId,
          { timestamp: new Date(endedAt), ownAct: true, awaitsServerTime: notify },
          outcome,
          starterId,
          outcome === 'not-connected' && failed
        )
      );
      // After the row exists: a patch that ran first would find nothing to patch.
      void Promise.all([recorded, hangup]).then(([, sent]) => {
        if (sent?.serverTimestamp !== undefined) {
          return notifier?.onCallEndAnswered?.(groupId, callId, sent.serverTimestamp);
        }
        if (notify) notifier?.onCallEndUnsent?.(callId);
      });
    }

    // The call is over from here: a microphone the system gives back during the summary is no
    // longer news for anyone. Nor is the link: the camera's ladder stops reading it.
    this.stopWatchingMicrophone();
    this.stopVideoQuality();
    // A ring that ended unanswered: its peer connection never met a peer, and has no report to
    // write - closed now rather than when the summary closes.
    this.closeRingPeerConnection('the ring ended unanswered');

    // Show the "ended" summary screen briefly (1.5 s) so the user sees the call
    // duration and result before the overlay disappears (P4).
    if (get(this.callState) === 'incall' || get(this.callState) === 'calling') {
      // Read NOW, while the peer connection and the worker are alive: `cleanup` releases both
      // when the summary closes.
      this.writeEndReport();
      this.endedAt.set(Date.now());
      const wasConnected = get(this.callState) === 'incall';
      this.callState.set('ended');
      // `ended` releases the call's hold on the app's sound (callSoundGate), so the closing sound is
      // played AFTER it, and only for a call that was connected (a ring cancelled has nothing to close).
      if (wasConnected) {
        appendLog('[Call] the call is over - the call-end sound');
        playAppSound('callEnd');
      }
      this.clearEndedSummaryTimer();
      this.endedSummaryTimer = window.setTimeout(() => {
        this.endedSummaryTimer = null;
        if (get(this.callState) === 'ended') {
          this.cleanup();
        }
      }, 1_500);
    } else {
      // incoming → declined: no summary, go straight to idle.
      this.cleanup();
    }
  }

  /**
   * Terminates a call that hit a non-recoverable transport failure: a media path that never
   * connected, or one whose reconnection budget ran out (signalling resumes, ICE restarts - a
   * network blip alone is resumed, never ended here). Without this, a dead media path
   * left the UI stuck "in call" on a frozen stream. No-op once the call is already
   * idle, so overlapping failure events (ICE + connection both fire `failed`) only
   * tear down once. It DOES send the MLS hangup: in a 1:1 call the other party's ring stops and its
   * record row is finalized by it; in a group call it says this member left.
   */
  private failCall(reason: string, cause?: Error): void {
    const state = get(this.callState);
    // A call already over (idle, or showing its ended summary) cannot fail: a late step saying so
    // would only print a second, false "terminal failure" and a toast.
    if (state === 'idle' || state === 'ended') return;
    appendLog(`[Call] terminal failure: ${reason} - ending call`);
    // A TYPED cause reads as its own sentence (`describeCallFailure`); anything else is a transport
    // failure, the connection lost.
    showToast(cause ? describeCallFailure(cause) : m.call_connection_lost(), 'error');
    // The hangup goes out: the other party's row is finalized by it, and its ring (if any) stops.
    this.endCall(true, 'not-answered', false, true);
  }

  /**
   * Why a call that NEVER connected failed, when this side knows more than "connection lost": the
   * server withheld the relay, so only a direct path could have worked. Undefined otherwise - the
   * generic sentence then stands, which is the truth for a call whose relay was offered.
   */
  private neverConnectedCause(): CallRelayWithheldError | undefined {
    return this.turnWithheldCode ? new CallRelayWithheldError(this.turnWithheldCode) : undefined;
  }

  /**
   * The device id of the claim this service published and has not yet cleared. Remembered so the
   * clear never depends on the session: a retired service (account switch, sign-out) cannot read
   * `mlsService`, yet its claim must still be cleared.
   */
  private presenceClaimDevice: string | null = null;

  /**
   * Publishes Redis-backed call presence so sibling devices can detect an active call. One claim at
   * call start, one clear at call end; the server believes a claim only while this device's socket
   * is online, so no heartbeat is needed.
   */
  private syncCallPresence(active: boolean): void {
    let deviceId: string | null;
    if (active) {
      try {
        deviceId = this.mlsService.getDeviceId();
      } catch (e: unknown) {
        // A retired service's presence is not published: the session may hold another account now.
        if (!(e instanceof CallServiceRetiredError)) throw e;
        appendLog(`[Call] WARN call presence (active=true) not published - ${e.message}`);
        return;
      }
      if (!deviceId?.trim()) return;
      this.presenceClaimDevice = deviceId;
    } else {
      // The clear runs even when retired: it uses the remembered device, not the session.
      deviceId = this.presenceClaimDevice;
      this.presenceClaimDevice = null;
      if (!deviceId) return;
    }

    void publishCallPresence({
      deviceId,
      active,
      callId: active ? (this.currentCallId ?? undefined) : undefined,
      groupId: active ? (this.currentGroupId ?? undefined) : undefined,
    }).catch((e: unknown) => {
      // A presence write that never landed is what leaves a sibling believing this device is in a call.
      const message = String(e);
      appendLog(`[Call] WARN call presence (active=${active}) not published - ${message}`);
      Log.w('CallService', `call presence (active=${active}) not published: ${message}`);
    });
  }

  /** The pending close of the ended summary; cleared by `cleanup` so it cannot cut a LATER call's summary short. */
  /** The call whose end already wrote the in-app log (see `cleanup`). */
  private callEndFlushedFor: string | null = null;
  private endedSummaryTimer: number | null = null;

  private clearEndedSummaryTimer(): void {
    if (this.endedSummaryTimer !== null) {
      window.clearTimeout(this.endedSummaryTimer);
      this.endedSummaryTimer = null;
    }
  }

  private cleanup() {
    this.clearEndedSummaryTimer();
    // Any setup still awaiting belongs to the call ending here (`assertSetupLive`).
    this.callSetupSeq += 1;
    // Read before the reset below: only a call that connected owes a final worker report.
    const wasConnected = get(this.connectedAt) !== null;
    const endedCallId = this.currentCallId;
    const fiveSecondReportRan = this.e2eReportFired;
    this.e2eReportFired = false;
    for (const leg of this.legs.values()) {
      this.resetE2eEvidence(leg);
      this.stopCallReports(leg);
      leg.reportInFlight = null;
      leg.lastSnapshot = null;
    }
    this.e2eProven.set(false);
    this.clearRingTimer();
    this.clearResumeTimer();
    // A join still waiting for its group stops here: its lead on the drain ends with the call.
    this.callGroupWait?.stop();
    this.callGroupWait = null;
    this.tapAt = null;
    this.nativeTapAt = null;
    this.connectingWaitsFor.set(null);
    this.screenShapesTimed.clear();
    this.ringStartAt = null;
    this.answeredAt = null;
    this.ringMs = null;
    this.connectMs = null;
    this.inviteSent = false;
    this.ringWindowOpen = false;
    this.peerArrived = false;
    this.resumeToken = null;
    this.room.reset();
    this.signallingLost = false;
    this.resumeAttempts = 0;
    this.resumeInFlight = false;
    this.signalQueue = Promise.resolve();
    this.reconnecting.set(false);
    this.peerLost.set(false);
    this.removeBackgroundHandler();
    this.syncCallPresence(false);
    this.callState.set('idle');
    this.currentCallId = null;
    this.currentGroupId = null;
    this.incomingCallerId = null;
    this.incomingKind = null;
    this.selfUserId = null;
    // Late participants' key waits belong to this call: settled now, never answered in the next.
    this.keyEpochWatch?.abort();
    this.keyEpochWatch = null;
    this.groupRemovalWatch?.abort();
    this.groupRemovalWatch = null;
    this.sendHeld = false;
    this.sendHeldReported = false;
    this.laggingEpochReading = null;
    this.flushHoldRepeats();
    for (const w of this.rollWaits) w.reject(new CallSetupAbandonedError('a key rollover'));
    this.rollWaits.clear();
    for (const abandon of this.receiveKeyWaits) abandon();
    this.dropCallKeys();
    this.keyMismatchShown = false;
    this.currentRoomToken = null;
    this.handedOff = false;
    this.waitsForCaller = false;
    this.publishWaitingForCaller();
    this.iceServers = null;
    this.turnWithheldCode = null;
    this.incomingHasVideo = false;
    this.callHasVideo = false;
    this.stopVideoQuality();
    this.cameraBusy = false;
    this.offPending = false;
    this.videoCodecUnexpectedLogged = false;
    this.negotiatedCodecMismatchLogged = false;
    this.cameraFacing.set('user');
    this.canSwitchCamera.set(false);
    this.isVideoOff.set(true);

    this.stopWatchingMicrophone();
    // Before the capture stops: its end-of-call cost line, then the pipeline and its context.
    this.micSwitch?.close();
    this.micSwitch = null;
    this.noiseSuppression.set(initialNoiseSuppressionView());
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
    this.localStreamStore.set(null);

    for (const leg of this.legs.values()) {
      leg.pc?.close();
      leg.pc = null;
    }
    this.legs.clear();
    // The relay's seat goes back (the proxy prunes it after 30 s otherwise), not awaited: the call
    // is over for this device, and a refusal is logged by the room.
    const relay = this.relay;
    this.relay = null;
    this.roomMode = 'p2p';
    if (relay) {
      void relay
        .leave()
        .then((others) => {
          appendLog(
            `[Call] relay seat given back (${others === null ? 'count unknown' : `${others} other seat(s)`})`
          );
        })
        .catch((err: unknown) => {
          appendLog(`[Call] ERROR the relay seat could not be given back: ${String(err)}`);
        });
    }
    this.groupCall = false;
    this.isGroupCall.set(false);
    this.groupTiles.set([]);
    this.remoteAudioMix.set(null);
    if (this.signaledWs) {
      this.signaledWs.close();
      this.signaledWs = null;
    }
    // A key wait still pending belongs to this call: settled now, never by its timer in the next.
    this.abandonWorkerKeyWait?.();
    if (this.encryptionWorker) {
      const worker = this.encryptionWorker;
      this.encryptionWorker = null;
      this.workerKeyReady = null;
      this.workerKeyApplied = false;
      // The counters die with the worker, so the final report is asked BEFORE it goes.
      if (wasConnected)
        void this.askE2eReport(`call end, call=${endedCallId ?? '?'}`, worker)
          .then((report) => {
            if (report) {
              appendLog(
                describeE2eReport(
                  report,
                  readE2eEngineFacts(),
                  fiveSecondReportRan,
                  this.transformEpoch
                )
              );
            }
          })
          .finally(() => worker.terminate());
      else worker.terminate();
    }

    this.remoteStream.set(null);
    this.remoteStreams.set(new Map());
    this.connectedAt.set(null);
    this.endedAt.set(null);
    // Once per call, after the cleanup's own lines: `cleanup` has several call sites and may run
    // twice for one call.
    if (endedCallId !== null && endedCallId !== this.callEndFlushedFor) {
      this.callEndFlushedFor = endedCallId;
      void flushAppLogAtMilestone('call end');
    }
  }

  /**
   * `POST /api/calls/ring`: opens the server's answer window for this room (G1), then fans out the
   * cleartext ring (WP-XP-5: call_ring for Android CallStyle, APNs VoIP for iOS CallKit). The
   * fan-out stays best-effort on the server - a device it cannot reach does not fail the request -
   * but the REQUEST is load-bearing: a refused or unreachable ring means no callee could ever get
   * a token, so it throws and the call ends.
   */
  private async triggerServerRing(groupId: string, callId: string, hasVideo: boolean) {
    const { historyUrl } = resolveMlsPublicUrls();
    const url = new URL('/api/calls/ring', historyUrl);
    const res = await apiFetch(url.toString(), {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupId, callId, hasVideo }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new CallInitiateError(
        'ring',
        res.status,
        `calls/ring failed (${res.status})${detail ? `: ${detail}` : ''}`,
        refusalCodeOf(detail)
      );
    }
    appendLog('[Call] server ring sent - answer window open');
  }

  /**
   * `GET /api/calls/answered-on-ring`: how long a callee who answered on the native ring may still
   * join this room, or `null` (nobody is on the way). Throws on a transport failure or a refusal.
   */
  private async fetchAnsweredOnRing(groupId: string, roomId: string): Promise<number | null> {
    const { historyUrl } = resolveMlsPublicUrls();
    const url = new URL('/api/calls/answered-on-ring', historyUrl);
    url.searchParams.set('groupId', groupId);
    url.searchParams.set('roomId', roomId);
    const res = await apiFetch(url.toString(), { credentials: 'include' });
    if (!res.ok) throw new Error(`calls/answered-on-ring answered ${res.status}`);
    const body = (await res.json()) as { waitMs?: unknown };
    return typeof body.waitMs === 'number' && Number.isFinite(body.waitMs) ? body.waitMs : null;
  }

  /**
   * Stops the system-surface rings on every member device (WP-XP-5): POST /api/calls/ring-end.
   * `reason`: 'answered' (someone picked up), 'cancelled' (caller gave up before pickup),
   * 'ended' (call over), 'room-empty' (a GROUP call's last participant left, WP-GC7). Best-effort -
   * the 60s local timeout covers a lost signal.
   */
  private async endServerRing(
    groupId: string,
    callId: string,
    reason: 'answered' | 'cancelled' | 'ended' | 'room-empty'
  ) {
    try {
      const { historyUrl } = resolveMlsPublicUrls();
      const url = new URL('/api/calls/ring-end', historyUrl);
      await apiFetch(url.toString(), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupId, callId, reason }),
      });
    } catch (e) {
      appendLog(`[Call] ring-end error: ${String(e)}`);
    }
  }

  /**
   * Asks chat-delivery-service to create a new call room.
   * Returns the server-generated `roomId` and a signed `roomToken` proving group membership.
   * `video` and {@link GROUP_CALL_VERSION} let the server open a GROUP call (WP-GC2): its seat cap
   * depends on the kind, and it refuses a group call to a build that does not declare the mesh. A
   * 1:1 call reads neither.
   */
  private async fetchInitiateCall(
    groupId: string,
    video: boolean
  ): Promise<{ roomId: string; roomToken: string; ringTimeoutMs: number }> {
    const { historyUrl } = resolveMlsPublicUrls();
    const url = new URL('/api/calls/initiate', historyUrl);
    const res = await apiFetch(url.toString(), {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupId, video, groupCallVersion: GROUP_CALL_VERSION }),
    });
    if (!res.ok) {
      // THE STATUS CROSSES THE THROW, and the body stays in the message for the log. Spelling the
      // status into the sentence made the only consumer read it back out with `msg.includes(...)`
      // to tell one refusal from another - see `CallInitiateError`.
      const detail = await res.text().catch(() => '');
      throw new CallInitiateError(
        'initiate',
        res.status,
        `calls/initiate failed (${res.status})${detail ? `: ${detail}` : ''}`,
        refusalCodeOf(detail)
      );
    }
    return res.json() as Promise<{ roomId: string; roomToken: string; ringTimeoutMs: number }>;
  }

  /**
   * Fetches a room access token for an existing room (used by call recipients).
   * The room ID comes from the MLS CallInvite message sent by the initiator.
   */
  private async fetchRoomToken(groupId: string, roomId: string): Promise<string> {
    const { historyUrl } = resolveMlsPublicUrls();
    const url = new URL('/api/calls/room-token', historyUrl);
    url.searchParams.set('groupId', groupId);
    url.searchParams.set('roomId', roomId);
    // A group call's token goes only to a build that declares the mesh (WP-GC2).
    url.searchParams.set('groupCallVersion', String(GROUP_CALL_VERSION));
    const res = await apiFetch(url.toString(), { method: 'GET', credentials: 'include' });
    if (!res.ok) {
      // Typed, as the initiate's refusal is: a 410 HERE (ring window closed) is told as "this call
      // is over" by `describeCallFailure`, which reads the step and the status, never the message.
      const detail = await res.text().catch(() => '');
      throw new CallInitiateError(
        'room-token',
        res.status,
        `calls/room-token failed (${res.status})${detail ? `: ${detail}` : ''}`,
        refusalCodeOf(detail)
      );
    }
    const data = (await res.json()) as { roomToken: string };
    return data.roomToken;
  }

  /** The ICE servers of a call, and the server's code when it withheld the TURN relay. */
  private adoptIceServers(ice: FetchedIceServers): void {
    this.iceServers = ice.iceServers;
    this.turnWithheldCode = ice.turnWithheldCode;
  }

  /**
   * Fetches short-lived TURN credentials from chat-delivery (Bearer auth, same as /api/mls). RETURNS
   * what it learned and sets nothing: on the callee it runs beside other steps, and an answer landing
   * after its call ended must not leave a withheld-relay code on the service for the next call.
   */
  private async fetchIceServers(groupId: string, callId: string): Promise<FetchedIceServers> {
    const { historyUrl } = resolveMlsPublicUrls();
    const url = new URL('/api/calls/ice-servers', historyUrl);
    url.searchParams.set('groupId', groupId);
    url.searchParams.set('callId', callId);

    appendLog(`[Call] fetching ICE servers for group=${groupId}`);

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 12_000);
    let res: Response;
    try {
      res = await apiFetch(url.toString(), {
        method: 'GET',
        credentials: 'include',
        signal: controller.signal,
      });
    } catch (e) {
      const msg = String(e);
      appendLog(`[Call] ICE servers request failed: ${msg}`);
      throw e;
    } finally {
      window.clearTimeout(timeout);
    }

    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.text()).slice(0, 200);
      } catch (error) {
        Log.d(
          'CallService',
          'ICE servers error body unreadable - the status line below carries the failure',
          error
        );
      }
      appendLog(`[Call] ICE servers HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
      // Typed like the other setup steps: the kill switch (`CALLS_DISABLED`) is an answer the reader
      // is told as such, read from the code. A spent relay budget is NOT a refusal: see below.
      throw new CallInitiateError(
        'ice-servers',
        res.status,
        `Failed to fetch ICE servers: ${res.status}${detail ? ` - ${detail}` : ''}`,
        refusalCodeOf(detail)
      );
    }

    const data = (await res.json()) as {
      iceServers?: IceServerConfig[];
      turn?: { status?: string; code?: string };
    };
    const servers = data.iceServers ?? [];
    // TURN WITHHELD, CALL STILL ON (B7). The server answers STUN only when the month's relay budget
    // is spent or its meter cannot be read: a call between two reachable peers needs no relay, so
    // refusing it would fail calls that cost nothing. Said loudly - a call that then cannot connect
    // will be the one behind a NAT, and this line is what explains it.
    let turnWithheldCode: string | null = null;
    if (data.turn?.status === 'unavailable') {
      turnWithheldCode = data.turn.code ?? 'no code';
      // TURN OFF BY CONFIGURATION is the owner's choice and said at info; any other withheld relay
      // is an outage the server is already accusing, and said as one.
      appendLog(
        turnWithheldCode === TURN_DISABLED_CODE
          ? '[Call] TURN relay disabled by the server (TURN_DISABLED) - direct path only'
          : `[Call] ERROR: TURN relay withheld by the server (${turnWithheldCode}) - direct path only`
      );
    }

    if (servers.length === 0) {
      appendLog('[Call] ICE servers: empty response');
      throw new Error('No ICE servers returned');
    }

    const mapped = servers.map((s) => ({
      urls: s.urls,
      username: s.username,
      credential: s.credential,
    }));

    // EVERY url, not a preview: the relay is listed LAST, so a cut at two hid it, and a reading of a
    // call could not tell "no TURN configured" from "TURN configured and unused". The query
    // (`?transport=`) is dropped; no credential is in a url.
    const urlPreview = mapped
      .flatMap((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]))
      .map((u) => (typeof u === 'string' ? u.split('?')[0] : u))
      .join(', ');
    appendLog(
      `[Call] ${mapped.length} ICE server(s) (direct first, TURN relay last): ${urlPreview}`
    );

    return { iceServers: mapped, turnWithheldCode };
  }

  /**
   * Applies one remote description under perfect negotiation (W3C WebRTC section 10.5): an offer
   * that collides with our own is dropped by the impolite side and wins on the polite side, where
   * `setRemoteDescription` rolls our offer back implicitly. Every applied offer is answered.
   */
  private async handleRemoteDescription(leg: CallLeg, sdp: WireDescription): Promise<void> {
    const pc = leg.pc;
    if (!pc) {
      appendLog(`[Call]${leg.tag} remote ${sdp.type} with no peer connection - dropped`);
      return;
    }
    if (sdp.type === 'answer') {
      if (pc.signalingState !== 'have-local-offer') {
        // The answer to an offer this side rolled back for a newer restart: nothing to apply it to.
        appendLog(
          `[Call]${leg.tag} answer to offer #${sdp.seq ?? '?'} with no offer of ours pending (signaling=${pc.signalingState}) - dropped`
        );
        return;
      }
      if (sdp.seq !== undefined && sdp.seq !== leg.pendingOfferSeq) {
        // An answer to an EARLIER offer (one rolled back after its socket died), arriving while a
        // newer one is pending: applied, it would pair the new offer with a stale answer.
        appendLog(
          `[Call]${leg.tag} answer to offer #${sdp.seq} while offer #${leg.pendingOfferSeq ?? '?'} is pending - stale, dropped`
        );
        return;
      }
      if (sdp.seq === undefined) {
        // A client older than the offer numbering: matched by signaling state alone, as before.
        appendLog('[Call] unnumbered answer (older client) - applied to the pending offer');
      }
    }
    const collision = sdp.type === 'offer' && (leg.makingOffer || pc.signalingState !== 'stable');
    leg.ignoreOffer = !leg.polite && collision;
    if (leg.ignoreOffer) {
      appendLog(`[Call]${leg.tag} offer collision - the impolite side keeps its own offer`);
      return;
    }
    await pc.setRemoteDescription({ type: sdp.type, sdp: sdp.sdp });
    if (sdp.type === 'offer' && (sdp.seq ?? 1) === 1) {
      void flushAppLogAtMilestone('first offer received');
    }
    await this.flushPendingRemoteIceCandidates(leg);
    if (sdp.type === 'answer') {
      leg.pendingOfferSeq = null;
      leg.restartOfferEpoch = null;
    }
    if (leg.iceRestarts > 0) leg.packetsAtRestart = inboundAudioPackets(pc);
    if (sdp.type === 'offer') {
      // The initiator's offer is what a restart request asked for; an offer of ours it collided
      // with on this (polite) side was rolled back by `setRemoteDescription`.
      leg.restartRequestEpoch = null;
      leg.pendingOfferSeq = null;
      await pc.setLocalDescription();
      appendLog(
        `[Call]${leg.tag} answer to offer #${sdp.seq ?? '?'} (${pc.localDescription?.sdp?.length ?? 0} bytes) -> peer`
      );
      this.sendSignal({ type: 'Answer', sdp: wireDescription(pc.localDescription, sdp.seq) }, leg);
    }
    await configureCallAudioSenders(pc, this.callHasVideo, appendLog);
  }

  /**
   * Counts one candidate the other party trickled here (`cands_in=` of the report), once, as it
   * ARRIVES - a buffered one is not counted again when it is applied - and names the first of each
   * type with its transport, never its address. An end-of-candidates marker is not a candidate.
   */
  private countRemoteCandidate(leg: CallLeg, init: RTCIceCandidateInit): void {
    if (!init.candidate) return;
    const kind = iceCandidateKindOf(init.candidate);
    if (!kind) {
      appendLog(`[Call]${leg.tag} WARN a remote ICE candidate names no known type - not counted`);
      return;
    }
    if (countCandidate(leg.candsIn, kind.type)) {
      appendLog(
        `[Call]${leg.tag} first remote ${kind.type} candidate (${kind.protocol}, ice=${leg.pc?.iceConnectionState ?? 'no-pc'})`
      );
    }
  }

  /** Queues or applies a trickle ICE candidate from the leg's other party. */
  private async addRemoteIceCandidate(leg: CallLeg, init: RTCIceCandidateInit): Promise<void> {
    const pc = leg.pc;
    if (!pc) return;

    const isEnd = !init.candidate;
    if (!pc.remoteDescription) {
      if (!isEnd) {
        leg.pendingRemoteIceCandidates.push(init);
        const n = leg.pendingRemoteIceCandidates.length;
        if (n <= 3 || n % 50 === 0) {
          appendLog(`[Call]${leg.tag} ICE candidate buffered (${n}, waiting for remote SDP)`);
        }
      }
      return;
    }

    try {
      await pc.addIceCandidate(isEnd ? null : new RTCIceCandidate(init));
      if (isEnd) {
        appendLog(`[Call]${leg.tag} remote ICE end-of-candidates`);
      }
    } catch (e) {
      // A candidate for the offer we just ignored (impolite side, collision) is expected to fail;
      // anything else is a defect and is named.
      if (!leg.ignoreOffer) {
        appendLog(`[Call]${leg.tag} addIceCandidate failed: ${String(e)}`);
      }
    }
  }

  private async flushPendingRemoteIceCandidates(leg: CallLeg): Promise<void> {
    const pc = leg.pc;
    if (!pc?.remoteDescription || leg.pendingRemoteIceCandidates.length === 0) return;

    const pending = leg.pendingRemoteIceCandidates.splice(0);
    appendLog(`[Call]${leg.tag} applying ${pending.length} buffered ICE candidate(s)`);
    for (const init of pending) {
      await this.addRemoteIceCandidate(leg, init);
    }
  }

  /**
   * Joins the call's room the way its token says (`roomMode`): the call socket for a mesh,
   * the Cloudflare relay's proxy for a call through it. The one seam both flavours enter by.
   */
  private joinRoom(roomId: string, seq: number): Promise<void> {
    if (this.roomMode === 'cloudflare') return this.joinRelayRoom(roomId, seq);
    return this.connectSignalling(roomId, seq);
  }

  /**
   * Takes this device's seat in the Cloudflare relay's room (WP-GC4 client): the connection is made
   * and this device's tracks are added with their encrypt transforms in THIS task, then the proxy
   * seats, pushes and pulls whoever is there. No socket exists in such a call, so nothing here can
   * resume one: the room's failure is {@link onRelayFailed}, once. Resolves once the join settled.
   */
  private async joinRelayRoom(callId: string, seq: number): Promise<void> {
    appendLog(`[Call] joining the Cloudflare relay room of ${callId}`);
    const token = this.currentRoomToken;
    const self = this.selfUserId;
    if (!token || !self || !this.localStream || !this.iceServers) {
      throw new CallE2eSetupError(
        `the relay room needs a token, a user, a microphone and ICE servers (${token ? 'token' : 'no token'}, ${self ? 'user' : 'no user'}, ${this.localStream ? 'media' : 'no media'}, ${this.iceServers ? 'ice' : 'no ice'})`
      );
    }
    const micSwitch = this.micSwitch;
    // The microphone goes out raw or through RNNoise, as on a mesh leg: the transform belongs to
    // the SENDER, so a later `replaceTrack` between the two keeps it in the path.
    const tracks = this.localStream
      .getTracks()
      .map((t) => (t.kind === 'audio' && micSwitch ? micSwitch.trackToSend() : t));
    this.transformEpoch += 1;
    const room = new CallRelayRoom(
      self,
      this.transformEpoch,
      { stream: this.localStream, tracks },
      createCallCloudflareApi(callId, token),
      this.relayOwner(callId)
    );
    this.relay = room;
    try {
      room.open();
    } catch (e) {
      this.relay = null;
      throw new CallE2eSetupError('a local track could not be sent encrypted to the relay', {
        cause: e,
      });
    }
    await room.join();
    this.assertSetupLive(seq, 'after the relay seat');
    appendLog(`[Call] relay room of ${callId} joined`);
  }

  /** What the relay room asks of this service: ITS transform attach, codec hold and screen state. */
  private relayOwner(callId: string): CallRelayRoomOwner {
    /** The room of THIS call: an event of a room replaced or ended since is dropped, named. */
    const current = (what: string): boolean => {
      if (this.relay && this.currentCallId === callId) return true;
      appendLog(`[Call] [cf] ${what} of call ${callId} after it ended - ignored`);
      return false;
    };
    return {
      createPeerConnection: () =>
        new RTCPeerConnection({
          iceServers: this.iceServers ?? [],
          iceTransportPolicy: CALL_ICE_TRANSPORT_POLICY,
        }),
      holdVideoCodec: (transceiver, kind) => this.holdVideoToVp8(transceiver, kind),
      attachSenderTransform: (scope, sender, kind, videoCodec, how) =>
        this.attachSenderTransform(scope, sender, kind, videoCodec, how),
      attachReceiverTransform: (scope, receiver, kind, videoCodec) =>
        this.attachReceiverTransform(scope, receiver, kind, videoCodec),
      senderCreated: (sender, track) => {
        // A track muted by the OS (or not producing yet) starts sending with no negotiation.
        track.onunmute = () => this.syncE2eProven();
        if (track.kind === 'audio') this.micSwitch?.attachSender(sender, 'relay');
      },
      cameraRefused: (track) => {
        appendLog(`[Call] [cf] the camera is not sent (VP8 not held): ${track.id}`);
        track.stop();
        this.isVideoOff.set(true);
      },
      onJoined: (others) => {
        if (!current('seat')) return;
        this.room.joined(others ?? undefined);
        this.markAnswered('this device took its seat in the relay');
      },
      onOthers: (others) => {
        if (current('seat count')) this.room.restated(others);
      },
      onTiles: (tiles) => {
        if (!current('tiles')) return;
        this.groupTiles.set(
          tiles.map((t) => ({
            userId: t.userId,
            stream: t.stream,
            micSuspended: false,
            connected: true,
          }))
        );
        const mix = new MediaStream();
        const streams: RemoteStreams = new Map();
        for (const t of tiles) {
          streams.set(t.userId, t.stream);
          for (const track of t.stream.getAudioTracks()) mix.addTrack(track);
        }
        this.remoteStreams.set(streams);
        this.remoteAudioMix.set(mix);
        if (tiles.length > 0) this.onRelayPeerArrived();
      },
      onConnectionState: (state) => {
        if (!current(`connection ${state}`) || state !== 'connected') return;
        const callState = get(this.callState);
        if (callState === 'calling' || callState === 'incoming') this.callState.set('incall');
        if (get(this.connectedAt) === null) {
          this.connectedAt.set(Date.now());
          void flushAppLogAtMilestone('first connection');
        }
      },
      onFailed: (error) => {
        if (current('failure')) this.onRelayFailed(error);
      },
    };
  }

  /**
   * The first media of another participant reached this device through the relay: the answer a mesh
   * reads from `PeerReady` - the ring is over, `ring_ms` closes.
   */
  private onRelayPeerArrived(): void {
    if (this.peerArrived) return;
    this.peerArrived = true;
    this.syncRingingOut('another participant is in the relay room');
    this.clearRingTimer();
    this.markAnswered('a participant is in the relay room');
  }

  /**
   * The relay room cannot go on (a refused seat or step, a failed connection): the call ends, said
   * from the proxy's refusal code when there is one (a full room, an unavailable relay), never from
   * its message.
   */
  private onRelayFailed(error: Error): void {
    appendLog(`[Call] ERROR the relay room failed: ${error.message}`);
    const cause = error.cause instanceof ApiRefusalError ? error.cause : error;
    this.failCall('relay room failed', cause);
  }

  /**
   * Opens the signalling socket (`/api/call`, the existing HTTPS origin - no port of its own) and
   * joins the call's PEER-TO-PEER room. Resolves once the relay has seated us; the peer connection
   * is built later, when `PeerReady` says the other party is there and which role this side plays.
   *
   * `joinToken` is the room token from chat-delivery for a first join, or this seat's resume token
   * when the socket is re-opened after a drop ({@link resumeSignalling}). A `Refused` answer
   * rejects with {@link CallSignallingRefusedError}; anything else is a transport failure.
   * `attemptTimeoutMs`, given for a resume, is one deadline for the socket to open AND be joined.
   */
  private async connectSignalling(
    roomId: string,
    seq: number,
    joinToken = this.currentRoomToken,
    attemptTimeoutMs?: number
  ) {
    // No socket for a suspended account: the edge refuses the upgrade, and a ladder must not knock.
    if (isAccountSuspended()) {
      appendLog('[Call] signalling WS not opened - the account is suspended');
      throw new AccountSuspendedError();
    }
    // `apiUrl.ts` owns this decision - see `resolveServiceUrl`.
    const callBaseUrl = resolveServiceUrl(
      (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_CALL_URL,
      ''
    );

    const wsBase = callBaseUrl.replace(/^https?:/, (m: string) =>
      m === 'https:' ? 'wss:' : 'ws:'
    );

    // A resume attempt has ONE deadline for the mint, the open AND the join. Its timer starts HERE,
    // before anything awaits, so a slow mint eats the attempt's own time and never extends it.
    let attemptExpired = false;
    let onAttemptExpired: (() => void) | undefined;
    const attemptTimer =
      attemptTimeoutMs === undefined
        ? undefined
        : window.setTimeout(() => {
            attemptExpired = true;
            onAttemptExpired?.();
          }, attemptTimeoutMs);
    const expired =
      attemptTimeoutMs === undefined
        ? undefined
        : new Promise<void>((resolve) => {
            const prior = onAttemptExpired;
            onAttemptExpired = () => {
              prior?.();
              resolve();
            };
          });

    // A single-use ticket in the URL (docs/wiki/services/socket-ticket.md); no token at all leaves the
    // canari_ws_token cookie (same-origin web) to authenticate. A FAILED MINT opens no socket: it is
    // thrown (typed, one ERROR from the mint) to the caller's own retry, and the access token is never
    // put in the URL. Never a retry with the token after the server refuses a ticket.
    let query = '';
    let token: string | undefined;
    try {
      // Bounded by the attempt's deadline too: a deadline that fires here skips the mint entirely.
      token = await withinDeadline(Promise.resolve(getToken()), expired);
    } catch {
      appendLog('[Call] signalling WS: no in-memory token, relying on canari_ws_token cookie');
    }
    if (token && !attemptExpired) {
      let ticket: string | undefined;
      try {
        ticket = await withinDeadline(
          mintCallSocketTicket(token, fetch, attemptTimeoutMs),
          expired
        );
      } catch (e) {
        window.clearTimeout(attemptTimer);
        appendLog('[Call] signalling WS not opened - the socket ticket could not be minted');
        throw e;
      }
      query = callSocketQuery(ticket);
    }
    // The call may have ended during that await (a hangup, a resume racing one, or the ended
    // summary - where the room id still matches): opening a socket now would seat a device in a
    // call that is already over.
    try {
      this.assertSetupLive(seq, 'before the signalling socket');
    } catch (e) {
      window.clearTimeout(attemptTimer);
      throw e;
    }

    // A deadline that passed while the credential was being prepared fails the attempt HERE: a socket
    // built now would carry a ticket in a URL that can no longer be used.
    if (attemptExpired) {
      window.clearTimeout(attemptTimer);
      appendLog('[Call] signalling WS not opened - the resume attempt deadline passed first');
      throw new Error(`call signalling resume attempt timeout (${attemptTimeoutMs} ms)`);
    }

    const wsUrl = `${wsBase}/api/call${query}`;
    appendLog(
      `[Call] connecting signalling WebSocket${query ? ' (ticket in query)' : ' (cookie auth)'}`
    );

    return new Promise<void>((resolve, reject) => {
      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl);
      } catch (e) {
        // A constructor that throws (a malformed URL) must not leave the attempt timer armed.
        window.clearTimeout(attemptTimer);
        appendLog('[Call] signalling WS constructor threw');
        reject(e);
        return;
      }
      this.signaledWs = ws;
      let settled = false;
      // The relay seated us on THIS socket. Only a socket that was joined can be LOST: one that
      // failed before its `Joined` has already rejected, and its close is not a second event.
      let joined = false;

      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      const clearTimers = () => {
        window.clearTimeout(connectTimeout);
        window.clearTimeout(joinTimeout);
      };

      // A resume attempt has ONE deadline for open AND Joined (a socket stuck CONNECTING on a
      // black-holed network must not outlast the relay's seat grace); a first join keeps the two.
      const failOnTimeout = () => {
        fail(
          new Error(
            attemptTimeoutMs === undefined
              ? 'call signalling WebSocket connection timeout (15s)'
              : `call signalling resume attempt timeout (${attemptTimeoutMs} ms)`
          )
        );
        ws.close();
      };
      // A first join keeps its own 15 s; a resume IS the attempt timer started above (already
      // expired when the mint ate the whole budget).
      const connectTimeout = attemptTimer ?? window.setTimeout(failOnTimeout, 15_000);
      if (attemptTimer !== undefined) {
        onAttemptExpired = failOnTimeout;
        if (attemptExpired) failOnTimeout();
      }

      let joinTimeout = 0;

      ws.onopen = () => {
        if (attemptTimeoutMs === undefined) window.clearTimeout(connectTimeout);
        appendLog('[Call] signalling connected, joining p2p room...');
        this.sendSignal({
          type: 'Join',
          room_id: roomId,
          room_token: joinToken ?? undefined,
          mode: 'p2p',
        });
        if (attemptTimeoutMs !== undefined) return;
        joinTimeout = window.setTimeout(() => {
          fail(new Error('call signalling Join ack timeout (20s)'));
          ws.close();
        }, 20_000);
      };

      ws.onerror = () => {
        clearTimers();
        fail(new Error('call signalling WebSocket connection failed'));
        // cleanup() closes the socket and then nulls `signaledWs`, in one synchronous run; the
        // `error` event is dispatched asynchronously, so by the time it fires a socket that is no
        // longer ours is one WE closed (a hang-up): WebKit still raises `error` for it, and that is
        // the close arriving, not a failure. Decided by state, never by the event's (empty) message.
        if (this.signaledWs !== ws) return;
        appendLog('[Call] signalling WebSocket error');
      };

      // The account this socket was opened for: a late 4403 must mark that one only.
      const socketAccount = currentUserId();
      ws.onclose = (ev) => {
        clearTimers();
        // THE RELAY SAYS WHY: 4403 is "this account was suspended while the socket was open". The
        // suspension path runs now (it ends the call and stops every reconnect), and no resume is
        // dialled just to be refused with a 403.
        if (
          noteSuspensionFromCloseCode(ev.code, { opened: socketAccount, active: currentUserId() })
        ) {
          appendLog('[Call] signalling closed 4403: the account is suspended');
          if (!joined) fail(new Error('call signalling closed: account suspended'));
          return;
        }
        if (!joined) {
          fail(new Error(`call signalling WebSocket closed before ready (code=${ev.code})`));
        } else if (this.signaledWs === ws && get(this.callState) !== 'idle') {
          // cleanup() detaches the socket before closing it, so reaching here means the server
          // or the network dropped it mid-call. A transport failure is not an answer: resume.
          this.onSignallingLost(roomId, ev.code);
        }
      };

      ws.onmessage = (event) => {
        let frame: SignalFrame;
        try {
          frame = JSON.parse(event.data as string) as SignalFrame;
        } catch (err) {
          appendLog(`[Call] unparseable signalling frame: ${String(err)}`);
          return;
        }
        // The room's occupancy follows the relay's frames in the order they arrive, BEFORE any
        // queued step runs: a hangup between two frames reads the room as the relay last said it.
        this.trackRoomSeat(frame);
        if (frame.type === 'Joined') {
          clearTimers();
          joined = true;
          this.signallingLost = false;
          this.resumeToken = frame.resume_token ?? null;
          this.handedOff = frame.handoff === true;
          appendLog(
            `[Call] p2p room ready (${frame.room_id ?? roomId})${frame.resume_token ? '' : ' - WARN no resume token: a network blip will end this call'}`
          );
          this.updateReconnecting();
          if (!settled) {
            settled = true;
            resolve();
          }
          return;
        }
        if (frame.type === 'Refused') {
          clearTimers();
          appendLog(`[Call] signalling refused: ${frame.reason}`);
          if (!settled) {
            fail(new CallSignallingRefusedError(frame.reason));
          } else {
            this.failCall(`signalling refused: ${frame.reason}`);
          }
          return;
        }
        void this.serialized(`signalling ${frame.type}`, () => this.handleSignalFrame(frame));
      };
    });
  }

  /**
   * Keeps {@link room} in step with the relay: `Joined` seats this device with the count it states,
   * `PeerReady` / `PeerAway` name another user's seat, `PeerLeft` frees one. A `PeerLeft` naming
   * nobody is this device's own seat taken by a sibling - the call ends on it, and `cleanup` resets
   * the room.
   */
  private trackRoomSeat(frame: SignalFrame): void {
    switch (frame.type) {
      case 'Joined':
        this.room.joined(frame.others);
        return;
      case 'PeerReady':
      case 'PeerAway':
        if (frame.peer) this.room.named(peerUserOf(frame.peer));
        return;
      case 'PeerLeft':
        if (frame.peer) this.room.left(peerUserOf(frame.peer));
        return;
      default:
        return;
    }
  }

  /**
   * Appends one negotiation step to {@link signalQueue}. A step that throws is a negotiation this
   * side could not complete: named, and the call ends (an unanswerable offer leaves nothing to
   * wait for). Returns the step's own completion, which the caller may await.
   */
  private serialized(label: string, step: () => Promise<void>): Promise<void> {
    const callId = this.currentCallId;
    const run = this.signalQueue
      .then(async () => {
        if (!this.isCallLive(callId)) {
          this.dropStaleStep(label, callId);
          return;
        }
        await step();
      })
      .catch((err: unknown) => {
        appendLog(`[Call] ${label} failed: ${String(err)}`);
        // A step of a call already over ends nothing: the call it belonged to is gone.
        if (!this.isCallLive(callId)) return;
        this.failCall(`${label} failed`);
      });
    this.signalQueue = run;
    return run;
  }

  /**
   * A queued step outlived its call (hung up, or a new call began, while it waited): it would act
   * on the wrong call - a `PeerLeft` ending the next one, a restart on its peer connection. Logged
   * ONCE per call, the drops after the first being the same fact. A call showing its ended summary
   * is over too ({@link isCallLive}).
   */
  private dropStaleStep(label: string, callId: string | null): void {
    // The SAME call, merely over: an ordinary hangup delivers both the MLS hangup and the relay's
    // `PeerLeft`, so a step dropped here is expected and says nothing worth a line.
    if (this.currentCallId === callId) return;
    if (this.staleStepsOfCall === callId) return;
    this.staleStepsOfCall = callId;
    appendLog(
      `[Call] ${label} of call ${callId ?? 'none'} dropped - the call is now ${this.currentCallId ?? 'none'} (${get(this.callState)})`
    );
  }

  /** `callId` is still the call in progress, and that call is not over (idle, or its ended summary). */
  private isCallLive(callId: string | null): boolean {
    const state = get(this.callState);
    return this.currentCallId === callId && state !== 'idle' && state !== 'ended';
  }

  /**
   * Acts on one frame from the relay, after the room is joined. A 1:1 call routes every frame to its
   * one leg; a GROUP call (WP-GC2) routes each to the leg it names - `PeerReady` / `PeerLeft` /
   * `PeerAway` by `peer`, a relayed frame by the `from` the relay stamped ({@link legOfFrame}).
   */
  private async handleSignalFrame(frame: SignalFrame): Promise<void> {
    if (frame.type === 'PeerReady') {
      const leg = await this.legForPeerReady(frame.peer);
      if (leg) await this.onPeerReady(leg, frame.initiator, frame.resumed === true, frame.peer);
      return;
    }
    if (frame.type === 'PeerLeft') {
      this.onPeerLeft(frame.peer);
      return;
    }
    const leg = this.legOfFrame(frame);
    if (!leg) return;
    switch (frame.type) {
      case 'IceRestartRequest':
        // The polite side lost its media path and cannot restart ICE itself.
        this.onIceRestartRequested(leg);
        return;
      case 'PeerAway':
        // NOT an end: the relay keeps its seat for a resume, and says `PeerReady { resumed }` or
        // `PeerLeft` next. The relay says how that socket ended (`disposition`); this side reads
        // the token, it never guesses one.
        leg.awayCause = peerAwayCauseOf(frame.disposition);
        appendLog(
          `[Call]${leg.tag} the other party lost its signalling connection (relay: ${leg.awayCause}, media ${get(this.connectedAt) === null ? 'never connected' : 'had connected'}) - waiting for it`
        );
        leg.away = true;
        // Its microphone report is about a device we can no longer hear from: no fresh evidence,
        // so no claim. Its `PeerReady { resumed }` re-announces a microphone still held.
        this.setPeerMicSuspended(leg, false);
        this.onPairBroken(leg, 'peer away');
        this.updateReconnecting();
        return;
      case 'MicSuspended':
        appendLog(
          frame.suspended
            ? `[Call]${leg.tag} the other party's system took its microphone - it cannot be heard`
            : `[Call]${leg.tag} the other party's system gave its microphone back`
        );
        this.setPeerMicSuspended(leg, frame.suspended === true);
        return;
      case 'Offer':
      case 'Answer': {
        const sdp = JSON.parse(frame.sdp) as WireDescription;
        appendLog(
          `[Call]${leg.tag} peer -> ${frame.type} (signaling=${leg.pc?.signalingState ?? 'none'})`
        );
        await this.handleRemoteDescription(leg, sdp);
        return;
      }
      case 'IceCandidate': {
        const init = JSON.parse(frame.candidate) as RTCIceCandidateInit;
        this.countRemoteCandidate(leg, init);
        await this.addRemoteIceCandidate(leg, init);
        return;
      }
      default:
        appendLog(`[Call] unexpected signalling frame ${frame.type} - ignored`);
    }
  }

  /**
   * The leg a relayed frame (or `PeerAway`) belongs to: the 1:1 call's one leg, or - in a group
   * call - the leg of the participant the relay named (`from`, or `peer` on `PeerAway`). A frame of
   * a participant this device holds no leg for is DROPPED, named at WARN: the relay pairs before it
   * relays (`PeerReady` precedes every frame of a pair on the same socket), so this is a frame of a
   * leg already closed, never one to open a leg for.
   */
  private legOfFrame(frame: SignalFrame): CallLeg | null {
    // A 1:1 call's one leg, opened with no peer connection when no `PeerReady` came yet: each
    // handler then says what it drops for want of one, as before group calls.
    if (!this.groupCall) {
      return this.legs.get(ONE_TO_ONE_LEG) ?? this.openLeg(ONE_TO_ONE_LEG, null);
    }
    const peerId =
      frame.type === 'PeerAway' ? frame.peer : 'from' in frame ? frame.from : undefined;
    if (!peerId) {
      appendLog(`[Call] WARN group call: ${frame.type} names no participant - dropped`);
      return null;
    }
    const leg = this.legs.get(peerUserOf(peerId));
    if (!leg || leg.peerId !== peerId) {
      appendLog(
        `[Call] WARN group call: ${frame.type} from ${peerId}, a seat this device holds no leg for (${leg ? `its leg is ${leg.peerId}` : 'no leg'}) - dropped`
      );
      return null;
    }
    return leg;
  }

  /**
   * The leg a `PeerReady` opens or re-forms: the 1:1 call's one leg (created here unless the ring
   * built it), or the group leg of the participant it names - created on its first pairing, its
   * receive key installed in the worker FIRST (`ensureReceiveKey`), so the rule "the worker holds
   * the key before the first track" holds per peer. `null` when the frame names nobody in a group
   * call (named), or the key could not be installed (the call fails, named).
   */
  private async legForPeerReady(peerId: string | undefined): Promise<CallLeg | null> {
    if (!this.groupCall) {
      return this.legs.get(ONE_TO_ONE_LEG) ?? this.openLeg(ONE_TO_ONE_LEG, peerId ?? null);
    }
    if (!peerId) {
      appendLog('[Call] WARN group call: PeerReady names no participant - dropped');
      return null;
    }
    const user = peerUserOf(peerId);
    const known = this.legs.get(user);
    if (known) return known;
    try {
      await this.ensureReceiveKey(user);
    } catch (e) {
      if (e instanceof CallSetupAbandonedError) return null;
      this.failCall(
        `no receive key for ${user}: ${String(e)}`,
        new CallE2eSetupError(`receiver of ${user}`, { cause: e })
      );
      return null;
    }
    return this.legs.get(user) ?? this.openLeg(user, peerId);
  }

  /**
   * `PeerLeft`: an ANSWER. In a 1:1 call the other party hung up, or its away seat was never
   * resumed, and the call ends. In a GROUP call (WP-C11) only that participant's leg closes; the
   * call ends when the last other participant has left. A `PeerLeft` naming nobody is THIS device's
   * seat taken by a sibling device: the call is over here.
   */
  private onPeerLeft(peerId: string | undefined): void {
    if (!this.groupCall || !peerId) {
      appendLog(
        peerId || !this.groupCall
          ? '[Call] the other party left the call room'
          : '[Call] this device was replaced in the call room by another of this account'
      );
      // A seat that was AWAY and never came back is a lost connection; a party that left from a
      // present seat hung up.
      this.endCall(false, undefined, false, this.legs.get(ONE_TO_ONE_LEG)?.away === true);
      return;
    }
    const user = peerUserOf(peerId);
    const leg = this.legs.get(user);
    if (!leg || leg.peerId !== peerId) {
      appendLog(
        `[Call] group call: PeerLeft of ${peerId}, a seat this device holds no leg for - nothing to close`
      );
      return;
    }
    this.closeLeg(leg, 'the participant left the call room');
  }

  /**
   * The leg's other party is in the room. Builds the leg's peer connection with this side's role; a
   * second `PeerReady` means that party's device was replaced (a new `peerId` in a group call), and
   * the leg's negotiation restarts from nothing.
   *
   * `resumed`: the pair is back together after one side's signalling dropped and was RESUMED in
   * place (same seats, same roles). The peer connection is kept - the media may never have
   * stopped - and {@link restartIfMediaDidNotSurvive} decides, from evidence, whether ICE restarts.
   */
  private async onPeerReady(
    leg: CallLeg,
    initiator: boolean,
    resumed = false,
    peerId?: string
  ): Promise<void> {
    if (peerId) leg.peerId = peerId;
    leg.polite = !initiator;
    leg.arrived = true;
    this.peerArrived = true;
    this.syncRingingOut('the callee answered (the relay paired the two)');
    leg.away = false;
    leg.awayCause = null;
    this.clearRingTimer();
    leg.pairEpoch += 1;
    appendLog(
      `[Call]${leg.tag} peer ready - this side is ${initiator ? 'initiator' : 'polite'}${resumed ? ' (resumed)' : ''} (pairing ${leg.pairEpoch})`
    );
    this.announceMicOnPairing(leg);
    // The caller's answer is the callee in the room (the callee marked its own at its tap).
    this.markAnswered('the peer joined');
    if (leg.pc && leg.awaitingPeer) {
      // Built during the ring, and never paired: there is nothing to resume or replace.
      this.adoptRingPeerConnection(leg, leg.pc);
      this.updateReconnecting();
      return;
    }
    if (leg.pc && resumed) {
      this.updateReconnecting();
      await this.restartIfMediaDidNotSurvive(leg);
      return;
    }
    if (leg.pc) {
      appendLog(`[Call]${leg.tag} the other device was replaced - rebuilding the peer connection`);
      leg.pc.close();
      leg.pc = null;
      // The new peer connection earns its own E2E claim and its own path check: nothing the dead
      // one proved is evidence about it.
      this.resetE2eEvidence(leg);
      // The new peer connection gets the camera on its own transceiver (`initPeerConnection`),
      // and its own ladder: the dead link's evidence says nothing about the new one.
      this.stopLegVideoQuality(leg);
      // It counts its bytes from zero: a rate against the old one's totals would be negative.
      // (A tick of the old one still in flight is refused by `writeEndReport`: it names its pc.)
      leg.resetNegotiation();
      if (this.groupCall) {
        // The old device's stream leaves the published map NOW: its tile would otherwise show the
        // dead stream until the new device's first track arrives. (A 1:1 call keeps its `remote`
        // until the new track replaces the stale one in place.)
        appendLog(`[Call]${leg.tag} the replaced device's stream is unpublished`);
        this.publishRemoteStream(leg);
      }
    }
    await this.initPeerConnection(leg);
    this.publishTiles();
    this.updateReconnecting();
  }

  /**
   * The signalling socket of `roomId` dropped after its room was joined - a transport failure, so
   * NOT an end: the relay keeps this device's seat for a while, and the socket is re-opened on the
   * shared ladder with the seat's resume token. The media path is independent and may well still
   * be flowing. What ends the call is an answer (a `Refused` resume, `PeerLeft`, the MLS hangup)
   * or the attempt budget running out.
   */
  private onSignallingLost(roomId: string, code: number): void {
    if (this.currentCallId !== roomId) return;
    if (!this.resumeToken) {
      // A relay older than the resume protocol: nothing can take the seat back.
      this.failCall(`signalling WebSocket closed code=${code} and the relay gave no resume token`);
      return;
    }
    appendLog(`[Call] signalling WebSocket closed code=${code} - resuming (call=${roomId})`);
    this.signallingLost = true;
    this.resumeAttempts = 0;
    for (const leg of this.legs.values()) this.onPairBroken(leg, 'signalling lost');
    this.updateReconnecting();
    this.scheduleSignallingResume(roomId);
  }

  /** Arms the next resume attempt on the shared ladder, or ends the call once the budget is spent. */
  private scheduleSignallingResume(roomId: string): void {
    if (this.resumeTimer !== null || this.resumeInFlight) {
      appendLog(
        `[Call] signalling resume request dropped - ${this.resumeInFlight ? 'an attempt is running' : 'an attempt is already armed'}`
      );
      return;
    }
    const attempt = this.resumeAttempts + 1;
    if (attempt > CALL_SIGNALLING_RESUME_ATTEMPTS) {
      this.failCall(
        `signalling not restored after ${CALL_SIGNALLING_RESUME_ATTEMPTS} resume attempts`
      );
      return;
    }
    this.resumeAttempts = attempt;
    // A hand-off is a deploy telling this seat where to go: its first attempt is immediate. Every
    // later one (the new replica not yet answering) climbs the ladder as after any lost socket.
    const delay =
      this.handedOff && attempt === 1
        ? 0
        : cappedReconnectDelayMs(attempt - 1, CALL_SIGNALLING_RESUME_MAX_DELAY_MS);
    appendLog(
      `[Call] signalling resume attempt ${attempt}/${CALL_SIGNALLING_RESUME_ATTEMPTS} in ${delay} ms${this.handedOff && attempt === 1 ? ' (a hand-off: at once)' : ''}`
    );
    this.resumeTimer = window.setTimeout(() => {
      this.resumeTimer = null;
      void this.resumeSignalling(roomId);
    }, delay);
  }

  private clearResumeTimer(): void {
    if (this.resumeTimer !== null) {
      window.clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
  }

  /**
   * One resume attempt: a new socket, `Join` with this seat's resume token. Joined -> the call goes
   * on (the relay then sends `PeerReady { resumed }` or `PeerAway`). Refused -> the relay ANSWERED
   * that this seat is gone (`call-over`: the grace ran out or the other party hung up), so the call
   * ends. Any other failure is transport, and the next attempt is armed.
   */
  private async resumeSignalling(roomId: string): Promise<void> {
    if (this.currentCallId !== roomId || !this.signallingLost) return;
    this.resumeInFlight = true;
    let retry = false;
    // The live call's sequence: a cleanup during the resume makes it stale (`assertSetupLive`).
    const seq = this.callSetupSeq;
    try {
      await this.connectSignalling(
        roomId,
        seq,
        this.resumeToken,
        CALL_SIGNALLING_RESUME_TIMEOUT_MS
      );
      appendLog(`[Call] signalling resumed on attempt ${this.resumeAttempts}`);
      this.resumeAttempts = 0;
    } catch (e) {
      // The call ended during the resume: nothing to retry, nothing to end.
      if (e instanceof CallSetupAbandonedError) return;
      if (e instanceof CallSignallingRefusedError) {
        appendLog(`[Call] signalling resume refused (${e.reason}) - the call is over`);
        this.endCall(true, 'not-answered', false, true);
        return;
      }
      appendLog(`[Call] signalling resume attempt ${this.resumeAttempts} failed: ${String(e)}`);
      retry = true;
    } finally {
      this.resumeInFlight = false;
    }
    if (retry && this.currentCallId === roomId) this.scheduleSignallingResume(roomId);
  }

  /**
   * The signalling pair broke (this side's socket, or the other's: `PeerAway`). Opens a new
   * pairing - so a restart offer or request sent before is never waited on again, since it may
   * have gone into the dead socket - and snapshots the inbound packet count, the evidence
   * {@link restartIfMediaDidNotSurvive} compares once the pair re-forms. The FIRST break of an
   * outage keeps its snapshot: a second one inside the same outage measures nothing new.
   *
   * The restart BUDGET is NOT reset here: it counts per media loss, across pairings. An offer sent
   * into a dead socket costs one restart, and since the keepalive can break a pairing every 20-30 s,
   * a reset per pairing would let a flapping peer restart for ever.
   */
  private onPairBroken(leg: CallLeg, why: string): void {
    leg.pairEpoch += 1;
    // A peer connection built during the ring carries no media yet: a baseline read from it (no
    // inbound stream yet) would outlive the ring and hide a later dead-but-"connected" path from the restart.
    if (leg.pc && !leg.awaitingPeer && !leg.packetsAtLoss) {
      leg.packetsAtLoss = inboundAudioPackets(leg.pc);
    }
    appendLog(`[Call]${leg.tag} signalling pair broken (${why}) - pairing ${leg.pairEpoch}`);
  }

  /**
   * The pair re-formed after an outage (`PeerReady { resumed }`). Decides from EVIDENCE whether the
   * media path survived, never from a timer: it did not when either state machine says it is down
   * ({@link mediaPathDown}), when not one audio packet arrived between the break and now (a path
   * whose state still reads `connected` while carrying nothing), or - on the initiator - when an
   * offer is still pending: its answer was lost with the dead socket, and until it is rolled back
   * no restart can ever be negotiated (`restartIce()` fires no `negotiationneeded` outside
   * `stable` - the 2026-10-19 bench stall, both phones on "Reconnexion..." for good).
   */
  private async restartIfMediaDidNotSurvive(leg: CallLeg): Promise<void> {
    const pc = leg.pc;
    if (!pc) return;
    const before = leg.packetsAtLoss ? await leg.packetsAtLoss : null;
    leg.packetsAtLoss = null;
    const atRestart = leg.packetsAtRestart ? await leg.packetsAtRestart : null;
    const now = await inboundAudioPackets(pc);
    if (leg.pc !== pc) return;
    if (leg.iceRestarts > 0 && atRestart !== null && before !== null && before > atRestart) {
      // Audio arrived after the last restart and before this outage: that restart WORKED, even if
      // ICE never left `connected` to say so. The budget is per media loss, and that loss is over.
      this.refundIceRestarts(leg, `audio packets ${atRestart} -> ${before} after the last restart`);
    }
    const staleOffer = !leg.polite && pc.signalingState === 'have-local-offer';
    // F6: the POLITE side's own pending offer (a renegotiation, e.g. a camera turned on) lost its
    // answer with the dead socket too. Left in `have-local-offer` it only heals by colliding with the
    // initiator's next restart offer, so it is rolled back here, by design (the browser re-fires
    // `negotiationneeded` from `stable` if the change is still unsent). Runs inside the frame, on the queue.
    if (leg.polite && pc.signalingState === 'have-local-offer') {
      await this.rollbackPoliteOffer(leg, pc);
      if (leg.pc !== pc) return;
    }
    const stalled = before !== null && now !== null && now <= before;
    const down = mediaPathDown(pc);
    appendLog(
      `[Call]${leg.tag} pair resumed: ice=${pc.iceConnectionState} connection=${pc.connectionState} signaling=${pc.signalingState} audio packets ${before ?? '?'} -> ${now ?? '?'}`
    );
    if (!staleOffer && !stalled && !down) {
      appendLog(`[Call]${leg.tag} the media path carried audio across the outage - no ICE restart`);
      // Refunded only on PROOF that audio flowed: unreadable stats (`null`) are no evidence.
      if (leg.iceRestarts > 0 && before !== null && now !== null && now > before) {
        this.refundIceRestarts(
          leg,
          `audio carried across the outage (packets ${before} -> ${now})`
        );
      }
      return;
    }
    const why = [
      staleOffer && 'unanswered offer',
      stalled && 'no packet since the break',
      down && 'path down',
    ]
      .filter(Boolean)
      .join(', ');
    this.maybeRestartIce(leg, `signalling resumed: ${why}`, true);
  }

  /**
   * Rolls back the polite side's unanswered renegotiation offer after a resume (F6). Runs on the
   * queue only. A failed rollback is logged and the call goes on: the collision path still heals it.
   */
  private async rollbackPoliteOffer(leg: CallLeg, pc: RTCPeerConnection): Promise<void> {
    appendLog(
      `[Call]${leg.tag} polite side: rolling back its unanswered offer #${leg.pendingOfferSeq ?? '?'} after the resume - its answer died with the socket`
    );
    leg.makingOffer = true;
    try {
      await pc.setLocalDescription({ type: 'rollback' });
      leg.pendingOfferSeq = null;
    } catch (e) {
      appendLog(
        `[Call]${leg.tag} polite rollback failed (${String(e)}) - the collision path will heal it`
      );
    } finally {
      leg.makingOffer = false;
    }
  }

  /**
   * Restarts ICE when the media path is down and the pair can renegotiate. Called on the events
   * that can heal it: the pair re-forming after an outage (`force`, the evidence already read),
   * and either state machine reporting the path `disconnected` (first restart only) or `failed`.
   *
   * Only the INITIATOR offers ({@link sendIceRestartOffer}); two offerers would collide. The
   * POLITE side sends `IceRestartRequest` instead, which the initiator honours
   * ({@link onIceRestartRequested}). One offer or one request per pairing is in flight at a time:
   * its answer (or the offer it asked for) comes over a live relay, or the pair breaks and a new
   * pairing starts - a fact either way, never a timeout. The budget counts restarts (or requests)
   * since the path was last connected; spent, the call ends.
   */
  private maybeRestartIce(leg: CallLeg, reason: string, force = false): void {
    const pc = leg.pc;
    if (!pc) return;
    const ice = pc.iceConnectionState;
    if (!force && !mediaPathDown(pc)) return;
    if (this.signallingLost || leg.away) {
      appendLog(
        `[Call]${leg.tag} ICE ${ice} (${reason}) - restart deferred until both parties are back on the relay`
      );
      return;
    }
    if (leg.restartOfferEpoch === leg.pairEpoch) {
      appendLog(
        `[Call]${leg.tag} ICE ${ice} (${reason}) - a restart offer is already awaiting its answer`
      );
      return;
    }
    if (leg.polite && leg.restartRequestEpoch === leg.pairEpoch) {
      appendLog(
        `[Call]${leg.tag} ICE ${ice} (${reason}) - a restart request is already awaiting its offer`
      );
      return;
    }
    const failed = ice === 'failed' || pc.connectionState === 'failed';
    if (!force && !failed && leg.iceRestarts > 0) {
      // A restart already ran for this loss and was answered; the next one waits for `failed`.
      return;
    }
    if (leg.polite) {
      // Only the initiator offers, and it may see its own path as fine: ASK it, on THIS side's
      // budget, so a loss only the polite side sees still ends in a restart or in the call's end.
      // Charged HERE: the request leaves in this same call.
      if (leg.iceRestarts >= CALL_ICE_RESTART_ATTEMPTS) {
        this.failCall(`media path not restored after ${CALL_ICE_RESTART_ATTEMPTS} ICE restarts`);
        return;
      }
      leg.iceRestarts += 1;
      appendLog(
        `[Call]${leg.tag} ICE ${ice} (${reason}) - asking the initiator to restart (${leg.iceRestarts}/${CALL_ICE_RESTART_ATTEMPTS})`
      );
      leg.restartRequestEpoch = leg.pairEpoch;
      this.sendSignal({ type: 'IceRestartRequest' }, leg);
      return;
    }
    this.enqueueIceRestartOffer(leg, `${reason}, ice=${ice}`);
  }

  /**
   * Decides an initiator restart NOW (the pairing's in-flight mark is set at once, so a second
   * trigger in the same tick adds none) and runs it on {@link signalQueue}, after whatever frame is
   * being applied - never beside it.
   */
  private enqueueIceRestartOffer(leg: CallLeg, why: string): void {
    const epoch = leg.pairEpoch;
    leg.restartOfferEpoch = epoch;
    appendLog(`[Call]${leg.tag} ICE restart decided (${why})`);
    void this.serialized('ICE restart offer', () => this.sendIceRestartOffer(leg, epoch));
  }

  /**
   * The initiator's restart: an EXPLICIT `createOffer({ iceRestart: true })`, sent at once, after
   * rolling back any offer still pending (its answer died with a socket - see
   * {@link restartIfMediaDidNotSurvive}). Not `pc.restartIce()`: that only flags the next
   * negotiation, and a connection stuck in `have-local-offer` never starts one. Runs on the queue
   * only.
   *
   * An engine that cannot CREATE the offer ends the call, named: nothing this side does next would
   * differ (same connection, same state), so a retry would only repeat the refusal.
   */
  private async sendIceRestartOffer(leg: CallLeg, epoch: number): Promise<void> {
    const pc = leg.pc;
    if (!pc) return;
    if (epoch !== leg.pairEpoch) {
      // The pair broke again before this step ran: the next `PeerReady` decides afresh.
      appendLog(
        `[Call]${leg.tag} ICE restart of pairing ${epoch} dropped - pairing ${leg.pairEpoch} now`
      );
      return;
    }
    // Charged HERE, once the offer is certain to be made: a restart dropped above cost nothing.
    if (leg.iceRestarts >= CALL_ICE_RESTART_ATTEMPTS) {
      this.failCall(`media path not restored after ${CALL_ICE_RESTART_ATTEMPTS} ICE restarts`);
      return;
    }
    leg.iceRestarts += 1;
    appendLog(`[Call]${leg.tag} ICE restart ${leg.iceRestarts}/${CALL_ICE_RESTART_ATTEMPTS}`);
    leg.makingOffer = true;
    try {
      if (pc.signalingState === 'have-local-offer') {
        appendLog(
          `[Call]${leg.tag} rolling back unanswered offer #${leg.pendingOfferSeq ?? '?'} - its answer can no longer come`
        );
        await pc.setLocalDescription({ type: 'rollback' });
        leg.pendingOfferSeq = null;
      }
      await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }));
      if (leg.pc !== pc) return;
      const seq = this.nextOfferSeq(leg);
      appendLog(
        `[Call]${leg.tag} ICE restart offer #${seq} (${pc.localDescription?.sdp?.length ?? 0} bytes) -> peer`
      );
      this.sendSignal({ type: 'Offer', sdp: wireDescription(pc.localDescription, seq) }, leg);
    } catch (e) {
      if (leg.pc !== pc) return;
      this.failCall(`ICE restart offer could not be made: ${String(e)}`);
    } finally {
      leg.makingOffer = false;
    }
  }

  /**
   * Gives the restart budget back: the media loss it was counting is PROVEN over by packets, not by
   * a state machine (which may never have left `connected`).
   */
  private refundIceRestarts(leg: CallLeg, evidence: string): void {
    appendLog(
      `[Call]${leg.tag} media path restored after ${leg.iceRestarts} ICE restart(s) - ${evidence}`
    );
    leg.iceRestarts = 0;
    leg.packetsAtRestart = null;
  }

  /** Numbers the offer this side is about to send, and marks it as the one awaiting an answer. */
  private nextOfferSeq(leg: CallLeg): number {
    leg.localOfferSeq += 1;
    leg.pendingOfferSeq = leg.localOfferSeq;
    return leg.localOfferSeq;
  }

  /**
   * The polite side asked for an ICE restart. Honoured unless this side's own restart offer of
   * the SAME pairing is awaiting its answer (both sides saw the loss: the asker gets that offer).
   * An offer of an earlier pairing never blocks it - that is what stalled the 2026-10-19 bench
   * call. Counted against this side's budget too, so a misbehaving peer cannot drive restarts for
   * ever.
   */
  private onIceRestartRequested(leg: CallLeg): void {
    if (!leg.pc || leg.polite) {
      appendLog(`[Call]${leg.tag} ICE restart request ignored - this side does not offer`);
      return;
    }
    if (leg.restartOfferEpoch === leg.pairEpoch) {
      appendLog("[Call] ICE restart request - this pairing's restart offer is already on its way");
      return;
    }
    // Counted when the offer is made (`sendIceRestartOffer`), against this side's budget too.
    this.enqueueIceRestartOffer(leg, 'requested by the other party');
  }

  /**
   * Recomputes {@link reconnecting} from the three facts that make it: this device's signalling
   * resuming, another party's (`PeerAway`), and a media path that had connected and is not
   * connected now - on ANY leg of the call. Logged on every change, with the facts, so a
   * "Reconnexion..." seen on a phone is explained in its exported log.
   */
  private updateReconnecting(): void {
    let away = false;
    let mediaDown = false;
    const ices: string[] = [];
    for (const leg of this.legs.values()) {
      const ice = leg.pc?.iceConnectionState;
      if (leg.pc) ices.push(ice ?? 'none');
      away ||= leg.away;
      mediaDown ||= leg.mediaEverConnected && ice !== 'connected' && ice !== 'completed';
    }
    this.updatePeerLost();
    const next = get(this.callState) === 'incall' && (this.signallingLost || away || mediaDown);
    if (next === get(this.reconnecting)) return;
    appendLog(
      `[Call] reconnecting=${next} (signalling=${this.signallingLost ? 'lost' : 'up'} peer=${away ? 'away' : 'present'} ice=${ices.join(',') || 'none'})`
    );
    this.reconnecting.set(next);
  }

  /**
   * Recomputes {@link peerLost}: a 1:1 call whose other party is away and that never connected
   * (`connectedAt`, which no rebuild clears). Logged on every change, so the screen's words are explained in the exported log.
   */
  private updatePeerLost(): void {
    const leg = this.groupCall ? undefined : this.legs.get(ONE_TO_ONE_LEG);
    // The CALL's first connection, never the leg's: a rebuilt peer connection clears its own.
    const next = !!leg && leg.away && get(this.connectedAt) === null;
    if (next === get(this.peerLost)) return;
    appendLog(
      `[Call] peer_lost=${next} before the first connection (${leg ? this.mediaLayers(leg) : 'no leg'})`
    );
    this.peerLost.set(next);
  }

  /**
   * Every layer a call's media depends on, for ONE leg, in one fragment: ICE and its gathering, the
   * candidates each way, this device's signalling and the other party's. A line that says "no
   * media" with this names WHICH layer stopped - `ice=new cands_in=h0/s0/r0 peer=away(...)` is a
   * party that never sent a candidate, not a network that dropped them.
   */
  private mediaLayers(leg: CallLeg): string {
    const pc = leg.pc;
    const peer = leg.away ? `away(${leg.awayCause ?? 'unstated'})` : 'present';
    return [
      `ice=${pc?.iceConnectionState ?? 'no-pc'}`,
      `gathering=${pc?.iceGatheringState ?? '-'}`,
      `cands_in=${describeCandidateCounts(pc ? leg.candsIn : null)}`,
      `cands_out=${describeCandidateCounts(pc ? leg.candsOut : null)}`,
      `signalling=${this.signallingLost ? 'lost' : 'up'}`,
      `peer=${peer}`,
    ].join(' ');
  }

  /** Wires decrypt transform before exposing the track to the UI (avoids black video). */
  private async handleRemoteTrack(
    leg: CallLeg,
    track: MediaStreamTrack,
    receiver: RTCRtpReceiver,
    transceiver: RTCRtpTransceiver | undefined
  ) {
    appendLog(
      `[Call]${leg.tag} remote track kind=${track.kind} id=${track.id.slice(0, 8)}… readyState=${track.readyState} muted=${track.muted}`
    );

    // A transceiver the peer's offer CREATED (a kind this side never sent): both its transforms go
    // on HERE, in the task `ontrack` fires in - SYNCHRONOUSLY, nothing awaited first. Measured on
    // the Mi 9T's WebView 152 (2026-10-20): its receiver attached here is fed, and so is its SENDER;
    // but a sender left bare and reused LATER by `addTrack` is short-circuited even when its
    // transform is assigned in the same task as that `addTrack` - Chromium decided when the
    // transceiver was created. So the sender gets its transform now, before it carries anything.
    const newMline = !receiver.transform;
    // The peer's camera m-line is held to VP8 on this side too, so whichever side answers, the
    // negotiated codec is the one the transform frames (`utils/callVideoFrame.ts`) - and held
    // BEFORE the transforms are made, so they are told that codec rather than reading the frame's
    // metadata, which WebKit leaves empty. A transceiver this side made (the camera's) already holds
    // it, and its transforms are already on: the attaches below return at once.
    const videoCodec = transceiver ? this.holdVideoToVp8(transceiver, track.kind) : undefined;
    let side: 'receiver' | 'sender' = 'receiver';
    try {
      this.attachReceiverTransform(leg, receiver, track.kind, videoCodec);
      side = 'sender';
      // Armed with no track yet: it sends nothing until a later `addTrack` reuses it.
      if (transceiver)
        this.attachSenderTransform(
          leg,
          transceiver.sender,
          track.kind,
          videoCodec,
          'armed, no track yet'
        );
    } catch (e) {
      appendLog(
        `[Call]${leg.tag} E2E ${side} transform failed in ontrack (${track.kind}): ${String(e)}`
      );
      this.failCall(
        `E2E ${side} transform failed`,
        e instanceof CallE2eSetupError
          ? e
          : new CallE2eSetupError(`${side} (${track.kind})`, { cause: e })
      );
      return;
    }
    // A new m-line is media the 5 s check of the first connect may not have seen: check it again.
    if (newMline && leg.pc) {
      this.scheduleE2ePathCheck(leg, leg.pc, `after a new ${track.kind} m-line`);
    }

    // AN AUDIO-ONLY BUILD RECEIVES A PEER'S VIDEO AND SHOWS NOTHING OF IT. Only a modified client
    // (or a later build) sends one. The m-line is answered `recvonly` - this side never adds a
    // camera - and its transforms are attached above, so its frames are decrypted and the E2E path
    // check keeps judging it: left bare, its packets would end the call as media AROUND the
    // transform. The track never reaches the UI.
    // `inactive` WOULD be possible (after the first remote description either side may
    // renegotiate, and set here it would even shape this side's answer) and would save the peer's
    // video bandwidth and CPU. It is not taken: how the E2E path check treats a negotiated m-line
    // that carries nothing is unmeasured on a phone (it may withdraw the E2E claim of a healthy
    // audio call), and the case comes only from a modified client until video ships - when the
    // floor rises past this build or the `inactive` route is built (docs/wiki/frontend/modules/calls.md, B0).
    if (track.kind === 'video' && !CALLS_VIDEO_ENABLED) {
      appendLog(
        `[Call]${leg.tag} the peer sends video - this build is audio only, it is received and not shown`
      );
      track.onunmute = () => this.recheckE2eOnMediaStart('after the remote video unmuted', leg);
      return;
    }

    if (!leg.mergedRemoteStream) {
      leg.mergedRemoteStream = new MediaStream();
    }
    const already = leg.mergedRemoteStream.getTracks().some((t) => t.id === track.id);
    if (!already) {
      // Renegotiation adds new m-lines; drop stale tracks of the same kind (UI kept the dead one).
      for (const old of leg.mergedRemoteStream.getTracks()) {
        if (old.kind === track.kind && old.id !== track.id) {
          leg.mergedRemoteStream.removeTrack(old);
          old.stop();
          appendLog(
            `[Call]${leg.tag} replaced stale remote ${old.kind} track ${old.id.slice(0, 8)}…`
          );
        }
      }
      leg.mergedRemoteStream.addTrack(track);
    }

    track.onunmute = () => {
      appendLog(`[Call]${leg.tag} remote track unmuted kind=${track.kind}`);
      this.publishRemoteStream(leg);
      this.recheckE2eOnMediaStart(`after the remote ${track.kind} unmuted`, leg);
    };
    // The peer's camera OFF is a renegotiation to `recvonly` on its side, which mutes this track
    // (measured in the rig, row `video-off-on`): the screen shows the avatar again, not a frozen
    // last frame.
    track.onmute = () => {
      appendLog(`[Call]${leg.tag} remote track muted kind=${track.kind}`);
      this.publishRemoteStream(leg);
    };
    // Watchdog: a remote track that never unmutes means no media reached us - the usual cause
    // of "no audio on this call". Logged so a failing call is diagnosable from the exported log.
    setTimeout(() => {
      if (track.readyState === 'live' && track.muted) {
        appendLog(
          `[Call]${leg.tag} WARN remote ${track.kind} still muted after 5s - no media received (${this.mediaLayers(leg)})`
        );
      }
    }, 5000);
    track.onended = () => {
      appendLog(`[Call]${leg.tag} remote track ended kind=${track.kind}`);
      leg.mergedRemoteStream?.removeTrack(track);
      this.publishRemoteStream(leg);
    };

    this.publishRemoteStream(leg);

    if (get(this.callState) === 'calling' || get(this.callState) === 'incoming') {
      this.callState.set('incall');
    }
  }

  /**
   * Notifies subscribers so `<video>` re-binds when tracks start producing frames. A 1:1 call
   * publishes its one leg's stream as `remote`, as before group calls; a GROUP call publishes every
   * leg's stream keyed by its participant, the tiles, and the voice of all of them in one stream
   * ({@link remoteAudioMix}).
   */
  private publishRemoteStream(leg: CallLeg) {
    if (!this.groupCall) {
      if (!leg.mergedRemoteStream) return;
      const stream = leg.mergedRemoteStream;
      this.remoteStream.set(stream);
      this.remoteStreams.set(new Map([['remote', stream]]));
      return;
    }
    const streams: RemoteStreams = new Map();
    const mix = new MediaStream();
    for (const l of this.legs.values()) {
      if (!l.mergedRemoteStream) continue;
      streams.set(l.key, l.mergedRemoteStream);
      for (const t of l.mergedRemoteStream.getTracks()) {
        if (t.kind === 'audio' && t.readyState !== 'ended') mix.addTrack(t);
      }
    }
    this.remoteStreams.set(streams);
    this.remoteAudioMix.set(mix);
    this.publishTiles();
  }

  /** Re-publishes a group call's tiles from its legs (WP-GC2): nothing in a 1:1 call. */
  private publishTiles(): void {
    if (!this.groupCall) return;
    this.groupTiles.set(
      [...this.legs.values()].map((l) => ({
        userId: l.key,
        stream: l.mergedRemoteStream,
        micSuspended: l.peerMicSuspended,
        connected: l.mediaEverConnected && !l.away,
      }))
    );
  }

  /**
   * One offer, on the negotiation queue: from `negotiationneeded`, and from the adoption of a peer
   * connection built during the ring (its `negotiationneeded` fired while it waited, and made none).
   */
  private async offerIfNeeded(leg: CallLeg, pc: RTCPeerConnection): Promise<void> {
    // Nothing is offered before the peer is in the room. The polite side never opens the
    // negotiation: it answers the initiator's first offer, which already carries a slot for its
    // tracks. After that, either side may renegotiate.
    if (leg.pc !== pc || leg.awaitingPeer || (leg.polite && !pc.remoteDescription)) return;
    if (pc.signalingState !== 'stable') {
      // A step queued before this one (an ICE restart offer) already opened a negotiation.
      appendLog(
        `[Call]${leg.tag} negotiationneeded in signaling=${pc.signalingState} - already offering`
      );
      return;
    }
    try {
      leg.makingOffer = true;
      await pc.setLocalDescription();
      const seq = this.nextOfferSeq(leg);
      appendLog(
        `[Call]${leg.tag} offer #${seq} (${pc.localDescription?.sdp?.length ?? 0} bytes) -> peer`
      );
      this.sendSignal({ type: 'Offer', sdp: wireDescription(pc.localDescription, seq) }, leg);
      if (seq === 1) void flushAppLogAtMilestone('first offer sent');
    } catch (e) {
      appendLog(`[Call]${leg.tag} creating an offer failed: ${String(e)}`);
    } finally {
      leg.makingOffer = false;
    }
  }

  /**
   * The peer joined a call whose peer connection was built during the ring: it becomes the call's,
   * with what was held back until now - the report ticks, the camera's ladder, and the offer.
   * Runs INSIDE the negotiation queue (`onPeerReady`), so the offer is queued after it, never awaited.
   */
  private adoptRingPeerConnection(leg: CallLeg, pc: RTCPeerConnection): void {
    leg.awaitingPeer = false;
    // No outage before the pairing is evidence about the media this pairing will carry.
    leg.packetsAtLoss = null;
    appendLog(
      `[Call]${leg.tag} the peer joined - the peer connection built during the ring is adopted (ice gathering=${pc.iceGatheringState})`
    );
    this.armCallReport(leg, pc);
    const camera = this.liveCameraTransceiver(leg);
    if (camera?.sender.track) this.startVideoQuality(leg, pc, camera.sender);
    void this.serialized('offer', () => this.offerIfNeeded(leg, pc));
  }

  /**
   * Closes a peer connection built during the ring that never met its peer - at once, not after the
   * ended summary: it holds a TURN allocation for a call nobody answered. `cleanup` closes it too,
   * on the paths that reach it first. Only a 1:1 call's leg is built during the ring.
   */
  private closeRingPeerConnection(why: string): void {
    const leg = this.legs.get(ONE_TO_ONE_LEG);
    if (!leg?.pc || !leg.awaitingPeer) return;
    appendLog(`[Call] closing the peer connection built during the ring (${why})`);
    leg.pc.close();
    leg.pc = null;
    leg.awaitingPeer = false;
    // Its microphone sender died with it: the switch must not `replaceTrack` on a closed sender.
    this.micSwitch?.detachSender();
  }

  /**
   * Opens a leg (WP-GC2): {@link ONE_TO_ONE_LEG}, or a group call's leg to the participant `key`,
   * whose relay seat is `peerId`. Its peer connection is built by {@link initPeerConnection}.
   */
  private openLeg(key: string, peerId: string | null): CallLeg {
    const leg = new CallLeg(key, peerId);
    this.legs.set(key, leg);
    if (leg.isGroup) {
      appendLog(`[Call]${leg.tag} leg opened to ${peerId ?? '?'} (${this.legs.size} leg(s))`);
    }
    return leg;
  }

  /**
   * Closes ONE leg of a group call (WP-GC2): its participant left, or its media could not be
   * carried. Its peer connection, its microphone sender, its camera ladder, its report and its
   * pending E2E check go; its tile goes. WP-C11 (decided 2026-11-13, reversible): the call itself
   * ends only when the LAST other participant has left - a fact the relay states, never a timer.
   */
  private closeLeg(leg: CallLeg, why: string): void {
    if (this.legs.get(leg.key) !== leg) return;
    appendLog(`[Call]${leg.tag} leg closed (${why}) - ${this.legs.size - 1} leg(s) left`);
    // Its last report, while its peer connection is alive.
    this.writeLegEndReport(leg);
    this.resetE2eEvidence(leg);
    this.stopLegVideoQuality(leg);
    this.micSwitch?.detachSender(leg.key);
    leg.pc?.close();
    leg.pc = null;
    this.legs.delete(leg.key);
    this.publishRemoteStream(leg);
    this.syncE2eProven();
    this.updateReconnecting();
    if (this.legs.size > 0) return;
    appendLog('[Call] the last other participant left the group call - it ends here');
    // Notified: the hangup carries no unanswered outcome, so it ends nobody's call; when the relay
    // says no other seat is held, it says `roomEmpty` and a member still rung in the app stops
    // ringing (`onGroupHangup`). A leg that failed while its participant is still seated leaves the
    // room occupied: nothing is claimed.
    this.endCall(true);
  }

  /**
   * A leg whose media never connected. In a 1:1 call that is the call failing, as it always was; in
   * a GROUP call only that participant is unreachable, so only its leg closes (WP-GC2) - the call
   * goes on with the others, and ends through {@link closeLeg} if it was the last.
   */
  private failLeg(leg: CallLeg, why: string): void {
    if (!leg.isGroup) {
      this.failCall(why, this.neverConnectedCause());
      return;
    }
    appendLog(`[Call]${leg.tag} WARN media never connected to this participant (${why})`);
    this.closeLeg(leg, `media never connected: ${why}`);
  }

  /**
   * Builds the peer connection to the OTHER PARTY (no SFU in between), attaches the E2E sender
   * transform to every local track, and lets `negotiationneeded` drive the offers.
   *
   * `awaitingPeer`: the CALLER's build during its ring, before anyone answered. The candidates are
   * gathered now (`iceCandidatePoolSize`, which gathers before any description and surfaces them at
   * the first `setLocalDescription`), and nothing that needs the peer runs - no offer, no report
   * tick, no path check, no video ladder - until `PeerReady` adopts it ({@link adoptRingPeerConnection}).
   * The pool gathers ONE transport: both kinds ride it under BUNDLE.
   */
  private async initPeerConnection(leg: CallLeg, opts: { awaitingPeer?: boolean } = {}) {
    if (!this.currentGroupId || !this.currentCallId || !this.iceServers) {
      throw new Error('No active call context');
    }
    const awaitingPeer = opts.awaitingPeer === true;

    appendLog(
      `[Call]${leg.tag} creating PeerConnection (policy=${CALL_ICE_TRANSPORT_POLICY}, ${this.iceServers.length} ICE server(s)${awaitingPeer ? ', during the ring: gathering now, negotiating once the peer joins' : ''})`
    );
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceTransportPolicy: CALL_ICE_TRANSPORT_POLICY,
      ...(awaitingPeer ? { iceCandidatePoolSize: 1 } : {}),
    });
    leg.pc = pc;
    leg.awaitingPeer = awaitingPeer;
    this.transformEpoch += 1;
    leg.epoch = this.transformEpoch;
    if (!awaitingPeer) this.armCallReport(leg, pc);

    // Counted per peer connection, both directions: a rebuilt one starts from nothing. `gathered`
    // is what ICE produced (the gathering line); `leg.candsOut` what was handed to the socket.
    const gathered = emptyCandidateCounts();
    leg.candsOut = emptyCandidateCounts();
    leg.candsIn = emptyCandidateCounts();
    /** Gathering ended with no relay candidate and no working pair yet - see `onicecandidate`. */
    let relayGap = false;
    /** `icecandidateerror`s of this peer connection: the first of each server and code is named. */
    let candidateErrors = 0;
    const candidateErrorsNamed = new Set<string>();

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        const kind = iceCandidateKindOf(e.candidate.candidate);
        if (!kind) {
          appendLog(
            `[Call]${leg.tag} WARN a local ICE candidate names no known type - not counted`
          );
        } else {
          countCandidate(gathered, kind.type);
        }
        const sent = this.sendSignal(
          { type: 'IceCandidate', candidate: JSON.stringify(e.candidate) },
          leg
        );
        // `cands_out` counts what reached the signalling socket, never what was only gathered.
        if (kind && sent && countCandidate(leg.candsOut, kind.type)) {
          appendLog(`[Call]${leg.tag} first local ${kind.type} candidate (${kind.protocol}) sent`);
        }
      } else {
        appendLog(
          `[Call]${leg.tag} ICE gathering complete (host=${gathered.host} srflx=${gathered.srflx} relay=${gathered.relay} errors=${candidateErrors} ice=${pc.iceConnectionState})`
        );
        this.sendSignal(
          {
            type: 'IceCandidate',
            candidate: JSON.stringify({ candidate: '' } satisfies RTCIceCandidateInit),
          },
          leg
        );
        // A working direct pair stops libwebrtc's gathering before TURN answers (CALL-GATHER-0),
        // and the ICE state the attribute shows here may lag the pair that ended it. So nothing
        // is concluded now: the gap is remembered, and accused only if ICE then FAILS without
        // ever connecting (`oniceconnectionstatechange` below).
        relayGap = relayGapIsSuspect(gathered.relay, pc.iceConnectionState);
      }
    };

    // On the negotiation queue like every other step, so an offer is never made while a frame
    // is half applied.
    pc.onnegotiationneeded = () => this.serialized('offer', () => this.offerIfNeeded(leg, pc));

    // A STUN or TURN server that did not answer a gathering request: the first of each server and
    // code is named (the server's host and port, and the STUN error code - never the local address
    // the event also carries), the rest counted into the gathering line above.
    pc.onicecandidateerror = (e) => {
      const ev = e as RTCPeerConnectionIceErrorEvent;
      candidateErrors += 1;
      const key = `${iceServerHost(ev.url) ?? '?'} code=${ev.errorCode}`;
      if (candidateErrorsNamed.has(key)) return;
      candidateErrorsNamed.add(key);
      appendLog(
        `[Call]${leg.tag} ICE candidate error server=${key} (ice=${pc.iceConnectionState} gathering=${pc.iceGatheringState})`
      );
    };

    pc.onicegatheringstatechange = () => {
      appendLog(`[Call]${leg.tag} iceGatheringState=${pc.iceGatheringState}`);
    };

    pc.onsignalingstatechange = () => {
      appendLog(`[Call]${leg.tag} signalingState=${pc.signalingState}`);
      // `stable` follows a completed negotiation - the media the last path check could not judge
      // (an m-line not negotiated yet) can flow now - and also a ROLLBACK, after which one more
      // check costs a look and never a verdict.
      if (pc.signalingState === 'stable' && leg.pc === pc) {
        this.recheckE2eOnMediaStart('after signalling reached stable', leg);
        this.reportNegotiatedVideoCodecs(pc);
      }
    };

    pc.ontrack = (e) => {
      const { track, receiver, transceiver } = e;
      void this.handleRemoteTrack(leg, track, receiver, transceiver);
    };

    pc.onconnectionstatechange = () => {
      if (leg.pc !== pc) return;
      const state = pc.connectionState;
      appendLog(`[Call]${leg.tag} connectionState=${state}`);
      if (state === 'connected') {
        // Only a RINGING call becomes `incall` here, as in `handleRemoteTrack`: ICE that connects
        // during the 1.5 s summary must not turn `ended` back into a call - the summary's timer would
        // then skip `cleanup`, leaving the microphone open under an overlay that says "in call".
        const callState = get(this.callState);
        if (callState === 'ended' || callState === 'idle') {
          appendLog(
            `[Call]${leg.tag} connected after the call ended (state=${callState}) - not reopened`
          );
          return;
        }
        if (callState === 'calling' || callState === 'incoming') this.callState.set('incall');
        if (get(this.connectedAt) === null) {
          this.connectedAt.set(Date.now());
          void flushAppLogAtMilestone('first connection');
        }
        void pc
          .getStats()
          .then((stats) => {
            // A peer connection replaced meanwhile must not write ITS pair as this leg's last line.
            if (leg.pc === pc) this.logSelectedPath(leg, stats);
          })
          .catch((e: unknown) => appendLog(`[Call]${leg.tag} getStats failed: ${String(e)}`));
        // The RTP streams bind their codec on the first packet, after `connected`: read once
        // the media has had time to flow (a diagnostic read, nothing waits on it).
        setTimeout(() => this.logAudioCodecs(leg, pc), CallService.CODEC_READ_DELAY_MS);
        // ONE path check per peer connection at its first connect (a reconnect does not re-arm
        // it; a rebuilt peer connection does), plus the report at the end (`cleanup`).
        if (!leg.e2eConnectChecked) {
          leg.e2eConnectChecked = true;
          this.scheduleE2ePathCheck(leg, pc, '5 s after connected');
        }
      }
      if (state === 'disconnected') {
        // 'disconnected' is often transient (WebRTC may recover); log but do not tear down.
        appendLog(`[Call]${leg.tag} WebRTC peer connection disconnected (may recover)`);
      }
      if (state === 'failed') {
        if (leg.mediaEverConnected) {
          // A path that HAD connected. Acted on HERE too: Android Chromium was measured reaching
          // connectionState=failed while iceConnectionState stayed `disconnected`.
          this.maybeRestartIce(leg, 'connectionState=failed');
          this.updateReconnecting();
        } else {
          this.failLeg(leg, 'connectionState=failed');
        }
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (leg.pc !== pc) return;
      const iceState = pc.iceConnectionState;
      appendLog(`[Call]${leg.tag} iceConnectionState=${iceState}`);
      if (iceState === 'connected' || iceState === 'completed') {
        if (leg.iceRestarts > 0) {
          appendLog(`[Call]${leg.tag} media path restored after ${leg.iceRestarts} ICE restart(s)`);
        }
        leg.mediaEverConnected = true;
        leg.iceRestarts = 0;
        leg.packetsAtRestart = null;
        leg.restartOfferEpoch = null;
        leg.restartRequestEpoch = null;
        // A group call's tile says its participant is connected from here.
        this.publishTiles();
      } else if (iceState === 'failed' && !leg.mediaEverConnected) {
        // Never connected: there is no path at all, and a restart would find the same candidates.
        appendLog(
          `[Call]${leg.tag} ICE failed - no direct path and no TURN relay pair (check Cloudflare TURN on chat-delivery)`
        );
        if (relayGap) {
          // The call settled with no working pair AND no relay gathered: now the gap is evidence.
          appendLog(
            `[Call]${leg.tag} WARN no TURN relay candidate was gathered and no direct pair worked (Cloudflare TURN unreachable or misconfigured)`
          );
        }
        this.failLeg(leg, 'iceConnectionState=failed');
        return;
      } else if (iceState === 'disconnected' || iceState === 'failed') {
        // A path that had connected and was lost - a network change, a blip. Restart, not end.
        this.maybeRestartIce(leg, `iceConnectionState=${iceState}`);
      }
      this.updateReconnecting();
    };

    if (this.localStream) {
      const tracks = this.localStream.getTracks();
      appendLog(`[Call]${leg.tag} adding ${tracks.length} local track(s) to PeerConnection`);
      for (const track of tracks) {
        // `addTrack` and BOTH transforms of its transceiver in ONE task, nothing awaited between
        // them. Chromium short-circuits a sender or receiver whose transform is not assigned by the
        // end of the task that created it, FOR GOOD: the transform keeps its transformer and is
        // never handed a frame, so clear media leaves and the peer's ciphertext reaches the decoder
        // (CALL-E2E-BYPASS-MI9T, measured on the Mi 9T's WebView 152 and desktop Chrome 155,
        // 2026-10-20 - an await of the worker's `keyReady` here was that task boundary). The key is
        // in the worker since `setupEncryption`. Both ends add an audio track before negotiating,
        // and the polite side's answer reuses this transceiver, so the remote audio always lands on
        // a receiver that already decrypts.
        // The microphone goes out raw or through RNNoise (`CallMicSwitch`); the transform belongs
        // to the SENDER, so a later `replaceTrack` between the two keeps it in the path.
        const micSwitch = track.kind === 'audio' ? this.micSwitch : null;
        const sender = pc.addTrack(micSwitch ? micSwitch.trackToSend() : track, this.localStream);
        const transceiver = pc.getTransceivers().find((t) => t.sender === sender);
        if (!transceiver) throw new Error(`no transceiver for the ${track.kind} sender just added`);
        // A camera's transceiver is held to VP8 BEFORE its transforms, which are told the codec.
        const videoCodec = this.holdVideoToVp8(transceiver, track.kind);
        this.attachSenderTransform(leg, sender, track.kind, videoCodec);
        // A track muted by the OS (or not producing yet) starts sending with no negotiation.
        track.onunmute = () => this.recheckE2eOnMediaStart(`after the local ${track.kind} unmuted`);
        this.attachReceiverTransform(leg, transceiver.receiver, track.kind, videoCodec);
        // After both transforms, in this task: it only QUEUES a `replaceTrack` for later.
        micSwitch?.attachSender(sender, leg.key);
        if (track.kind === 'video') {
          if (!videoCodec) {
            this.refuseCameraSender(pc, sender, track);
            continue;
          }
          leg.cameraTransceiver = transceiver;
          this.startVideoQuality(leg, pc, sender);
        }
      }
      await configureCallAudioSenders(pc, this.callHasVideo, appendLog);
    }
  }

  /** How long after `connected` the E2E worker is asked for its report (see `askE2eReport`). */
  private static readonly E2E_REPORT_DELAY_MS = 5_000;
  /** How long the worker has to answer a report request before the bridge itself is accused. */
  private static readonly E2E_REPORT_ANSWER_MS = 1_500;

  /**
   * Asks the E2E worker for its counters; the caller logs them as ONE line (`describeE2eReport`).
   * WHY (2026-10-19): the Mi 9T logged no worker line in five calls, which could mean a lost
   * message bridge, a transform never handed to the worker, or a transform never fed a frame.
   * Asked, not waited for: no answer within `E2E_REPORT_ANSWER_MS` accuses the bridge in its own
   * line and resolves `null`.
   */
  private askE2eReport(tag: string, worker: Worker): Promise<E2eWorkerReport | null> {
    return new Promise<E2eWorkerReport | null>((resolve) => {
      const onAnswer = (event: MessageEvent<{ type?: string; tag?: string }>) => {
        if (event.data?.type !== 'report' || event.data.tag !== tag) return;
        window.clearTimeout(timer);
        worker.removeEventListener('message', onAnswer);
        if (this.e2eWorkerSilent) {
          this.e2eWorkerSilent = false;
          appendLog(`[Call] E2E worker report (${tag}): the worker answers again`);
        }
        resolve(event.data as E2eWorkerReport);
      };
      const timer = window.setTimeout(() => {
        worker.removeEventListener('message', onAnswer);
        // ONE line per silence, not one per re-check: the next answer says it is over.
        if (!this.e2eWorkerSilent) {
          this.e2eWorkerSilent = true;
          appendLog(
            `[Call] ERROR E2E worker report (${tag}): the worker did not answer in ${CallService.E2E_REPORT_ANSWER_MS} ms - its messages do not reach this thread`
          );
        }
        resolve(null);
      }, CallService.E2E_REPORT_ANSWER_MS);
      worker.addEventListener('message', onAnswer);
      worker.postMessage({ type: 'report', tag });
    });
  }

  /**
   * Forgets every piece of E2E evidence and every pending path check: a new call, or a peer
   * connection rebuilt for a replaced device, earns its claim from its OWN transforms.
   */
  private resetE2eEvidence(leg: CallLeg): void {
    if (leg.e2ePathCheckTimer !== null) {
      window.clearTimeout(leg.e2ePathCheckTimer);
      leg.e2ePathCheckTimer = null;
    }
    leg.e2eConnectChecked = false;
    leg.lastPathLine = null;
    // A rebuilt peer connection's end report judges frames only once ITS check has run.
    this.e2eReportFired = false;
    leg.e2eRechecks = 0;
    leg.e2ePathInconclusive = false;
    leg.e2eLastUnjudged = '';
    leg.e2ePrevPackets = null;
    leg.e2eClaimWithdrawn = false;
    this.e2eWorkerSilent = false;
    leg.e2eSenderSeen = false;
    leg.e2eReceiverSeen = false;
    leg.e2eProven = false;
    this.syncE2eProven();
  }

  /** Writes the `selected path` line when the pair differs from the last one logged for `leg`. */
  private logSelectedPath(leg: CallLeg, stats: RTCStatsReport): void {
    const line = selectedPathToLog(leg.lastPathLine, stats);
    if (line === null) return;
    leg.lastPathLine = line;
    appendLog(`[Call]${leg.tag} selected path ${line}`);
  }

  /**
   * Arms ONE path check `E2E_REPORT_DELAY_MS` from now for `pc` (a check already pending covers
   * this trigger too). Triggers: the first `connected` of a peer connection, a camera added, a new
   * remote m-line - each is media the previous check did not see. The delay only lets packets flow
   * so there is something to compare; the verdict is the comparison (`checkE2eInPath`).
   */
  private scheduleE2ePathCheck(leg: CallLeg, pc: RTCPeerConnection, why: string): void {
    // A peer connection still waiting for its peer has no media to judge: its first `connected`
    // arms the check, after the adoption.
    if (leg.awaitingPeer && pc === leg.pc) return;
    const worker = this.encryptionWorker;
    if (!worker) {
      appendLog(`[Call]${leg.tag} WARN E2E path check (${why}) not armed: no worker`);
      return;
    }
    // A check already pending KEEPS its deadline and takes this trigger's reason too: re-arming
    // on every trigger could postpone it for ever (review S2 of #2158). Media too young to be
    // judged at that deadline makes the check inconclusive, and it re-arms itself.
    if (leg.e2ePathCheckTimer !== null) {
      leg.e2ePathCheckReason = `${leg.e2ePathCheckReason}, ${why}`;
      return;
    }
    leg.e2ePathCheckReason = why;
    leg.e2ePathCheckTimer = window.setTimeout(() => {
      leg.e2ePathCheckTimer = null;
      this.e2eReportFired = true;
      void this.checkE2eInPath(leg, pc, worker, leg.e2ePathCheckReason);
    }, CallService.E2E_REPORT_DELAY_MS);
  }

  /**
   * The worker's report, and the PROOF it is read against: this peer connection's RTP packets as
   * the PREVIOUS check read them. A side and kind that had packets then and still no frame through
   * a transform of THIS peer connection now is media around the worker - clear media sent, or the
   * peer's ciphertext fed to the decoder - and the call ENDS, typed (`CallE2eBypassedError`).
   *
   * WHY the previous reading and not this one (review of #2159): `packetsReceived` counts packets,
   * and a video frame reaches the receiver transform only once all its packets are in, so a stream
   * whose first packets landed just before this read has packets and no frame yet - a healthy call
   * that a joined trigger checked early would have been ended. A whole check interval later, every
   * packet counted then has had its frame through the transform. A kind with packets now and no
   * frame, and no earlier reading, is too YOUNG: re-checked, never judged.
   *
   * Media too young, an m-line not negotiated yet, or a kind with no packet (`inconclusiveMedia`)
   * re-arms the check, up to `CALL_E2E_PATH_RECHECKS` times; past that the claim is WITHDRAWN and
   * the next event that starts media re-checks (`recheckE2eOnMediaStart`). NO ANSWER from the
   * worker withdraws the claim the same way and re-checks. No stats proves nothing: logged.
   */
  private async checkE2eInPath(
    leg: CallLeg,
    pc: RTCPeerConnection,
    worker: Worker,
    why: string
  ): Promise<void> {
    const recheck = leg.e2eRechecks > 0;
    let packets: RtpPacketCounts | null = null;
    let stats: RTCStatsReport | null = null;
    let statsError = '';
    try {
      stats = await pc.getStats();
      packets = rtpPacketCounts(stats);
    } catch (e) {
      statsError = String(e);
    }
    const epoch = leg.epoch;
    // Without packets there is nothing to read the frames against: the worker is not asked.
    const report = packets ? await this.askE2eReport(why, worker) : null;
    // Stale FIRST: a check of a replaced peer connection may not withdraw the new one's claim.
    if (leg.pc !== pc || this.encryptionWorker !== worker) {
      appendLog(
        `[Call]${leg.tag} E2E path check (${why}) dropped: its peer connection was replaced or the call ended`
      );
      return;
    }
    // After the stale guard: only the live peer connection's pair is the leg's path.
    if (stats) this.logSelectedPath(leg, stats);
    if (!packets) {
      // Unverifiable, exactly as a worker that does not answer: withdrawn, and re-checked.
      this.withdrawE2eClaim(leg, why, 'the stats cannot be read');
      this.recheckE2ePath(leg, pc, why, [`getStats failed (${statsError})`], 'no packet counts');
      return;
    }
    const counts = describePacketCounts(packets);
    if (!report) {
      this.withdrawE2eClaim(leg, why, 'the worker cannot be asked');
      this.recheckE2ePath(leg, pc, why, ['the worker did not answer'], counts);
      return;
    }
    const facts = readE2eEngineFacts();
    const prev = leg.e2ePrevPackets;
    leg.e2ePrevPackets = packets;
    const sides = prev ? e2eBypassedSides(report, prev, epoch) : [];
    if (prev && sides.length > 0) {
      appendLog(describeE2eReport(report, facts, true, epoch));
      const frames = sides
        .map((k) => {
          const [side, kind] = k.split(':') as ['sender' | 'receiver', 'audio' | 'video'];
          return `${k}=${framesFor(report, epoch, side, kind)}`;
        })
        .join(' ');
      appendLog(
        `[Call]${leg.tag} ERROR E2E path check (${why}): media flowed AROUND the transform on ${sides.join(' and ')} (previous check ${describePacketCounts(prev)}; now ${counts}; frames ${frames})`
      );
      this.failCall('E2E transform bypassed', new CallE2eBypassedError(sides));
      return;
    }
    const unjudged = [
      ...e2eBypassedSides(report, packets, epoch).map((k) => `${k}${CARRIED_NO_FRAME_YET}`),
      ...inconclusiveMedia(
        pc.getTransceivers().map((t) => ({
          kind: t.receiver.track?.kind ?? t.sender.track?.kind ?? '',
          currentDirection: t.currentDirection ?? null,
          hasTrack: !!t.sender.track,
          stopped: t.currentDirection === 'stopped',
        })),
        packets
      ),
    ];
    if (unjudged.length === 0) {
      appendLog(describeE2eReport(report, facts, true, epoch));
      leg.e2eRechecks = 0;
      leg.e2ePathInconclusive = false;
      leg.e2eLastUnjudged = '';
      // THE SUCCESS LINE, worded as what it proved: every packet counted on every side carried a
      // frame through the transform (the bypass check above found none around it).
      appendLog(
        `[Call]${leg.tag} E2E path check (${why}): PASS - all media went through the E2E transform (${counts})`
      );
      // A call carrying video says, at each conclusive check, whether the picture DECODES - an
      // encrypted frame can reach the decoder and still never show (frame rate, freezes, PLIs).
      if (stats && packets.sent.video + packets.received.video > 0) {
        appendLog(`[Call]${leg.tag} ${describeVideoStats(stats)}`);
      }
      if (leg.e2eClaimWithdrawn) {
        leg.e2eClaimWithdrawn = false;
        this.claimE2eIfProven(leg);
      }
      return;
    }
    // A re-check's report is logged only with a changed verdict below, and never judged: its media
    // is the one the check already said it cannot judge yet.
    if (!recheck) appendLog(describeE2eReport(report, facts, true, epoch));
    this.recheckE2ePath(leg, pc, why, unjudged, counts);
  }

  /**
   * A check could not judge `unjudged`: re-armed while the budget lasts, logged only when what it
   * cannot judge CHANGES; past the budget, the claim is withdrawn and an event that starts media
   * re-checks (`recheckE2eOnMediaStart`).
   */
  private recheckE2ePath(
    leg: CallLeg,
    pc: RTCPeerConnection,
    why: string,
    unjudged: readonly string[],
    counts: string
  ): void {
    leg.e2ePathInconclusive = true;
    const state = unjudged.join(', ');
    // Packets with no frame YET is judged by the very next check - a frame through the transform,
    // or a bypass against this reading - so that state cannot repeat, and its next check is owed
    // OUTSIDE the budget: spending the budget must never drop a verdict that is one check away.
    const verdictNext = unjudged.some((u) => u.endsWith(CARRIED_NO_FRAME_YET));
    if (!verdictNext && leg.e2eRechecks >= CALL_E2E_PATH_RECHECKS) {
      appendLog(
        `[Call]${leg.tag} WARN E2E path check (${why}): still not judged after ${CALL_E2E_PATH_RECHECKS} re-checks (${state}; ${counts}) - waiting for media to start`
      );
      this.withdrawE2eClaim(leg, why, `media not judged (${state})`);
      return;
    }
    if (!verdictNext) leg.e2eRechecks += 1;
    if (state !== leg.e2eLastUnjudged) {
      leg.e2eLastUnjudged = state;
      appendLog(
        `[Call]${leg.tag} E2E path check (${why}): not yet judged: ${state} (${counts}) - re-checking, at most ${CALL_E2E_PATH_RECHECKS} times`
      );
    }
    this.scheduleE2ePathCheck(leg, pc, 're-check');
  }

  /** What a report says that the peer connection and the worker do not, stamped at THIS moment. */
  private reportStamp(
    leg: CallLeg,
    phase: CallReportContext['phase']
  ): Omit<CallReportContext, 'ice' | 'e2e'> {
    // A group call's report names its leg, so the lines of two participants are told apart.
    const callId = this.currentCallId ?? '-';
    return {
      callId: leg.isGroup ? `${callId}/${leg.key.slice(0, 8)}` : callId,
      phase,
      durMs: this.tapAt === null ? 0 : performance.now() - this.tapAt,
      ringMs: this.ringMs,
      connectMs: this.connectMs,
      engine: currentEngine(),
      ns: this.micSwitch?.reportState() ?? null,
      nsFallbacks: this.micSwitch?.fallbackCount() ?? null,
      candsIn: leg.pc ? leg.candsIn : null,
      candsOut: leg.pc ? leg.candsOut : null,
    };
  }

  /**
   * Starts reading one `[CALL_REPORT]` of `pc`: its ICE state now, its stats and the worker's
   * counts (`askE2eReport`, bounded, `null` when the worker does not answer). Both reads START
   * here, so the end report reads a peer connection and a worker that are still alive. It never
   * rejects: a failed read is carried as `error`, to be said when the line is due.
   */
  private readCallReport(
    pc: RTCPeerConnection,
    phase: CallReportContext['phase']
  ): Promise<
    { stats: RTCStatsReport; e2e: E2eWorkerReport | null; ice: string } | { error: unknown }
  > {
    const worker = this.encryptionWorker;
    const ice = pc.iceConnectionState;
    return Promise.all([
      pc.getStats(),
      worker ? this.askE2eReport(`call report ${phase}`, worker) : Promise.resolve(null),
    ]).then(
      ([stats, e2e]) => ({ stats, e2e, ice }),
      (error: unknown) => ({ error })
    );
  }

  /**
   * Writes the line of a reading begun by `readCallReport` and returns its snapshot - or, when the
   * stats could not be read, says so and returns `null`. A tick of a peer connection rebuilt
   * meanwhile is not a failure: it is named as dropped.
   */
  private async logCallReport(
    leg: CallLeg,
    pc: RTCPeerConnection,
    reading: ReturnType<CallService['readCallReport']>,
    stamp: Omit<CallReportContext, 'ice' | 'e2e'>,
    previous: MediaSnapshot | null
  ): Promise<MediaSnapshot | null> {
    const read = await reading;
    if ('error' in read) {
      appendLog(
        stamp.phase === 'tick' && leg.pc !== pc
          ? `[Call]${leg.tag} call report tick dropped - its peer connection was rebuilt while it was read`
          : `[Call]${leg.tag} WARN call report (${stamp.phase}) not written: ${String(read.error)}`
      );
      return null;
    }
    const report = buildCallReport(
      read.stats,
      { ...stamp, ice: read.ice, e2e: read.e2e },
      previous
    );
    appendLog(report.line);
    return report.snapshot;
  }

  /**
   * Arms the next 10 s `[CALL_REPORT]` tick of `pc`. A tick reports only while the call is
   * `incall` (before that there is nothing to rate) and re-arms itself once its line is written,
   * for as long as `pc` is the call's peer connection.
   */
  private armCallReport(leg: CallLeg, pc: RTCPeerConnection): void {
    this.stopCallReports(leg);
    leg.reportTimer = window.setTimeout(() => {
      leg.reportTimer = null;
      if (leg.pc !== pc) return;
      if (get(this.callState) !== 'incall') {
        this.armCallReport(leg, pc);
        return;
      }
      // Before the line is stamped, so its `ns=` already says a worklet caught not processing.
      this.micSwitch?.checkProgress();
      const inFlight = {
        pc,
        snapshot: this.logCallReport(
          leg,
          pc,
          this.readCallReport(pc, 'tick'),
          this.reportStamp(leg, 'tick'),
          leg.lastSnapshot
        ).then((snapshot) => {
          if (leg.reportInFlight === inFlight) leg.reportInFlight = null;
          if (leg.pc !== pc) return snapshot;
          if (snapshot) leg.lastSnapshot = snapshot;
          // Not after the end report began: it stopped the ticks, and `callState` says it.
          if (get(this.callState) === 'incall') this.armCallReport(leg, pc);
          return snapshot;
        }),
      };
      leg.reportInFlight = inFlight;
    }, CALL_REPORT_INTERVAL_MS);
  }

  private stopCallReports(leg: CallLeg): void {
    if (leg.reportTimer !== null) {
      window.clearTimeout(leg.reportTimer);
      leg.reportTimer = null;
    }
  }

  /**
   * The END `[CALL_REPORT]`, once per call that built a peer connection - one per LEG of a group
   * call: stamped and READ now, while the peer connections and the worker are alive (`cleanup`
   * releases them when the summary closes), and WRITTEN after a tick still in flight, so no tick
   * line follows it.
   */
  private writeEndReport(): void {
    for (const leg of this.legs.values()) this.writeLegEndReport(leg);
  }

  /** One leg's END `[CALL_REPORT]` (see {@link writeEndReport}); a leg that closes writes its own. */
  private writeLegEndReport(leg: CallLeg): void {
    const pc = leg.pc;
    if (!pc) return;
    this.stopCallReports(leg);
    const stamp = this.reportStamp(leg, 'end');
    const reading = this.readCallReport(pc, 'end');
    const tick = leg.reportInFlight;
    const previous = leg.lastSnapshot;
    // Written after a tick in flight, so no tick line follows it; rated against that tick only if
    // it read THIS peer connection - an old one's totals would make a negative or bogus rate.
    void (tick?.snapshot ?? Promise.resolve(null)).then((tickSnapshot) =>
      this.logCallReport(
        leg,
        pc,
        reading,
        stamp,
        (tick?.pc === pc ? tickSnapshot : null) ?? previous
      )
    );
  }

  /** How long after `connected` the negotiated audio codecs are read (see `logAudioCodecs`). */
  private static readonly CODEC_READ_DELAY_MS = 3_000;

  /**
   * Logs the audio codec each direction is bound to and the order each SDP offered them in. WHY
   * (2026-10-19): an iPhone's audio reached every receiver as noise while all Chromium pairs were
   * clean, and which codec WebKit really sends was in no log. Codec names only, never an address.
   */
  private logAudioCodecs(leg: CallLeg, pc: RTCPeerConnection): void {
    if (leg.pc !== pc || pc.connectionState !== 'connected') return;
    void pc
      .getStats()
      .then((stats) =>
        appendLog(
          `[Call] ${describeAudioCodecs(stats)} | local m=audio ${audioCodecOrder(pc.localDescription?.sdp)} | remote m=audio ${audioCodecOrder(pc.remoteDescription?.sdp)}`
        )
      )
      .catch((e: unknown) => appendLog(`[Call] getStats (codecs) failed: ${String(e)}`));
  }

  /**
   * Writes one frame to the signalling socket. A frame that cannot leave is named, never dropped
   * silently. A GROUP call's frame for one leg is ADDRESSED to that leg's seat (`to`, WP-GC2), and the
   * relay stamps `from`; a 1:1 call's frames carry no `to`, byte for byte as before group calls.
   */
  /** Sends one signalling frame; `true` when it was handed to an OPEN socket. */
  private sendSignal(msg: Record<string, unknown>, leg?: CallLeg): boolean {
    if (this.signaledWs && this.signaledWs.readyState === WebSocket.OPEN) {
      const frame = leg?.isGroup && leg.peerId ? { ...msg, to: leg.peerId } : msg;
      this.signaledWs.send(JSON.stringify(frame));
      return true;
    }
    appendLog(
      `[Call] signalling ${String(msg.type)} NOT sent - socket ${this.signaledWs ? `state ${this.signaledWs.readyState}` : 'absent'}`
    );
    return false;
  }

  /**
   * Derives this call's two media keys - one per direction, `role` deciding which one this device
   * sends with (`utils/callKeys.ts`) - and puts them in the worker. The log carries a SHA-256
   * fingerprint of each, never key bytes: one side's `send_fp` equals the other's `recv_fp` exactly
   * when the two ends agree, which two exported logs can show.
   */
  private async setupEncryption(groupId: string, callId: string, role: CallRole, seq: number) {
    this.assertSetupLive(seq, 'before the keys');
    if (this.groupCall) {
      await this.setupGroupEncryption(groupId, callId, seq);
      return;
    }
    const keys = await deriveCallKeys(
      (g, label, context, length) => this.mlsService.exportSecret(g, label, context, length),
      groupId,
      callId,
      role
    );
    try {
      this.assertSetupLive(seq, 'after the key export');
    } catch (e) {
      // Derived for a call that is over: zeroed here, never handed to a worker.
      keys.send.fill(0);
      keys.receive.fill(0);
      throw e;
    }
    this.dropCallKeys();
    this.callKeys = keys;
    // Not awaited: the digests are a diagnostic, and the call's setup does not wait on them.
    void Promise.all([keyFingerprint(keys.send), keyFingerprint(keys.receive)]).then(
      ([send, receive]) =>
        appendLog(
          `[Call] media keys derived from MLS (role=${role} send_fp=${send} recv_fp=${receive}, sha256)`
        ),
      (e: unknown) =>
        appendLog(
          `[Call] media keys derived from MLS (role=${role}, fingerprint failed: ${String(e)})`
        )
    );
    // The keys go INTO the worker now, before any track is added: the transforms are attached in
    // the task that creates their sender, where nothing may be awaited (`attachSenderTransform`).
    await this.ensureWorkerKeyReady();
    // A cleanup during the wait terminated that worker and dropped its memo and the keys.
    this.assertSetupLive(seq, 'after the worker took the keys');
    appendLog('[Call] E2E worker holds the call keys');
  }

  /**
   * A GROUP call's keys (WP-GC2, `utils/callKeys.ts` `deriveGroupCallKeys`): this device's send key
   * and one receive key per other member of the conversation, read off the MLS TREE - the only
   * authority on who can read the group. This user's id is the one whose leaf carries THIS device.
   * A participant who joined the conversation after this derivation is keyed when its leg opens
   * (`ensureReceiveKey`). The log carries fingerprints, never bytes.
   */
  private async setupGroupEncryption(groupId: string, callId: string, seq: number) {
    this.watchGroupRemoval(groupId);
    const leaves = await this.mlsService.getGroupMemberIdentities(groupId);
    this.assertSetupLive(seq, 'after the member read');
    const deviceId = this.mlsService.getDeviceId();
    const own = leaves.find((leaf) => leaf.slice(leaf.lastIndexOf(':') + 1) === deviceId);
    if (!own) throw new CallE2eSetupError('this device has no leaf in the conversation');
    const self = peerUserOf(own);
    const keys = await deriveGroupCallKeysForRoster(
      async () => (await this.mlsService.getGroupMemberIdentities(groupId)).map(peerUserOf),
      (g, label, context, length) => this.mlsService.exportSecretAtEpoch(g, label, context, length),
      groupId,
      callId,
      self
    );
    try {
      this.assertSetupLive(seq, 'after the key export');
    } catch (e) {
      keys.send.fill(0);
      for (const k of keys.receive.values()) k.fill(0);
      throw e;
    }
    this.dropCallKeys();
    this.selfUserId = self;
    this.groupKeys = keys;
    void keyFingerprint(keys.send).then(
      (send) =>
        appendLog(
          `[Call] group media keys derived from MLS (epoch=${keys.epoch} key_id=${keys.keyId} send_fp=${send}, ${keys.receive.size} participant key(s), sha256)`
        ),
      (e: unknown) =>
        appendLog(`[Call] group media keys derived (fingerprint failed: ${String(e)})`)
    );
    await this.ensureWorkerKeyReady();
    this.assertSetupLive(seq, 'after the worker took the keys');
    appendLog('[Call] E2E worker holds the group call keys');
    this.startKeyEpochWatch(groupId, callId);
    // A row retired BEFORE the setup began, with the group still held and active, fails no roll and
    // wakes nothing (the listener only hears a retirement that happens after it subscribed): read
    // the row once now. A retirement DURING the setup does wake the listener. Silent when the row is
    // not retired, the ordinary start.
    this.leaveIfGroupGone(
      groupId,
      this.groupRemovalWatch?.signal,
      'checked at the watch start'
    ).catch((e: unknown) =>
      appendLog(`[Call] ERROR the watch-start membership check failed (${String(e)})`)
    );
  }

  /**
   * THE CALL KEY FOLLOWS THE GROUP'S EPOCH (`utils/callKeyRollover.ts`): from the moment the group
   * keys are in the worker, an epoch move of the conversation (an add, a remove, an update commit)
   * rolls them ({@link rollGroupKeys}), once per move. Woken by every event after which the epoch
   * can have moved (`whenGroupMayHaveMoved`: a frame applied or commit settled, a pull of the group
   * ending, a session catch-up ending). Ended by `cleanup`, and by a new keying of the same call.
   *
   * A FAILED ROLL NEVER ENDS THE WATCH AND NEVER LEAVES THE CALL SEALING UNDER AN OLD KEY: the send
   * key the call holds is one the new epoch no longer authorises (a member the commit removed holds
   * it too), so a failure withdraws it ({@link holdSending}) - the call goes quiet, at ERROR and with
   * a toast - and the next wake derives again.
   */
  private startKeyEpochWatch(groupId: string, callId: string): void {
    this.keyEpochWatch?.abort();
    const ac = new AbortController();
    this.keyEpochWatch = ac;
    const mls = this.mlsService;
    void watchCallKeyEpoch({
      whenFrameApplied: (signal) =>
        whenGroupMayHaveMoved(
          {
            frameApplied: (sig) => mls.whenGroupFrameApplied(groupId, sig),
            drainedNow: () => mls.groupDrainedNow(groupId),
            whenDrained: (sig) => mls.whenGroupDrained(groupId, sig),
            catchUp: (sig) => whenNextCatchUp(sig),
            sessionEnded,
          },
          signal
        ),
      roll: () => this.rollGroupKeys(groupId, callId, ac.signal),
      onRollFailed: (e) => {
        if (e instanceof CallKeyMembershipLostError) {
          this.leaveRemovedCall(
            ac.signal,
            `the exporter refused and the group is gone (${String(e.cause)})`
          );
        } else this.holdSending(ac.signal, e);
      },
      signal: ac.signal,
    }).catch((e: unknown) => {
      if (ac.signal.aborted) return;
      // The group's own event source failed (the session ended): no later roll can come.
      this.holdSending(ac.signal, e);
      appendLog(`[Call] ERROR the call-key watch ended (${String(e)}) - nothing more is sent`);
    });
  }

  /**
   * Subscribes to every way this device learns it left the call's group, WITHOUT WAITING for a
   * group event (a removed device gets none): a conversation row retired as removed
   * (`onConversationRetired`, written by every removal that keeps the row) and a conversation
   * deleted from this device for good (`registerGroupFollower` `removed`, announced by both purge
   * paths: a sibling device's deletion, a self-leave, discovery's dismissed purge). Each is only a
   * WAKE: the retirement re-reads the facts ({@link whyLeftGroup}); a purge leaves no row to read,
   * so it is the fact itself. Both stop with {@link groupRemovalWatch} (the call's cleanup).
   */
  private watchGroupRemoval(groupId: string): void {
    this.groupRemovalWatch?.abort();
    const ac = new AbortController();
    this.groupRemovalWatch = ac;
    const stopRetired = onConversationRetired((retiredGroupId) => {
      if (retiredGroupId !== groupId) return;
      this.leaveIfGroupGone(groupId, ac.signal, 'the conversation was retired').then(
        (left) => {
          if (!left && !ac.signal.aborted) {
            appendLog(
              '[Call] the conversation was retired but its row does not say removed: the call stays'
            );
          }
        },
        (e: unknown) => appendLog(`[Call] ERROR leaving after a retirement failed (${String(e)})`)
      );
    });
    const stopFollower = registerGroupFollower({
      removed: async (removedGroupId) => {
        if (removedGroupId !== groupId) return;
        this.leaveRemovedCall(ac.signal, 'the conversation was deleted from this device');
      },
    });
    ac.signal.addEventListener(
      'abort',
      () => {
        stopRetired();
        stopFollower();
      },
      { once: true }
    );
  }

  /**
   * THIS DEVICE WAS REMOVED from the call's group, learnt either from the exporter's refusal with
   * membership false (`CallKeyMembershipLostError`, the Remove commit applied and the state still
   * held), from the conversation row retired as removed (`whyLeftGroup`), or from the group follower's
   * `removed` (a purge: the conversation was deleted from this device, no row is left to read).
   * No key can follow a group it is no longer in, and a removed member must leave the call rather than sit in it with a withdrawn key. The call
   * ends locally as a failure, at ERROR: no hangup notice (the group no longer accepts one from this
   * device) and no call record (it would be written into the conversation this device left).
   * `evidence` says which fact told it.
   */
  private leaveRemovedCall(signal: AbortSignal, evidence: string): void {
    if (signal.aborted) return;
    // A call already showing its ended summary (or idle) has nothing to leave: the watch lives until
    // that summary's cleanup, and a removal landing in that window must not toast for a finished call.
    const state = get(this.callState);
    if (state === 'idle' || state === 'ended') {
      appendLog(`[Call] the group was left while the call is already ${state} (${evidence})`);
      return;
    }
    appendLog(
      `[Call] ERROR this device was removed from the call's group (${evidence}) - leaving the call`
    );
    showToast(m.call_group_membership_lost(), 'error');
    this.endCall(false, undefined, false, true, false);
  }

  /**
   * Types a failed export at the throw: the exporter refusing because this device is no longer a
   * member (a fact, never an error message: {@link whyLeftGroup}) is
   * {@link CallKeyMembershipLostError}; anything else (a teardown, a manager not ready, a refused
   * export, a drop for a repair) is {@link CallKeyExportError}, which keeps sending withdrawn until
   * the next group event retries.
   */
  private async typeExportFailure(groupId: string, cause: unknown): Promise<Error> {
    appendLog(`[Call] the group's exporter refused the call-key export (${String(cause)})`);
    const why = await this.whyLeftGroup(groupId);
    if (why !== null) {
      appendLog(`[Call] the export refusal is a removal: ${why}`);
      return new CallKeyMembershipLostError(groupId, { cause });
    }
    return new CallKeyExportError({ cause });
  }

  /**
   * WHETHER THIS DEVICE HAS LEFT the call's group, from facts and never from an error message, or
   * null when nothing proves it. In order:
   * 1. the conversation row is retired as removed: that IS the removal, whatever the MLS state says
   *    (a retirement on a server refusal, a self-leave or discovery's `markRemoved` happens with
   *    the state still held and active, and the server stops delivering to a non-member, so no
   *    frame will ever say more). A later Welcome is a new join: it re-activates the row and its
   *    frame belongs to a later call, this one has ended;
   * 2. `isGroupActive` false: a Remove commit applied with the state still held;
   * 3. otherwise null - including a state that is GONE with the row not retired, which is a repair in
   *    flight (fork recovery, a re-admission awaiting its Welcome): sending stays withdrawn and the
   *    rejoin's own event re-arms the watch. A membership read failing for another reason proves
   *    nothing either. A conversation DELETED outright leaves no row to read: it is heard as an
   *    event instead ({@link watchGroupRemoval}).
   */
  private async whyLeftGroup(groupId: string): Promise<string | null> {
    if (this.chatNotifier?.isConversationRemoved?.(groupId) === true) {
      return 'the conversation row is retired as removed';
    }
    try {
      if ((await this.mlsService.isGroupActive(groupId)) === false) {
        return 'the group reports this device is no longer a member';
      }
    } catch (inner) {
      appendLog(`[Call] the membership read failed (${String(inner)}) and the row is not retired`);
    }
    return null;
  }

  /**
   * Leaves the call when {@link whyLeftGroup} says the group was left; true when it did. `trigger`
   * names what made it look, for the log.
   */
  private async leaveIfGroupGone(
    groupId: string,
    signal: AbortSignal | undefined,
    trigger: string
  ): Promise<boolean> {
    if (!signal || signal.aborted) return false;
    const why = await this.whyLeftGroup(groupId);
    if (why === null) return false;
    this.leaveRemovedCall(signal, `${trigger}: ${why}`);
    return true;
  }

  /**
   * A rollover FAILED: this device must not go on sealing under the key of the epoch the group has
   * left. The worker drops its send key (`holdSend`: every outgoing frame is then dropped, the
   * receive keys kept), the failure is said at ERROR with the evidence, the user is told once, and
   * every leg waiting for a participant's key is failed (`rollWaits`) instead of waiting for a
   * rollover that did not happen. The watch is still alive: its next wake retries.
   */
  private holdSending(signal: AbortSignal, cause: unknown): void {
    if (signal.aborted) return;
    const why = String(cause);
    if (why === this.holdCause) {
      this.holdRepeats++;
    } else {
      this.flushHoldRepeats();
      this.holdCause = why;
      appendLog(
        `[Call] ERROR the call keys could not follow the group's epoch (${why}) - sending is withdrawn until a rollover succeeds, cleared by ${cause instanceof CallKeyExportError ? cause.clearedBy : 'the next successful roll'} (held epoch ${this.groupKeys?.epoch ?? '?'})`
      );
    }
    this.encryptionWorker?.postMessage({ type: 'holdSend' });
    // Said ONCE per withdrawal: `sendHeld` is also raised by a proven move before the derivation
    // ({@link rollGroupKeys}), which is no failure and says nothing.
    if (!this.sendHeldReported) showToast(m.call_group_send_held(), 'error');
    this.sendHeldReported = true;
    this.sendHeld = true;
    for (const w of this.rollWaits) w.reject(cause);
    this.rollWaits.clear();
  }

  /** Says how many wakes were refused again for the cause already said, then forgets the cause. */
  private flushHoldRepeats(): void {
    if (this.holdRepeats > 0) {
      appendLog(
        `[Call] the call keys were refused ${this.holdRepeats} more time(s) for the same reason (${this.holdCause ?? '?'})`
      );
    }
    this.holdCause = null;
    this.holdRepeats = 0;
  }

  /**
   * ROLLS THE GROUP KEYS to the group's current epoch: every key is derived again with the SAME
   * exporter label and context (`deriveGroupCallKeysForRoster`: the keys of ONE epoch, as the export
   * itself reports it, over a roster proved to match), and handed to the worker in ONE command
   * (`rollGroupKeys`, carrying a `rollId` its answer echoes), which switches this device's sender to
   * the new key at that command and keeps each peer's previous key only until the peer's first frame
   * under the new one opens. Nothing is awaited between the commit being processed and the command
   * being posted but the export itself, and the worker applies commands in the order posted, so every
   * frame sealed after it carries the new id. A member the commit removed is absent from the set:
   * it is given no key, so nothing is sealed under a key it holds. Keys derived for a call that
   * ended meanwhile are zeroed, never handed over. THROWS on any failure - the watch holds sending.
   */
  private async rollGroupKeys(groupId: string, callId: string, signal: AbortSignal): Promise<void> {
    const base = this.groupKeys;
    const worker = this.encryptionWorker;
    const self = this.selfUserId;
    if (!base || !worker || !self)
      throw new CallE2eSetupError('a key rollover outside a keyed call');
    // ONE EXPORT BEFORE THE FULL DERIVATION: the wake came because `getEpoch` (a JS cache on Tauri,
    // which may lag or read empty) disagrees with the held keys, and it may be the cache that is
    // wrong. The export names its own epoch, so this device's own send key (one export, not one per
    // member) proves whether the group moved. Same epoch, sending not withdrawn: nothing to roll,
    // and no per-member derivation on every wake. Never a memo of the cache's answer: a cache stuck
    // on a wrong value would then hide a real move from the one thing that proves it.
    const exportAt = async (g: string, label: string, context: Uint8Array, length: number) => {
      try {
        return await this.mlsService.exportSecretAtEpoch(g, label, context, length);
      } catch (e) {
        throw await this.typeExportFailure(groupId, e);
      }
    };
    const probe = await deriveSenderKeyAt(exportAt, groupId, callId, self);
    probe.key.fill(0);
    if (probe.epoch === base.epoch && !this.sendHeld) {
      const reading = this.mlsService.getEpoch(groupId);
      if (reading !== this.laggingEpochReading) {
        this.laggingEpochReading = reading;
        // Only a cache that CANNOT be explained accuses: no entry (`getEpoch` answers 0 for a group
        // it holds none for) or a reading ABOVE the epoch the export proves. A reading between 1 and
        // the held epoch is an ordinary refresh still in flight, which a healthy call meets once per
        // epoch: debug only.
        const defect = reading === 0 || reading > probe.epoch;
        const line = `the epoch cache reads ${reading} but one export proves the call keys are current at epoch ${probe.epoch} - nothing to roll`;
        if (defect) appendLog(`[Call] WARN ${line}`);
        else {
          // Not an accusation, but in the exported call log too: console.debug never reaches it.
          console.debug(`[Call] ${line} (a refresh in flight)`);
          appendLog(`[Call] debug: ${line} (a refresh in flight)`);
        }
      }
      return;
    }
    // THE EXPORT PROVED A MOVE (or sending is already withdrawn): the send key the worker holds is
    // of an epoch the group has left, and a removed member holds it too. Withdraw it NOW, before the
    // N+1 derivation, so no frame is sealed under it while the derivation runs. The roll command
    // installs the new send key and releases the hold; any early return below leaves `sendHeld`
    // raised, so the next wake's same-epoch roll restores sending instead of leaving it withdrawn.
    if (!this.sendHeld) {
      appendLog(
        `[Call] the export proves the group moved (epoch ${base.epoch} -> ${probe.epoch}) - sending is withdrawn while the call keys are derived`
      );
      this.sendHeld = true;
      worker.postMessage({ type: 'holdSend' });
    }
    const keys = await deriveGroupCallKeysForRoster(
      async () => (await this.mlsService.getGroupMemberIdentities(groupId)).map(peerUserOf),
      exportAt,
      groupId,
      callId,
      self
    );
    const zero = () => {
      keys.send.fill(0);
      for (const k of keys.receive.values()) k.fill(0);
    };
    if (signal.aborted || this.groupKeys !== base || this.encryptionWorker !== worker) {
      zero();
      return;
    }
    appendLog(
      `[Call] the group moved to epoch ${keys.epoch} - rolling the call keys (key_id ${base.keyId} -> ${keys.keyId}, ${keys.receive.size} participant key(s))`
    );
    const rollId = this.nextRollId++;
    await new Promise<void>((resolve, reject) => {
      const settle = () => {
        worker.removeEventListener('message', onMessage);
        this.receiveKeyWaits.delete(abandon);
      };
      const abandon = () => {
        settle();
        zero();
        resolve();
      };
      // Only THIS command's answer: a `keyError` of another command (a late participant's key, a
      // drop) names no rollover and is none of this one's business.
      const onMessage = (
        event: MessageEvent<{ type: string; rollId?: number; detail?: string }>
      ) => {
        if (event.data?.rollId !== rollId) return;
        if (event.data.type === 'keysRolled') {
          settle();
          resolve();
        } else if (event.data.type === 'keyError') {
          settle();
          zero();
          reject(new CallE2eSetupError(event.data.detail ?? 'the worker refused the key rollover'));
        }
      };
      this.receiveKeyWaits.add(abandon);
      worker.addEventListener('message', onMessage);
      const send = keys.send.slice().buffer;
      const receive = [...keys.receive].map(([peer, k]) => ({ peer, key: k.slice().buffer }));
      worker.postMessage({ type: 'rollGroupKeys', rollId, keyId: keys.keyId, send, receive }, [
        send,
        ...receive.map((r) => r.key),
      ]);
    });
    // The call ended while the worker took them: `abandon` zeroed them, nothing is held.
    if (signal.aborted || this.groupKeys !== base) return;
    this.groupKeys = keys;
    base.send.fill(0);
    for (const k of base.receive.values()) k.fill(0);
    if (this.sendHeld) {
      this.sendHeld = false;
      // Only a FAILED roll was said at ERROR and toasted: only that one owes a resolution line.
      if (this.sendHeldReported)
        appendLog('[Call] the call keys follow the group again - sending resumes');
      this.sendHeldReported = false;
      this.flushHoldRepeats();
    }
    void keyFingerprint(keys.send).then(
      (send) =>
        appendLog(
          `[Call] call keys rolled (epoch=${keys.epoch} key_id=${keys.keyId} send_fp=${send}, sha256)`
        ),
      (e: unknown) => appendLog(`[Call] call keys rolled (fingerprint failed: ${String(e)})`)
    );
    // A leg that waited for its participant's key now finds it in the new set.
    for (const w of this.rollWaits) {
      this.rollWaits.delete(w);
      w.resolve();
    }
  }

  /**
   * The receive key of the participant `user` is in the worker before its leg makes a transform
   * (WP-GC2). A member keyed at setup resolves at once; one who joined the conversation since is
   * derived now and handed over (`addReceiveKey`), and the leg waits for the worker's
   * `peerKeyReady`. A cleanup during the wait settles it (`receiveKeyWaits`), so it never lands in
   * the next call.
   */
  private ensureReceiveKey(user: string): Promise<void> {
    const keys = this.groupKeys;
    if (!keys) return Promise.reject(new CallE2eSetupError('a group leg without group keys'));
    if (keys.receive.has(user)) return Promise.resolve();
    const groupId = this.currentGroupId;
    const callId = this.currentCallId;
    const worker = this.encryptionWorker;
    if (!groupId || !callId || !worker) {
      return Promise.reject(new CallE2eSetupError('a group leg outside a keyed call'));
    }
    appendLog(
      `[Call] [leg ${user.slice(0, 8)}] keying a participant who joined the conversation after the call was keyed`
    );
    return deriveSenderKeyAt(
      (g, label, context, length) => this.mlsService.exportSecretAtEpoch(g, label, context, length),
      groupId,
      callId,
      user
    ).then(
      ({ key, epoch }) =>
        new Promise<void>((resolve, reject) => {
          if (this.encryptionWorker !== worker || this.groupKeys === null) {
            key.fill(0);
            reject(new CallSetupAbandonedError('keying a participant'));
            return;
          }
          if (this.groupKeys !== keys || epoch !== keys.epoch) {
            // The group moved on from the epoch of the keys the worker holds: this key is of
            // another generation than the one its frames are sealed under. The rollover (done, or
            // coming: its watcher saw the same commit) derives every member's key, this one included.
            key.fill(0);
            const again = () => this.ensureReceiveKey(user).then(resolve, reject);
            if (this.groupKeys !== keys) again();
            else this.rollWaits.add({ resolve: again, reject });
            return;
          }
          // The key joins `keys.receive` only when the worker took it (`peerKeyReady`): a key it
          // refused as stale must never be recorded, `keys` being the set a rollover zeroes.
          const settle = () => {
            worker.removeEventListener('message', onMessage);
            this.receiveKeyWaits.delete(abandon);
          };
          const abandon = () => {
            settle();
            reject(new CallSetupAbandonedError('waiting for the worker to take a participant key'));
          };
          const onMessage = (
            event: MessageEvent<{ type: string; peer?: string; detail?: string }>
          ) => {
            if (event.data?.peer !== user) return;
            if (event.data.type === 'peerKeyReady') {
              settle();
              if (this.groupKeys === keys) keys.receive.set(user, key);
              else key.fill(0);
              resolve();
            } else if (event.data.type === 'staleKeyId') {
              // TYPED by the worker: this key is of a generation a rollover replaced (or is
              // replacing). Not a failure - the leg joins the roll waiters and derives again.
              settle();
              key.fill(0);
              appendLog(
                `[Call] [leg ${user.slice(0, 8)}] its key was derived for a replaced generation - waiting for the rollover`
              );
              const again = () => this.ensureReceiveKey(user).then(resolve, reject);
              if (this.groupKeys !== keys) again();
              else this.rollWaits.add({ resolve: again, reject });
            } else if (event.data.type === 'keyError') {
              settle();
              reject(new CallE2eSetupError(event.data.detail ?? 'participant key import failed'));
            }
          };
          this.receiveKeyWaits.add(abandon);
          worker.addEventListener('message', onMessage);
          const raw = key.slice().buffer;
          worker.postMessage({ type: 'addReceiveKey', peer: user, key: raw, keyId: keys.keyId }, [
            raw,
          ]);
        })
    );
  }

  private getOrCreateEncryptionWorker(): Worker {
    if (!this.encryptionWorker) {
      const worker = new EncryptionWorker();
      this.encryptionWorker = worker;
      worker.onmessage = (
        event: MessageEvent<{ type: string; detail?: string; count?: number; mediaKind?: string }>
      ) => {
        const { type, detail, count, mediaKind } = event.data ?? {};
        if (type === 'decryptError') {
          appendLog(
            `[Call] E2E decrypt failed (${mediaKind ?? '?'}, ${count ?? '?'}): ${detail ?? 'unknown'}`
          );
        } else if (type === 'keyError') {
          appendLog(`[Call] E2E worker key error: ${detail ?? 'unknown'}`);
        } else if (type === 'droppedNoKey') {
          const d = event.data as unknown as { side?: string; peer?: string };
          appendLog(
            `[Call] E2E frames dropped (no key in worker, ${count ?? '?'}; ${d.side ?? '?'}${d.peer ? ` of ${d.peer}` : ''})`
          );
        } else if (type === 'unknownKeyId') {
          const d = event.data as unknown as {
            peer?: string;
            keyId?: number;
            held?: Array<number | null>;
          };
          appendLog(
            `[Call] WARN E2E frame refused (${mediaKind ?? '?'}, ${count ?? '?'} so far): participant ${d.peer ?? '?'} sealed it under key id ${d.keyId ?? '?'}, this device holds ${(d.held ?? []).filter((id) => id !== null).join(' and ') || 'none'} - a commit not yet applied here, or a build that does not carry key ids`
          );
        } else if (type === 'peerNeverSwitched') {
          const d = event.data as unknown as {
            peer?: string;
            abandonedKeyId?: number;
            newKeyId?: number;
          };
          appendLog(
            `[Call] WARN participant ${d.peer ?? '?'} never sent under the key id of the previous rollover - its key id ${d.abandonedKeyId ?? '?'} is dropped at the roll to ${d.newKeyId ?? '?'} (it did not switch: no commit received there, or its media is not reaching us)`
          );
        } else if (type === 'sendHeld') {
          appendLog('[Call] E2E worker withdrew its send key - outgoing frames are dropped');
        } else if (type === 'previousKeyRetired') {
          const d = event.data as unknown as { peer?: string; keyId?: number };
          appendLog(
            `[Call] E2E participant ${d.peer ?? '?'} sends under key id ${d.keyId ?? '?'} - its previous key is dropped`
          );
        } else if (type === 'warn') {
          appendLog(`[Call] E2E worker: ${detail ?? 'warn'}`);
        } else if (type === 'encryptOk') {
          appendLog(`[Call] E2E encrypting ${mediaKind ?? '?'} (${count} frame(s))`);
        } else if (type === 'decryptOk') {
          appendLog(`[Call] E2E decrypting ${mediaKind ?? '?'} (${count} frame(s))`);
        } else if (type === 'undecryptable') {
          const d = event.data as unknown as { epoch: number; failures: number };
          this.onUndecryptable(worker, d.epoch, mediaKind ?? '?', d.failures);
        } else if (type === 'transformError') {
          appendLog(
            `[Call] ERROR E2E transform threw (${count ?? '?'} so far): ${detail ?? 'unknown'}`
          );
        } else if (type === 'inPath') {
          const d = event.data as unknown as { side: string; epoch: number; mediaKind: string };
          this.noteE2eEvidence(worker, d.side, d.epoch, d.mediaKind);
        } else if (type === 'videoCodecUnexpected') {
          // Once per call: the worker keeps counting, and the report line carries the count.
          if (!this.videoCodecUnexpectedLogged) {
            this.videoCodecUnexpectedLogged = true;
            const d = event.data as unknown as { mimeType?: string; transformCodec?: string };
            appendLog(
              `[Call] ERROR E2E: video frames not framed as VP8 crossed the transform (frame codec ${d.mimeType ?? '?'}, transform codec ${d.transformCodec ?? '-'}) - encrypted whole, they cannot decode (${count ?? '?'} so far)`
            );
          }
        } else if (type === 'videoKeyframeIn') {
          appendLog(`[Call] remote video keyframe received (#${count})`);
        } else if (type === 'opusInvalid') {
          // The side that first shows a non-Opus payload is the side that corrupted it: a sender
          // line means this device's ENGINE handed the transform something else; a receiver line
          // with no sender line on the other device means it arrived that way.
          const { side, length, toc, payloadType } = event.data as unknown as {
            side: string;
            length: number;
            toc: number;
            payloadType: number;
          };
          appendLog(
            `[Call] ERROR E2E ${side}: audio payload is not an Opus packet (${count ?? '?'} so far; len=${length} toc=0x${toc.toString(16)} pt=${payloadType})`
          );
        } else if (type === 'transformer') {
          // ONE line per transformer: the app attaches one per sender and one per receiver, so a
          // second `sender` count for the same kind is a double attach; the codec is what the
          // engine actually feeds the transform.
          const d = event.data as unknown as Record<string, unknown>;
          appendLog(
            `[Call] E2E ${String(d.side)} transformer #${String(d.id)} (${String(d.count)} ${String(d.side)} in this worker): first frame ${String(d.mediaKind)} mime=${String(d.mimeType)} pt=${String(d.payloadType)}${d.mediaKind === 'video' ? ` transform-codec=${String(d.transformCodec ?? '-')}` : ''}`
          );
        } else if (type === 'senderAudioShape') {
          // Posted once after 50 frames, and again only while an anomaly counter is non-zero:
          // `own-iv` is this device's OWN output handed back (a double pass), `repeated-ts` one
          // frame handed over twice, `not-opus` the engine feeding something else.
          const d = event.data as unknown as Record<string, number | string>;
          const anomalous = Number(d.notOpus) + Number(d.repeatedTs) + Number(d.ownIv) > 0;
          appendLog(
            `[Call] ${anomalous ? 'ERROR ' : ''}E2E sender audio #${d.id}: ${d.frames} frame(s), not-opus=${d.notOpus} repeated-ts=${d.repeatedTs} own-iv=${d.ownIv} len=${d.lenMin}..${d.lenMax} avg=${d.lenAvg} toc=${d.tocClass} (${d.tocShare}%)`
          );
        } else if (type === 'doubleEncrypted') {
          appendLog(
            `[Call] ERROR E2E receiver: audio frames decrypt TWICE - the other device encrypts each frame two times (${count ?? '?'} so far)`
          );
        }
      };
    }
    return this.encryptionWorker;
  }

  /**
   * One side of the E2E evidence: a transform of THIS call's worker and THIS peer connection
   * (`epoch`) encrypted (`sender`) or decrypted (`receiver`) its first frame. Both seen =
   * `e2eProven`, the only thing the screen's encryption claim reads. A late message from a previous
   * call's worker, or from a peer connection since rebuilt, is logged and lends nothing.
   */
  private noteE2eEvidence(worker: Worker, side: string, epoch: number, mediaKind: string): void {
    const relay = this.relay;
    if (relay && relay.epoch === epoch && this.encryptionWorker === worker) {
      // The relay's ONE connection is its own leg of evidence: proven when both sides were seen.
      if (side === 'sender' || side === 'receiver') {
        if (relay.noteEvidence(side) && this.syncE2eProven()) this.onE2eFirstProof();
      }
      return;
    }
    const leg = this.legOfEpoch(epoch);
    if (this.encryptionWorker !== worker || !leg) {
      appendLog(
        `[Call] E2E ${side} evidence (${mediaKind}) from a stale transform (epoch ${epoch}, current ${this.transformEpoch}) - ignored`
      );
      return;
    }
    if (side === 'sender') leg.e2eSenderSeen = true;
    else if (side === 'receiver') leg.e2eReceiverSeen = true;
    if (leg.e2eClaimWithdrawn) {
      appendLog(
        `[Call]${leg.tag} E2E ${side} evidence (${mediaKind}) noted - the claim stays withdrawn until a path check concludes`
      );
      return;
    }
    this.claimE2eIfProven(leg);
  }

  /** The leg whose CURRENT peer connection carries the transforms of `epoch`, if any. */
  private legOfEpoch(epoch: number): CallLeg | null {
    for (const leg of this.legs.values()) if (leg.pc && leg.epoch === epoch) return leg;
    return null;
  }

  /**
   * A receiver transform failed `DECRYPT_MISMATCH_FAILURES` frames and decrypted none (worker
   * `undecryptable`, F5 of #1997's review). When NO receiver of this peer connection has decrypted
   * anything, the two ends hold different keys - different MLS epochs, or a build on the other side
   * that derives them differently - and the call "connects" in silence: said in the log at ERROR and
   * shown to the user, once per call. When another receiver DID decrypt, the keys agree and this one
   * receiver's frames are broken another way: logged at ERROR, no notice. Decided by COUNTS the
   * worker kept, never by a timer.
   */
  private onUndecryptable(
    worker: Worker,
    epoch: number,
    mediaKind: string,
    failures: number
  ): void {
    const relay = this.relay;
    const leg = this.legOfEpoch(epoch);
    const relayReceiverSeen =
      relay && relay.epoch === epoch && this.encryptionWorker === worker
        ? relay.receiverProven
        : null;
    if (this.encryptionWorker !== worker || (!leg && relayReceiverSeen === null)) {
      appendLog(
        `[Call] E2E undecryptable ${mediaKind} receiver of a stale transform (epoch ${epoch}, current ${this.transformEpoch}) - ignored`
      );
      return;
    }
    if (leg ? leg.e2eReceiverSeen : relayReceiverSeen) {
      appendLog(
        `[Call] ERROR E2E ${mediaKind} receiver: ${failures} frame(s) failed and none decrypted, while another receiver of this call decrypts - not a key mismatch`
      );
      return;
    }
    appendLog(
      `[Call] ERROR E2E key mismatch - ${failures} ${mediaKind} frame(s) failed and none decrypted: the two ends hold different keys (compare this device's send_fp/recv_fp with the other's)`
    );
    if (this.keyMismatchShown) return;
    this.keyMismatchShown = true;
    showToast(m.call_e2e_key_mismatch(), 'error');
  }

  /**
   * Marks `leg` proven when both its sides were seen and nothing withdrew it, then re-derives the
   * screen's claim ({@link syncE2eProven}).
   */
  private claimE2eIfProven(leg: CallLeg): void {
    if (!leg.e2eSenderSeen || !leg.e2eReceiverSeen || leg.e2eClaimWithdrawn) return;
    if (leg.e2eProven) return;
    leg.e2eProven = true;
    if (!this.syncE2eProven()) return;
    this.onE2eFirstProof();
  }

  /** The claim turned on in this call: `connect_ms` closes, and the log says so. */
  private onE2eFirstProof(): void {
    // connect_ms: the answer to the FIRST proof of the call (a claim withdrawn and earned again is
    // not a second connect).
    if (this.connectMs === null && this.answeredAt !== null) {
      this.connectMs = performance.now() - this.answeredAt;
    }
    appendLog(
      `[Call] E2E proven: this device encrypted a frame and decrypted one from ${this.groupCall ? 'every participant' : 'the peer'} (connect_ms=${this.connectMs === null ? '-' : Math.round(this.connectMs)})${this.sinceNativeTap()}`
    );
  }

  /**
   * The screen's claim, derived from the legs: TRUE only when at least one leg carries a negotiating
   * peer connection and EVERY such leg is proven - one participant in clear would make the badge a
   * lie for the whole call. Answers whether the claim turned on in this call.
   */
  private syncE2eProven(): boolean {
    let any = false;
    let all = true;
    if (this.relay) {
      any = true;
      all = this.relay.proven;
    }
    for (const leg of this.legs.values()) {
      if (!leg.pc || leg.awaitingPeer) continue;
      any = true;
      all &&= leg.e2eProven;
    }
    const next = any && all;
    const was = get(this.e2eProven);
    if (next !== was) this.e2eProven.set(next);
    return next && !was;
  }

  /**
   * Takes the screen's claim back until an answered, conclusive path check returns it: a worker
   * that cannot be asked, or media never judged, cannot be verified, whatever was proven before.
   */
  private withdrawE2eClaim(leg: CallLeg, why: string, reason: string): void {
    leg.e2eClaimWithdrawn = true;
    if (!leg.e2eProven) return;
    leg.e2eProven = false;
    appendLog(`[Call]${leg.tag} WARN E2E claim withdrawn (${why}): ${reason}`);
    this.syncE2eProven();
  }

  /**
   * An event that STARTS media - signalling back to `stable`, a remote track or the camera
   * unmuting - after a check that could not judge everything: a fresh re-check budget, one check
   * `E2E_REPORT_DELAY_MS` later. Nothing when the last check concluded.
   */
  private recheckE2eOnMediaStart(why: string, only?: CallLeg): void {
    for (const leg of only ? [only] : this.legs.values()) {
      const pc = leg.pc;
      if (!pc || !leg.e2ePathInconclusive) continue;
      leg.e2eRechecks = 0;
      this.scheduleE2ePathCheck(leg, pc, why);
    }
  }

  /**
   * Forgets this call's media keys, ZEROING their bytes first: a key outlives its call only in the
   * worker, which is terminated at cleanup. The copies posted to the worker were transferred.
   */
  private dropCallKeys(): void {
    if (this.groupKeys) {
      this.groupKeys.send.fill(0);
      for (const k of this.groupKeys.receive.values()) k.fill(0);
      this.groupKeys = null;
    }
    if (!this.callKeys) return;
    this.callKeys.send.fill(0);
    this.callKeys.receive.fill(0);
    this.callKeys = null;
  }

  /**
   * Pushes this call's two media keys into the encryption worker and waits until applied. A
   * `cleanup` during the wait SETTLES it (`abandonWorkerKeyWait`): its timer is cleared, so it can
   * never fire into the NEXT call, and the wait rejects with `CallSetupAbandonedError`.
   */
  private ensureWorkerKeyReady(): Promise<void> {
    if (!this.callKeys && !this.groupKeys) return Promise.resolve();
    if (this.workerKeyReady) return this.workerKeyReady;

    const worker = this.getOrCreateEncryptionWorker();
    const ready: Promise<void> = new Promise<void>((resolve, reject) => {
      /** Ends this wait: its timer, its listener, and its memo - only if the memo is still its own. */
      const settle = (forget: boolean) => {
        window.clearTimeout(timeout);
        worker.removeEventListener('message', onReady);
        if (forget && this.workerKeyReady === ready) this.workerKeyReady = null;
        if (this.abandonWorkerKeyWait === abandon) this.abandonWorkerKeyWait = null;
      };
      const timeout = window.setTimeout(() => {
        settle(true);
        reject(new Error('encryption worker key timeout'));
      }, 3_000);
      const abandon = () => {
        settle(true);
        appendLog('[Call] the call ended while the worker took its keys - the wait is settled');
        reject(new CallSetupAbandonedError('waiting for the worker to take the keys'));
      };
      const onReady = (event: MessageEvent<{ type: string; detail?: string }>) => {
        if (event.data?.type === 'keyReady') {
          settle(false);
          // Only if this is still the call's worker: a call ended meanwhile cleared it.
          if (this.encryptionWorker === worker) this.workerKeyApplied = true;
          resolve();
        } else if (event.data?.type === 'keyError') {
          settle(true);
          reject(new Error(event.data.detail ?? 'worker key import failed'));
        }
      };
      this.abandonWorkerKeyWait = abandon;
      worker.addEventListener('message', onReady);
      const keys = this.callKeys;
      const group = this.groupKeys;
      if (group) {
        // A group call: one send key and one receive key per participant, in ONE message.
        const send = group.send.slice().buffer;
        const receive = [...group.receive].map(([peer, k]) => ({ peer, key: k.slice().buffer }));
        worker.postMessage({ type: 'setGroupKeys', keyId: group.keyId, send, receive }, [
          send,
          ...receive.map((r) => r.key),
        ]);
        // A worker keyed again while a rollover is owed must not seal under these old keys: the hold
        // is queued right behind the keys, in the worker's own order, never after `keyReady`.
        if (this.sendHeld) worker.postMessage({ type: 'holdSend' });
        return;
      }
      if (!keys) {
        settle(true);
        reject(new Error('no call keys'));
        return;
      }
      // Copies, transferred: the worker owns its bytes, and these copies leave this thread.
      const send = keys.send.slice().buffer;
      const receive = keys.receive.slice().buffer;
      worker.postMessage({ type: 'setKeys', send, receive }, [send, receive]);
    });
    this.workerKeyReady = ready;
    return ready;
  }

  /**
   * The keyed worker a transform is attached to, or a THROW: a call is refused, never sent in clear
   * (`CallE2eUnsupportedError` already refused an engine without the API). SYNCHRONOUS on purpose -
   * see `attachSenderTransform`.
   */
  private keyedWorker(side: 'sender' | 'receiver', mediaKind: string): Worker {
    if ((!this.callKeys && !this.groupKeys) || !this.encryptionWorker || !this.workerKeyApplied) {
      throw new CallE2eSetupError(`${side} (${mediaKind}): the worker holds no call key`);
    }
    return this.encryptionWorker;
  }

  /**
   * A transform's options: its side, its track's kind - authenticated in every frame, so the worker
   * is TOLD it rather than reading it off a frame - and the peer connection it belongs to
   * (`transformEpoch`). THROWS for a kind that is neither audio nor video: such a transform could
   * not authenticate a frame, so it is never made. A video transform also carries the codec its
   * transceiver is HELD to (`videoCodec`, from `holdVideoToVp8`), which the worker frames on: the
   * engine's frame metadata names no codec on WebKit (`utils/callVideoFrame.ts`, `framesAsVp8`).
   */
  private transformOptions(
    leg: CallTransformScope,
    side: 'sender' | 'receiver',
    trackKind: string,
    videoCodec: string | undefined
  ): CallTransformOptions {
    const kind = callMediaKind(trackKind);
    if (!kind) throw new CallE2eSetupError(`${side} (${trackKind}): not an audio or video track`);
    const options: CallTransformOptions = { side, kind, epoch: leg.epoch };
    if (kind === 'video' && videoCodec) options.videoCodec = videoCodec;
    // A group call's receiver opens ITS participant's frames (WP-GC2); a sender names nobody.
    const peer = side === 'receiver' ? leg.receivePeer : undefined;
    if (peer) options.peer = peer;
    return options;
  }

  /**
   * Holds a VIDEO transceiver to VP8 (`preferVp8`) BEFORE its transforms are made, and answers the
   * codec it now carries - the fact the transforms are told (`transformOptions`). `undefined` for an
   * audio transceiver, and for a video one the engine would not hold (`preferVp8` said why at
   * ERROR): its transforms then fail closed and frame whole, and the caller refuses to send on it.
   * SYNCHRONOUS, so it fits in the task that created the transceiver (`attachSenderTransform`).
   */
  private holdVideoToVp8(transceiver: RTCRtpTransceiver, trackKind: string): string | undefined {
    if (trackKind !== 'video') return undefined;
    return preferVp8(transceiver, appendLog) ? CALL_VIDEO_MIME_TYPE : undefined;
  }

  /**
   * Attaches the E2E encrypt transform to a sender, in the SAME task as the `addTrack` that created
   * it: SYNCHRONOUS, it awaits nothing. Chromium short-circuits a sender whose transform is assigned
   * one task late, for good, and then sends clear media while the transform sits unfed
   * (CALL-E2E-BYPASS-MI9T, 2026-10-20). THROWS when the worker holds no key.
   */
  private attachSenderTransform(
    leg: CallTransformScope,
    sender: RTCRtpSender,
    mediaKind: string,
    videoCodec: string | undefined,
    how = 'attached'
  ): void {
    if (sender.transform) return;
    sender.transform = new RTCRtpScriptTransform(
      this.keyedWorker('sender', mediaKind),
      this.transformOptions(leg, 'sender', mediaKind, videoCodec)
    );
    if (mediaKind === 'video') this.videoTransformCodecs.set(sender, videoCodec);
    appendLog(
      `[Call]${leg.tag} E2E sender transform ${how} (${describeTransformMedia(mediaKind, videoCodec)})`
    );
  }

  /** Attaches the E2E decrypt transform to a receiver: synchronous and throwing, like the sender. */
  private attachReceiverTransform(
    leg: CallTransformScope,
    receiver: RTCRtpReceiver,
    mediaKind: string,
    videoCodec: string | undefined
  ): void {
    if (receiver.transform) return;
    receiver.transform = new RTCRtpScriptTransform(
      this.keyedWorker('receiver', mediaKind),
      this.transformOptions(leg, 'receiver', mediaKind, videoCodec)
    );
    if (mediaKind === 'video') this.videoTransformCodecs.set(receiver, videoCodec);
    appendLog(
      `[Call]${leg.tag} E2E receiver transform attached (${describeTransformMedia(mediaKind, videoCodec)})`
    );
  }

  /**
   * Once negotiation settles (`stable`), compares the codec each VIDEO sender and receiver of `pc`
   * NEGOTIATED (`getParameters().codecs`) with the codec its transform was told
   * (`videoTransformCodecs`), and reports the first mismatch of the call ONCE, at ERROR, in the E2E
   * lines (`negotiatedCodecMismatch`). WHY: WebKit's frame metadata names no codec, so the worker's
   * own "the frame names another codec" check can never fire there - an engine that ignored
   * `setCodecPreferences` would carry H.264 framed as VP8 with nothing saying so. A REPORT only:
   * nothing about the framing changes.
   */
  private reportNegotiatedVideoCodecs(pc: RTCPeerConnection): void {
    if (this.negotiatedCodecMismatchLogged) return;
    for (const t of pc.getTransceivers()) {
      const sides: ['sender' | 'receiver', RTCRtpSender | RTCRtpReceiver][] = [
        ['sender', t.sender],
        ['receiver', t.receiver],
      ];
      for (const [side, end] of sides) {
        if (!this.videoTransformCodecs.has(end)) continue;
        let negotiated: string | undefined;
        try {
          negotiated = negotiatedMediaCodec(end.getParameters().codecs);
        } catch (e) {
          appendLog(
            `[Call] WARN video ${side} parameters unreadable after negotiation: ${String(e)}`
          );
          continue;
        }
        const mismatch = negotiatedCodecMismatch(this.videoTransformCodecs.get(end), negotiated);
        if (!mismatch) continue;
        this.negotiatedCodecMismatchLogged = true;
        appendLog(
          `[Call] ERROR E2E report: the video ${side} (mid ${t.mid ?? '-'}) ${mismatch} - its frames cannot decode`
        );
        return;
      }
    }
  }

  /**
   * The camera goes OFF while the app is in the background and comes back ON when it returns -
   * through the SAME `cameraOff` / `cameraOn` as the button, never `track.enabled = false` (which
   * keeps the capture open and sends black frames the peer cannot tell from a camera). The peer
   * sees the avatar meanwhile; the audio goes on. A phone's OS stops a hidden page's capture
   * anyway, so this is what the peer would get - said instead of frozen.
   *
   * **Both signals, through `onAppScreenChange`**: `visibilitychange` on web, desktop and iOS, and
   * `canari:foreground` on Android, whose WebView reports `visible` in the background and fires no
   * visibility event at all (MainActivity.kt, `utils/appForeground.ts`). Listening to the first
   * alone left an Android camera to the OS, which ended it as `ended by the system` with no resume.
   */
  private installBackgroundHandler() {
    if (this.backgroundUnsubscribe) return;
    this.backgroundUnsubscribe = onAppScreenChange((onScreen) => {
      if (!this.localStream) return;
      if (!onScreen) {
        // Only a camera HEADED ON is paused: one the user turned off (an off in flight, or an off
        // queued behind an opening camera) must never come back at the return.
        if (!this.cameraHeadedOn()) return;
        this.videoPausedByBackground = true;
        appendLog('[Call] backgrounded - camera off until the app returns (audio continues)');
        void this.cameraOff('app in the background');
        return;
      }
      if (!this.videoPausedByBackground) return;
      if (this.cameraBusy && this.cameraOpTarget === 'on' && this.offPending) {
        // The pause's own off is still queued behind a camera that is opening - on Android, the
        // permission dialog itself pauses the activity. Cancel it: the opening camera is the answer.
        this.offPending = false;
        this.videoPausedByBackground = false;
        appendLog('[Call] foregrounded - the queued background off is cancelled, the camera opens');
        return;
      }
      if (this.cameraBusy && this.cameraOpTarget === 'off') {
        // The pause's off is still running: its end turns the camera on again (`cameraOff`).
        appendLog('[Call] foregrounded - camera on again once the running off ends');
        return;
      }
      this.videoPausedByBackground = false;
      appendLog('[Call] foregrounded - camera on again');
      void this.cameraOn();
    });
  }

  /** Where the camera is going: the running operation's target unless an off is queued, else its state. */
  private cameraHeadedOn(): boolean {
    return this.cameraBusy
      ? this.cameraOpTarget === 'on' && !this.offPending
      : !get(this.isVideoOff);
  }

  private removeBackgroundHandler() {
    this.backgroundUnsubscribe?.();
    this.backgroundUnsubscribe = null;
    this.videoPausedByBackground = false;
  }

  /**
   * Opens the microphone - REQUIRED: no call without it - and, for a video call, the camera
   * (`cameraOn`). A camera that cannot open (refused, busy, absent, no VP8) does not refuse the
   * call: it is said on screen (`call_camera_unavailable`) and logged, and the call goes on with
   * the camera off, which the user can retry from the call screen.
   */
  private async setupMedia(video: boolean, seq: number) {
    // The microphone is held from before the ask: an ANSWER opens it while the phase is still
    // `incoming`, whose session type (`ambient`) WebKit would refuse a capture under.
    const stream = await captureUserMedia(
      navigator.mediaDevices,
      { audio: buildCallAudioConstraints(), video: false },
      'call'
    );
    try {
      this.assertSetupLive(seq, 'after the microphone prompt');
    } catch (e) {
      // Granted after the call ended: the microphone belongs to nobody, so it is released now.
      stream.getTracks().forEach((t) => t.stop());
      throw e;
    }
    this.callHasVideo = video;
    this.localStream = stream;
    logCallAudioTrackSettings(this.localStream, appendLog);
    this.localStreamStore.set(this.localStream);
    this.isMuted.set(false);
    // A new capture starts free of any focus hold: a hold belongs to the call it was taken in.
    this.focusLostSince = null;
    this.audioFocusHeld.set(false);
    this.isVideoOff.set(true);
    const mic = this.localStream.getAudioTracks()[0];
    if (mic) {
      this.watchSystemMicrophone(mic);
      this.startNoiseSuppression(mic);
    }
    if (video) {
      // `cameraOn` stops a capture that resolves after its call (`sameCameraCall`).
      await this.cameraOn();
      this.assertSetupLive(seq, 'after the camera');
    }
  }

  /**
   * THE OS TAKING THE MICROPHONE, told to both ends. A capture track goes `muted` when the system
   * stops feeding it - on the iPhone at every lock or trip to the background (CALL-IOS-MIC-HIDDEN,
   * measured 2026-10-20: the process and its WebRTC stack kept running, only the capture stopped) -
   * and that is not the user's mute: nothing on this screen set it. The partner is told over the
   * relay (`MicSuspended`), because only THIS side knows why the voice stopped; on the partner's
   * side silence, a lost path and a quiet room look the same. On the way back the user is told how
   * long they could not be heard, since the screen was not visible while it lasted.
   */
  private watchSystemMicrophone(mic: MediaStreamTrack): void {
    this.micWatchCleanup?.();
    const onMute = () => {
      if (this.micSuspendedSince !== null) return;
      const wasHeld = this.micHeldBySystem();
      this.micSuspendedSince = performance.now();
      appendLog(
        `[Call] WARN the system took the microphone (track muted, page ${typeof document !== 'undefined' && document.hidden ? 'hidden' : 'visible'}) - telling the other party`
      );
      this.markMicHeld(wasHeld);
    };
    const onUnmute = () => {
      if (this.micSuspendedSince === null) return;
      const seconds = Math.max(1, Math.round((performance.now() - this.micSuspendedSince) / 1000));
      this.micSuspendedSince = null;
      appendLog(`[Call] the system gave the microphone back after ${seconds} s`);
      this.markMicFreedIfNothingHolds(seconds);
    };
    const onEnded = () => appendLog('[Call] WARN the microphone track ended');
    mic.addEventListener('mute', onMute);
    mic.addEventListener('unmute', onUnmute);
    mic.addEventListener('ended', onEnded);
    this.micWatchCleanup = () => {
      mic.removeEventListener('mute', onMute);
      mic.removeEventListener('unmute', onUnmute);
      mic.removeEventListener('ended', onEnded);
    };
    // A track can be handed over already muted (the app was hidden while the call was set up).
    if (mic.muted) onMute();
  }

  /**
   * Whether anything outside the member's own mute holds the microphone: the OS (the capture track
   * is `muted`) or Android's audio focus (another app's sound took it). Either one keeps
   * {@link localMicSuspended} and the partner's word `true`; only the last to let go clears them.
   */
  private micHeldBySystem(): boolean {
    return this.micSuspendedSince !== null || this.focusLostSince !== null;
  }

  /** A source started holding the microphone: shown here, and said to the partner if none held it. */
  private markMicHeld(wasHeld: boolean): void {
    this.localMicSuspended.set(true);
    if (!wasHeld) this.sendMicState(true);
  }

  /**
   * A source let the microphone go after `seconds`: the member is told how long they could not be
   * heard, and the screen and the partner learn it is free only if the OTHER source does not hold it.
   */
  private markMicFreedIfNothingHolds(seconds: number): void {
    if (!this.micHeldBySystem()) {
      this.localMicSuspended.set(false);
      this.sendMicState(false);
    }
    showToast(m.call_mic_was_suspended({ seconds }), 'error');
  }

  /**
   * ANDROID'S AUDIO FOCUS, told by the ongoing-call service (`androidCallService.ts`, `focus`). A loss
   * (`lost`) - a cellular call ringing in, a video started in another app - HOLDS the microphone
   * (every audio track disabled, whatever the member's mute) and says so to the member and the
   * partner, through the same state the OS's own hold uses. `gained` (the platform's GAIN after a
   * transient loss, or an ask granted) and `released` (the service is gone, so nothing native can
   * end the hold) give the member's OWN mute state back - muted before stays muted. `refused` (an ask
   * the platform refused: a phone call still holds the focus) keeps the hold and tells the member
   * why. The call is never hung up here: only the member ends it (D056, decided by the lead on
   * 2026-11-12, owner's delegation).
   *
   * A state with NO LIVE CALL (no capture, or the call already ended - its summary still shows) is
   * ignored: a late event of a call that is over must never carry a hold into the next one.
   */
  public onAudioFocus(state: CallFocusState): void {
    const callState = get(this.callState);
    if (!this.localStream || callState === 'ended' || callState === 'idle') {
      appendLog(`[Call] audio focus ${state} with no live call (state=${callState}) - ignored`);
      return;
    }
    if (state === 'lost') {
      if (this.focusLostSince !== null) {
        appendLog('[Call] audio focus lost again while already held - nothing changes');
        return;
      }
      const wasHeld = this.micHeldBySystem();
      this.focusLostSince = performance.now();
      this.audioFocusHeld.set(true);
      this.applyMicEnabled();
      appendLog(
        '[Call] WARN another app took the audio focus - the microphone is held, telling the other party'
      );
      this.markMicHeld(wasHeld);
      return;
    }
    if (this.focusLostSince === null) {
      appendLog(`[Call] audio focus ${state} with no hold in place - nothing changes`);
      return;
    }
    if (state === 'refused') {
      appendLog('[Call] audio focus asked again and refused - the microphone stays held');
      showToast(m.call_focus_still_taken(), 'error');
      return;
    }
    const seconds = Math.max(1, Math.round((performance.now() - this.focusLostSince) / 1000));
    this.focusLostSince = null;
    this.audioFocusHeld.set(false);
    this.applyMicEnabled();
    appendLog(
      `[Call] audio focus hold ended (${state}) after ${seconds} s - the microphone follows the member's own mute (muted=${get(this.isMuted)})`
    );
    this.markMicFreedIfNothingHolds(seconds);
  }

  /**
   * Who asks Android for the audio focus again (the call surface's ongoing-call session, D056);
   * `null` when no session runs. Set by the call surface for its call's life.
   */
  public setAudioFocusAsker(ask: ((why: string) => void) | null): void {
    this.audioFocusAsker = ask;
  }

  /** Asks the focus again while it is held for a loss - the only way back from a permanent `LOSS`. */
  private askAudioFocus(why: string): void {
    if (this.focusLostSince === null) return;
    if (!this.audioFocusAsker) {
      appendLog(`[Call] WARN audio focus held and no session to ask it again (${why})`);
      return;
    }
    this.audioFocusAsker(why);
  }

  /**
   * EVERY mute control's tap - the in-app buttons, the ongoing notification, the OS media controls.
   * Each shows the call MUTED while the focus is held ({@link audioFocusHeld}), so a press then means
   * "give me my microphone back": the focus is asked again and the member's own mute is left as it
   * is (flipping it would leave them muted once the focus came back). Otherwise it is the member's
   * toggle.
   */
  public muteButtonTap(): void {
    if (this.focusLostSince !== null && !get(this.isMuted)) {
      this.askAudioFocus('an unmute tap while held');
      return;
    }
    this.toggleMute();
  }

  /** Every capture track carries sound only when the member has not muted AND the focus is held. */
  private applyMicEnabled(): void {
    const enabled = !get(this.isMuted) && this.focusLostSince === null;
    this.localStream?.getAudioTracks().forEach((t) => {
      t.enabled = enabled;
    });
  }

  /** Drops the capture track's listeners and both microphone states: the call is over. */
  private stopWatchingMicrophone(): void {
    this.micWatchCleanup?.();
    this.micWatchCleanup = null;
    this.micSuspendedSince = null;
    this.focusLostSince = null;
    this.audioFocusHeld.set(false);
    this.localMicSuspended.set(false);
    this.peerMicSuspended.set(false);
  }

  /** Sends this device's microphone state to the partner, once the pair exists to receive it. */
  private sendMicState(suspended: boolean): void {
    // Before the pairing there is nobody to tell; `announceMicOnPairing` sends it then.
    if (!this.peerArrived) return;
    // Every leg: in a group call each participant is told, addressed (`to`).
    for (const leg of this.legs.values()) {
      if (leg.arrived) this.sendSignal({ type: 'MicSuspended', suspended }, leg);
    }
  }

  /**
   * The partner's microphone report, on ITS leg: the call-level flag (the 1:1 screen) says whether
   * ANY participant's microphone is held, and a group call's tile says whose.
   */
  private setPeerMicSuspended(leg: CallLeg, suspended: boolean): void {
    leg.peerMicSuspended = suspended;
    let any = false;
    for (const l of this.legs.values()) any ||= l.peerMicSuspended;
    this.peerMicSuspended.set(any);
    this.publishTiles();
  }

  /**
   * A pairing (first, a replaced device, or a resume) starts from what each side KNOWS of itself:
   * the partner's earlier report may be about a device that is gone, or its `false` may have died
   * in a socket that dropped, so it is cleared, and this side re-announces a microphone the system
   * still holds. Both ends receive `PeerReady`, so both rebuild the pair's state the same way.
   */
  private announceMicOnPairing(leg: CallLeg): void {
    this.setPeerMicSuspended(leg, false);
    if (this.micHeldBySystem()) {
      appendLog(
        `[Call]${leg.tag} the system still holds the microphone - telling the other party again`
      );
      this.sendSignal({ type: 'MicSuspended', suspended: true }, leg);
    }
  }

  /**
   * Sends one call signal and returns WHEN it happened: its `sentAt` (this device's act, `sentAt`
   * when the caller took the instant itself) and the server's acceptance of it, absent when the
   * server answered none - logged, since the record is then ordered by its `sentAt` alone.
   */
  private async sendMlsNotification(
    groupId: string,
    appMsgPartial: canari.IAppMessage,
    sentAt: number = Date.now()
  ): Promise<EventTime> {
    const appMsg = {
      messageId: crypto.randomUUID(),
      sentAt,
      ...appMsgPartial,
    };
    const buffer = encodeAppMessage(appMsg);
    // WP-XP-5: ALL call signaling is sent silent - visible ringing on killed devices comes
    // exclusively from the explicit /api/calls/ring fan-out (CallStyle/CallKit), so these
    // protos must never surface as "new message" pushes (they used to, as generic fallbacks).
    // Ephemeral too: signalling is only meaningful while the call is live, so replaying it out of
    // the shared log would ring a device about a call that ended.
    // From whichever tab is in the call: a follower hands its signal to the leader (`frameFromAnyTab`).
    const sent = await sendFrameFromThisTab(this.mlsService, groupId, buffer, {
      delivery: 'transport',
    });
    if (sent.receivedAt === null) {
      console.error(
        `[Call] signal sent in ${groupId.slice(0, 8)}... but the server answered no receive time - its record is ordered by sentAt alone`
      );
    }
    return {
      timestamp: new Date(sentAt),
      ...(sent.receivedAt !== null ? { serverTimestamp: sent.receivedAt } : {}),
    };
  }

  /**
   * Starts this call's noise-suppression switch on the capture `mic` (owner decisions D-B,
   * 2026-10-31, and OFF by default, 2026-11-01): the pipeline is built only once the switch is ON,
   * and the call does NOT wait for it - the sender carries the raw track until the RNNoise
   * pipeline proves it runs, then switches by `replaceTrack` (`CallMicSwitch`). A pipeline that
   * cannot be built is logged at WARN with its cause and counted; the call goes on raw.
   */
  private startNoiseSuppression(mic: MediaStreamTrack): void {
    this.micSwitch?.close();
    const micSwitch = new CallMicSwitch(mic, CALL_NOISE_SUPPRESSION_DEFAULT, appendLog, (view) =>
      this.noiseSuppression.set(view)
    );
    this.micSwitch = micSwitch;
    this.ensureMicPipeline(micSwitch);
  }

  /** The switch's one build, from this call's capture, when (and only when) it is ON. */
  private ensureMicPipeline(micSwitch: CallMicSwitch): void {
    micSwitch.ensurePipeline((signal) =>
      buildCallMicPipeline(micSwitch.raw, callMicPipelineDeps(appendLog), signal)
    );
  }

  /**
   * The call screen's noise-suppression switch, for THIS call: OFF sends the raw capture (music),
   * ON the RNNoise output - on the same sender, no renegotiation, the E2E transform untouched.
   */
  public toggleNoiseSuppression(): void {
    const micSwitch = this.micSwitch;
    if (!micSwitch) {
      appendLog('[Call] noise suppression switch tapped with no microphone open - ignored');
      return;
    }
    micSwitch.setEnabled(!micSwitch.isEnabled());
    // The first ON of the call builds the pipeline - inside the tap, so the engine lets its
    // AudioContext run.
    this.ensureMicPipeline(micSwitch);
  }

  /**
   * Toggles the member's own microphone mute; a control's tap goes through {@link muteButtonTap}.
   * While the audio focus is held the tracks stay disabled whatever the mute says, and a toggle then
   * (a member who had muted, unmuting) ASKS the focus again: a grant ends the hold and the microphone
   * follows the mute; a refusal keeps it and says why.
   */
  public toggleMute() {
    this.isMuted.set(!get(this.isMuted));
    this.applyMicEnabled();
    // A tap while held is how the member gets back from a permanent loss, which no GAIN follows.
    this.askAudioFocus(get(this.isMuted) ? 'a mute tap' : 'an unmute tap');
  }

  /**
   * The camera button: OFF stops the capture (the camera light goes out), empties the sender and
   * renegotiates `recvonly`, so the peer's track MUTES and its screen shows the avatar; ON opens a
   * capture and hands it to the SAME sender, `sendrecv` again. A call that had no camera yet gets
   * one on a FRESH transceiver. Never `track.enabled = false`: that keeps the camera open and sends
   * black frames the peer cannot tell from a camera. A tap while an ON or a switch is still opening
   * the camera means OFF (the button already shows where that operation leads).
   */
  public async toggleVideo(): Promise<void> {
    // The user decides now: an automatic resume pending from the background is dropped.
    this.videoPausedByBackground = false;
    const turnOn = this.cameraBusy ? this.cameraOpTarget === 'off' : get(this.isVideoOff);
    if (turnOn) await this.cameraOn();
    else await this.cameraOff('turned off');
  }

  /**
   * Switches between the front and the back camera: the current capture is STOPPED first (a phone
   * opens one camera at a time), the other one opened with an EXACT facing, and handed to the same
   * sender - its E2E transform stays, no negotiation. A switch that cannot open the other camera
   * leaves the camera OFF, said on screen and logged; it never silently keeps the old one.
   */
  public async switchCamera(): Promise<void> {
    const old = this.localStream?.getVideoTracks()[0];
    if (!old || get(this.isVideoOff) || !this.beginCameraOp('switch', 'on')) return;
    const call = this.cameraCallToken();
    try {
      const next: CameraFacing = get(this.cameraFacing) === 'user' ? 'environment' : 'user';
      this.releaseCameraTrack(old);
      let track: MediaStreamTrack | undefined;
      try {
        const cam = await navigator.mediaDevices.getUserMedia({
          video: callVideoConstraints(next, true),
        });
        track = cam.getVideoTracks()[0];
        if (!track) throw new Error('no video track in the capture');
      } catch (e) {
        if (!this.sameCameraCall(call, 'switch')) return;
        appendLog(`[Call] ERROR camera switch to ${next} failed: ${String(e)} - the camera is off`);
        showToast(m.call_camera_switch_failed(), 'error');
        await this.sendNoCamera('the switch failed');
        return;
      }
      if (!this.sameCameraCall(call, 'switch')) {
        track.stop();
        return;
      }
      this.adoptCameraTrack(track, next);
      let t: RTCRtpTransceiver | null = null;
      for (const leg of this.legs.values()) {
        const lt = this.liveCameraTransceiver(leg);
        if (!lt) continue;
        t = lt;
        await lt.sender.replaceTrack(track);
      }
      appendLog(
        `[Call] camera switched to ${get(this.cameraFacing)}${t ? ' (replaceTrack: same sender, same transform)' : ''}`
      );
    } finally {
      this.endCameraOp(call);
    }
  }

  /**
   * What a camera operation was started FOR: the call and its local stream. A capture that
   * resolves after either changed (the call ended, another one began while the permission prompt
   * was up) belongs to nobody and is stopped - never adopted by the NEXT call.
   */
  private cameraCallToken(): { callId: string | null; stream: MediaStream | null } {
    return { callId: this.currentCallId, stream: this.localStream };
  }

  /** Whether `token` names the call that is up now (no log: `sameCameraCall` is the logged form). */
  private isCameraCallCurrent(token: {
    callId: string | null;
    stream: MediaStream | null;
  }): boolean {
    return this.isCallLive(token.callId) && this.localStream === token.stream;
  }

  /** The call a camera operation was started for is still the live one (`cameraCallToken`). */
  private sameCameraCall(
    token: { callId: string | null; stream: MediaStream | null },
    what: string
  ): boolean {
    if (this.isCameraCallCurrent(token)) return true;
    appendLog(
      `[Call] camera ${what} of call ${token.callId ?? 'none'} resolved after it ended - capture stopped, not adopted`
    );
    return false;
  }

  /** Whether a call is up (ringing, connecting or in progress): a camera opened now has a use. */
  private callUp(): boolean {
    const state = get(this.callState);
    return state !== 'idle' && state !== 'ended' && !!this.localStream;
  }

  /**
   * Takes the camera lock for an operation leading to `target`, or says why a tap was dropped (one
   * camera operation at a time). An OFF asked while another runs is not dropped: it is kept as the
   * final state (`offPending`), applied by `endCameraOp` - off always wins.
   */
  private beginCameraOp(what: string, target: 'on' | 'off'): boolean {
    if (this.cameraBusy) {
      if (target === 'off' && this.cameraOpTarget === 'on') {
        this.offPending = true;
        appendLog(`[Call] camera ${what} queued - applied once the running camera operation ends`);
      } else {
        appendLog(`[Call] camera ${what} dropped - another camera operation is running`);
      }
      return false;
    }
    this.cameraBusy = true;
    this.cameraOpTarget = target;
    return true;
  }

  /**
   * Releases the camera lock, then applies an OFF that was asked meanwhile (`offPending`) - only
   * for the call the operation was started for: an operation that outlived its call (the call was
   * hung up, `cleanup` reset the lock, another call began) must not release THAT call's lock.
   */
  private endCameraOp(token: { callId: string | null; stream: MediaStream | null }): void {
    if (!this.isCameraCallCurrent(token)) return;
    this.cameraBusy = false;
    if (!this.offPending) return;
    this.offPending = false;
    void this.cameraOff('turned off while the camera was opening');
  }

  /** The camera transceiver of `leg`, if it still belongs to that leg's live peer connection. */
  private liveCameraTransceiver(leg: CallLeg): RTCRtpTransceiver | null {
    const t = leg.cameraTransceiver;
    const pc = leg.pc;
    if (!t || !pc || t.currentDirection === 'stopped') return null;
    return pc.getTransceivers().includes(t) ? t : null;
  }

  /**
   * Makes `track` the call's camera: in the local stream (the self view, and what a rebuilt peer
   * connection adds), its facing recorded, and its two events wired - `unmute` re-checks the E2E
   * path (an OS-muted camera starts sending with no negotiation), `ended` is the SYSTEM taking the
   * camera (another app, a revoked permission) and turns it off, said in the log.
   */
  private adoptCameraTrack(track: MediaStreamTrack, requested: CameraFacing): void {
    this.localStream?.addTrack(track);
    const settings = track.getSettings?.() ?? {};
    const settled = settings.facingMode;
    // What the camera REALLY captures (the constraints are ideals): the top rung is this size.
    appendLog(
      `[Call] camera captures ${settings.width ?? '?'}x${settings.height ?? '?'} at ${settings.frameRate ?? '?'} fps (${settled ?? requested})`
    );
    this.cameraFacing.set(settled === 'environment' || settled === 'user' ? settled : requested);
    track.onunmute = () => this.recheckE2eOnMediaStart('after the camera unmuted');
    track.onended = () => {
      if (!this.localStream?.getVideoTracks().some((t) => t === track)) return;
      // Only a camera HEADED ON is the background pause's (as in the handler): one the user was
      // already turning off stays off at the return.
      if (!isAppOnScreen() && this.cameraHeadedOn()) {
        // The OS took the camera of an app already off screen, before the background handler
        // could: the same pause as the handler's, so the return turns it on again.
        this.videoPausedByBackground = true;
        appendLog('[Call] the system ended the camera of a backgrounded app - on again at return');
        void this.cameraOff('app in the background');
        return;
      }
      appendLog('[Call] WARN the system ended the camera - turning it off');
      void this.cameraOff('ended by the system');
    };
    this.localStreamStore.set(this.localStream);
    this.isVideoOff.set(false);
  }

  /** Stops a camera capture and takes it out of the local stream (its `ended` is not the system's). */
  private releaseCameraTrack(track: MediaStreamTrack): void {
    track.onended = null;
    track.onunmute = null;
    track.stop();
    this.localStream?.removeTrack(track);
  }

  /**
   * Opens the camera and sends it: on the camera transceiver this peer connection already has
   * (`replaceTrack`, then `sendrecv`), on a FRESH transceiver when it has none, or - before the peer
   * connection exists - into the local stream, which `initPeerConnection` adds.
   */
  private async cameraOn(): Promise<void> {
    // THE choke point of every camera open (a video call's setup, the camera button): an
    // audio-only build never opens one, whatever path asked.
    if (!CALLS_VIDEO_ENABLED) {
      appendLog('[Call] camera refused - this build is audio only');
      return;
    }
    if (!this.callUp() || !this.beginCameraOp('on', 'on')) return;
    const call = this.cameraCallToken();
    try {
      if (!canHoldVideoToVp8()) {
        appendLog('[Call] ERROR this engine cannot hold video to VP8 - the camera stays off');
        showToast(m.call_camera_unavailable(), 'error');
        return;
      }
      const facing = get(this.cameraFacing);
      let track: MediaStreamTrack | undefined;
      try {
        const cam = await navigator.mediaDevices.getUserMedia({
          video: callVideoConstraints(facing),
        });
        track = cam.getVideoTracks()[0];
        if (!track) throw new Error('no video track in the capture');
      } catch (e) {
        if (!this.sameCameraCall(call, 'on')) return;
        appendLog(`[Call] WARN the camera could not open: ${String(e)} - it stays off`);
        showToast(m.call_camera_unavailable(), 'error');
        return;
      }
      // The call may have ended - and another begun - while the permission prompt was up.
      if (!this.sameCameraCall(call, 'on')) {
        track.stop();
        return;
      }
      this.callHasVideo = true;
      this.adoptCameraTrack(track, facing);
      void this.refreshCameraCount();
      const legs = [...this.legs.values()].filter((l) => l.pc);
      if (legs.length === 0) {
        appendLog('[Call] camera on - sent once the peer connection is built');
        return;
      }
      // Every leg: a group call sends the one camera to each participant.
      for (const leg of legs) {
        const pc = leg.pc;
        if (!pc) continue;
        const t = this.liveCameraTransceiver(leg);
        if (t) {
          await t.sender.replaceTrack(track);
          t.direction = 'sendrecv';
          // The ladder paused while the sender had no camera: it samples again, from a new baseline.
          leg.videoQuality?.resume();
          this.scheduleE2ePathCheck(leg, pc, 'after the camera came back');
          appendLog(
            `[Call]${leg.tag} camera on again (replaceTrack on its sender, sendrecv - renegotiating)`
          );
          continue;
        }
        this.addCameraTransceiver(leg, pc, track);
      }
    } finally {
      this.endCameraOp(call);
    }
  }

  /**
   * The first camera of a peer connection that has none: a FRESH transceiver, never `addTrack`,
   * which may REUSE a transceiver the peer's offer created, whose sender Chromium short-circuited
   * if it was bare at its creation (measured on the Mi 9T, 2026-10-20; rig row
   * `fault-video-bare-sender`). Both transforms in the task that creates it, as in
   * `initPeerConnection`; `negotiationneeded` then carries the new m-line.
   */
  private addCameraTransceiver(leg: CallLeg, pc: RTCPeerConnection, track: MediaStreamTrack): void {
    const transceiver = pc.addTransceiver(track, {
      direction: 'sendrecv',
      streams: this.localStream ? [this.localStream] : [],
    });
    // Held to VP8 BEFORE its transforms, which are told the codec (`holdVideoToVp8`).
    const videoCodec = this.holdVideoToVp8(transceiver, 'video');
    try {
      this.attachSenderTransform(leg, transceiver.sender, 'video', videoCodec);
      this.attachReceiverTransform(leg, transceiver.receiver, 'video', videoCodec);
    } catch (e) {
      // Never a video sender without its transform: removed before any negotiation carries it.
      pc.removeTrack(transceiver.sender);
      this.releaseCameraTrack(track);
      this.isVideoOff.set(true);
      appendLog(`[Call] E2E transform for the camera failed: ${String(e)}`);
      this.failCall(
        'E2E transform for the camera failed',
        e instanceof CallE2eSetupError ? e : new CallE2eSetupError('sender (video)', { cause: e })
      );
      return;
    }
    if (!videoCodec) {
      this.refuseCameraSender(pc, transceiver.sender, track);
      return;
    }
    leg.cameraTransceiver = transceiver;
    this.scheduleE2ePathCheck(leg, pc, 'after the camera was added');
    this.startVideoQuality(leg, pc, transceiver.sender);
    appendLog(`[Call]${leg.tag} camera added mid-call on a fresh transceiver (renegotiating)`);
  }

  /**
   * Starts the camera sender's quality ladder (`CallVideoQualityLoop`, the loop the rig runs too):
   * the start rung applied now, then one `getStats()` sample every 2 s while the camera sends. It
   * belongs to THIS sender of THIS peer connection; a rebuilt one stops it.
   */
  private startVideoQuality(leg: CallLeg, pc: RTCPeerConnection, sender: RTCRtpSender): void {
    this.stopLegVideoQuality(leg);
    // A peer connection still waiting for its peer sends nothing to sample: the adoption starts
    // the ladder on the camera sender it then has ({@link adoptRingPeerConnection}).
    if (leg.awaitingPeer && pc === leg.pc) return;
    const loop = new CallVideoQualityLoop({
      pc,
      sender,
      log: appendLog,
      onReduced: (reduced) => {
        if (leg.videoQuality !== loop) return;
        leg.videoSendReduced = reduced;
        this.syncVideoSendReduced();
      },
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (id) => window.clearTimeout(id),
    });
    leg.videoQuality = loop;
    loop.start();
  }

  /**
   * Stops the ladder: the call ended or its peer connection was rebuilt, so the picture it reduced
   * is gone too. (A rung the ENGINE refused stops the loop by itself and leaves the flag as the
   * sender still is.)
   */
  private stopVideoQuality(): void {
    for (const leg of this.legs.values()) this.stopLegVideoQuality(leg);
    this.videoSendReduced.set(false);
  }

  /** Stops ONE leg's ladder (its peer connection was rebuilt, or its participant left). */
  private stopLegVideoQuality(leg: CallLeg): void {
    leg.videoQuality?.stop();
    leg.videoQuality = null;
    leg.videoSendReduced = false;
    this.syncVideoSendReduced();
  }

  /** The screen's "reduced picture" flag: any leg whose ladder reduced what it sends. */
  private syncVideoSendReduced(): void {
    let any = false;
    for (const leg of this.legs.values()) any ||= leg.videoSendReduced;
    if (any !== get(this.videoSendReduced)) this.videoSendReduced.set(any);
  }

  /**
   * A camera sender whose transceiver could not be held to VP8 (`preferVp8` said why, at ERROR) is
   * taken back before any negotiation carries it: a codec the transform does not frame is never
   * sent, not even encrypted whole. The call goes on without the camera, said on screen.
   */
  private refuseCameraSender(pc: RTCPeerConnection, sender: RTCRtpSender, track: MediaStreamTrack) {
    pc.removeTrack(sender);
    this.releaseCameraTrack(track);
    this.isVideoOff.set(true);
    this.localStreamStore.set(this.localStream);
    showToast(m.call_camera_unavailable(), 'error');
    appendLog('[Call] camera sender removed - not VP8, never sent');
  }

  /**
   * Turns the camera OFF: every capture stopped (the camera light goes out), and the sender
   * emptied with the transceiver `recvonly` (`sendNoCamera`), so the peer's track mutes.
   */
  private async cameraOff(why: string): Promise<void> {
    if (!this.beginCameraOp('off', 'off')) return;
    const call = this.cameraCallToken();
    try {
      for (const track of this.localStream?.getVideoTracks() ?? []) this.releaseCameraTrack(track);
      await this.sendNoCamera(why);
    } finally {
      // An off that outlived its call touches nothing of the next one: its lock, its resume.
      if (this.isCameraCallCurrent(call)) this.finishCameraOff();
    }
  }

  /** The end of a current call's `cameraOff`: the lock released, then a deferred background resume. */
  private finishCameraOff(): void {
    this.cameraBusy = false;
    // A background pause whose return came while this off was still running: resume now.
    if (this.videoPausedByBackground && isAppOnScreen() && this.callUp()) {
      this.videoPausedByBackground = false;
      appendLog('[Call] foregrounded during the background off - camera on again');
      void this.cameraOn();
    }
  }

  /** The camera is off: nothing on its sender, `recvonly` (renegotiates), the screen says so. */
  private async sendNoCamera(why: string): Promise<void> {
    this.isVideoOff.set(true);
    this.localStreamStore.set(this.localStream);
    let emptied = 0;
    for (const leg of this.legs.values()) {
      const t = this.liveCameraTransceiver(leg);
      if (!t) continue;
      emptied += 1;
      try {
        await t.sender.replaceTrack(null);
      } catch (e) {
        appendLog(`[Call]${leg.tag} emptying the camera sender failed: ${String(e)}`);
      }
      if (t.direction !== 'recvonly' && t.direction !== 'inactive') t.direction = 'recvonly';
    }
    const tail =
      emptied === 0
        ? ''
        : emptied === 1
          ? ' - sender emptied, recvonly (renegotiating)'
          : ` - ${emptied} senders emptied, recvonly (renegotiating)`;
    appendLog(`[Call] camera off (${why})${tail}`);
  }

  /** Reads how many cameras the device has, once one is open (labels and counts need the grant). */
  private async refreshCameraCount(): Promise<void> {
    try {
      const cameras = await countVideoInputs();
      if (cameras >= 2 !== get(this.canSwitchCamera)) {
        appendLog(`[Call] ${cameras} camera(s) on this device`);
        this.canSwitchCamera.set(cameras >= 2);
      }
    } catch (e) {
      appendLog(`[Call] listing the cameras failed: ${String(e)} - no camera switch offered`);
    }
  }
}
