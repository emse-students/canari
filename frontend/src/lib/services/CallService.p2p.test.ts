// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import type { IMlsService } from '$lib/mls-client';
import {
  CallService,
  CALL_E2E_PATH_RECHECKS,
  CALL_ICE_RESTART_ATTEMPTS,
  CALL_ICE_TRANSPORT_POLICY,
  CALL_REPORT_INTERVAL_MS,
  CALL_SIGNALLING_RESUME_ATTEMPTS,
  CALL_SIGNALLING_RESUME_MAX_DELAY_MS,
  CALL_SIGNALLING_RESUME_TIMEOUT_MS,
} from './CallService';
import {
  holdOwnMembershipCommit,
  resetOwnMembershipCommitForTest,
} from '$lib/utils/chat/ownMembershipCommit';
import { callRecordOwnedHere } from '$lib/utils/chat/callRecordOwner';
import { canari } from '$lib/proto/canari.js';
import { decodeAppMessage, mkCallBusy, mkCallHangup, mkCallInvite } from '$lib/proto/codec';
import { appMessageSentAtMs } from '$lib/utils/chat/messageUtils';
import { cappedReconnectDelayMs } from '$lib/utils/reconnectBackoff';
import { CallE2eSetupError, CallE2eUnsupportedError } from '$lib/utils/callFailure';
import { m } from '$lib/paraglide/messages';
import { clearAccountSuspension, isAccountSuspended } from '$lib/stores/accountSuspension';
import { announceConversationRetired } from '$lib/utils/chat/conversationRetiredEvents';
import { announceGroupRemoved } from '$lib/utils/chat/groupFollowers';
import { flushMacrotask } from '../../test/flush';
import { callHoldsAppSound, resetCallSoundGateForTest } from '$lib/utils/callSoundGate';

/**
 * The client half of a PEER-TO-PEER 1:1 call (lot 1 of the revival, 2026-10-17), driven through
 * fakes of the three browser objects it talks to: the signalling WebSocket, the peer connection and
 * the E2E worker. The server half - pairing, roles, verbatim relay - is
 * `apps/call-service/tests/p2p_signalling.rs`; this file proves the client speaks that protocol.
 *
 * What it does NOT prove: that two real browsers connect. That is the by-hand call of
 * docs/wiki/frontend/modules/calls.md.
 */

/** Mutable: the audio-only describe turns video off; every other test runs a build that has it. */
const features = vi.hoisted(() => ({ CALLS_ENABLED: true, CALLS_VIDEO_ENABLED: true }));
vi.mock('$lib/features', () => features);
/** What the server's kill switch says and whether /api/version answered; mutable per test. */
const serverSwitch = vi.hoisted(() => ({
  mode: 'audio' as 'off' | 'audio' | 'audio_video',
  answered: true,
  refresh: async (): Promise<void> => {},
}));
vi.mock('$lib/stores/appVersionCheck.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/appVersionCheck.svelte')>()),
  serverCallsMode: () => serverSwitch.mode,
  getAppVersionCheck: () => (serverSwitch.answered ? {} : null),
  refreshAppVersionCheck: () => serverSwitch.refresh(),
}));
vi.mock('$lib/users/blocks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/users/blocks')>()),
  isBlockedWith: vi.fn(async () => false),
}));
vi.mock('$lib/utils/sessionLog', () => ({ appendLog: vi.fn() }));
const milestones = vi.hoisted(() => vi.fn(async (_reason: string) => {}));
vi.mock('$lib/utils/appLog', () => ({ flushAppLogAtMilestone: milestones }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: vi.fn() }));
vi.mock('$lib/utils/callPresence', () => ({ publishCallPresence: vi.fn(async () => {}) }));
vi.mock('$lib/utils/chat/callSystemMessages', () => ({
  getCallSystemMessageContext: () => null,
}));
vi.mock('$lib/stores/notificationPreferences.svelte', () => ({
  notificationPreferences: { callsAllowed: vi.fn(() => true) },
}));
vi.mock('$lib/stores/auth', () => ({ getToken: async () => 'session-token' }));
// The mint is a network call of its own: the test serves it (and the real URL decision stays real).
const ticketMint = vi.hoisted(() => ({
  answer: 'call-ticket' as string | undefined | Promise<string | undefined>,
  /** When set, the mint FAILS typed (the real one throws), as a refusal or a transport failure does. */
  fail: false,
}));
vi.mock('$lib/mls-client/socketTicket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mls-client/socketTicket')>()),
  mintCallSocketTicket: vi.fn(async () => {
    if (ticketMint.fail) {
      const { SocketTicketMintError } = await import('$lib/mls-client/socketTicket');
      throw new SocketTicketMintError('status', 'CALL', 503);
    }
    return ticketMint.answer;
  }),
}));
vi.mock('$lib/utils/callAudio', () => ({
  buildCallAudioConstraints: () => true,
  configureCallAudioSenders: async () => {},
  logCallAudioTrackSettings: () => {},
}));
vi.mock('$lib/mls-client/mlsDeliveryHttp', () => ({
  resolveMlsPublicUrls: () => ({ baseUrl: 'https://dev.test', historyUrl: 'https://dev.test' }),
}));

const ICE = [{ urls: 'turn:turn.cloudflare.com:3478', username: 'u', credential: 'c' }];
/** A room token shaped as the server signs it: a JWT whose payload the client reads (WP-GC2). */
const roomJwt = (claims: Record<string, unknown>) =>
  `h.${btoa(JSON.stringify(claims)).replace(/=+$/, '')}.sig`;
/** The 1:1 room tokens the fake server answers: no `max_seats`, so a 1:1 call. */
const RT1 = roomJwt({ room: 'rt-1' });
const RT2 = roomJwt({ room: 'rt-2' });
/** What the fake server answers; each test that needs another answer sets it, `beforeEach` resets. */
const server = {
  ringTimeoutMs: 60_000,
  initiateStatus: 200,
  iceStatus: 200,
  /** The `turn` field of the ICE answer: `available` unless a test withholds the relay (B7). */
  iceTurn: { status: 'available' } as { status: string; code?: string },
  ringStatus: 200,
  roomTokenStatus: 200,
  /** When set, the ring request waits for it: a test can act while the ring is in flight. */
  ringHold: null as Promise<void> | null,
  /** When set, the room-token request waits for it: a test can see what ran beside it. */
  tokenHold: null as Promise<void> | null,
  /** The `max_seats` claim the room tokens carry: set = a GROUP call (WP-GC2). */
  seats: null as number | null,
  /** The `mode` claim the room tokens carry (WP-GC4 client); null = none, the mesh. */
  mode: null as string | null,
  /** The successive `waitMs` answers of `answered-on-ring` (late-answer fix); empty = nobody. */
  answeredOnRing: [] as (number | null)[],
  answeredOnRingStatus: 200,
  /** The group call `GET /api/calls/ongoing` lists as joinable; null = none (the call is over). */
  ongoing: null as { callId: string; callerId: string; hasVideo: boolean } | null,
};
/** The order in which the service talked to the server (`api:<path>`) and to the group (`mls`). */
const order: string[] = [];
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string) => {
    order.push(`api:${new URL(url).pathname}`);
    if (url.includes('/api/calls/ring') && !url.includes('ring-end') && server.ringHold) {
      await server.ringHold;
    }
    if (url.includes('/api/calls/room-token') && server.tokenHold) await server.tokenHold;
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.includes('/api/calls/initiate'))
      return json(
        {
          roomId: 'room-1',
          roomToken:
            server.seats || server.mode
              ? roomJwt({
                  room: 'rt-1',
                  max_seats: server.seats ?? undefined,
                  mode: server.mode ?? undefined,
                })
              : RT1,
          ringTimeoutMs: server.ringTimeoutMs,
        },
        server.initiateStatus
      );
    if (url.includes('/api/calls/room-token'))
      return json(
        {
          roomToken:
            server.seats || server.mode
              ? roomJwt({
                  room: 'rt-2',
                  max_seats: server.seats ?? undefined,
                  mode: server.mode ?? undefined,
                })
              : RT2,
        },
        server.roomTokenStatus
      );
    if (url.includes('/api/calls/ice-servers'))
      return json({ iceServers: ICE, turn: server.iceTurn }, server.iceStatus);
    if (url.includes('/api/calls/ongoing')) return json({ ongoing: server.ongoing });
    if (url.includes('/api/calls/answered-on-ring'))
      return json({ waitMs: server.answeredOnRing.shift() ?? null }, server.answeredOnRingStatus);
    if (url.includes('/api/calls/ring-end')) return json({});
    if (url.includes('/api/calls/ring')) return json({ rang: 1 }, server.ringStatus);
    return json({});
  }),
}));

/** How the fake E2E worker answers a `report` request; `null` = it never answers. */
const workerAnswers = {
  report: { sender: 250, receiver: 251 } as { sender: number; receiver: number } | null,
  /** Video frames the worker reports for the CURRENT epoch (`framesInBy`). */
  video: { sender: 0, receiver: 0 },
  /** The epoch of the last transform the service made: the report counts its frames under it. */
  epoch: 0,
  /** The order the path check read its two counters in (`stats`, `report`). */
  reads: [] as string[],
  terminated: 0,
  /** The last worker the service created: a test posts the transforms' own messages through it. */
  last: null as { onmessage: ((e: MessageEvent) => void) | null } | null,
  /** The keys the service handed the last worker (`setKeys`). */
  keys: null as { send: ArrayBuffer; receive: ArrayBuffer } | null,
  /** When set, the worker answers `setKeys` only once it settles: a key import still running. */
  keysHold: null as Promise<void> | null,
  /** A group call's keys (`setGroupKeys`): the send key and the participants keyed (WP-GC2). */
  groupKeys: null as { send: ArrayBuffer; peers: string[] } | null,
  /** The participants keyed later, one `addReceiveKey` each, in order. */
  added: [] as string[],
  /** The wire fields of every key command, in order: the call key id and the rollover's id (WP-GC2 epoch keys). */
  commands: [] as {
    type: string;
    keyId?: number;
    rollId?: number;
    peer?: string;
  }[],
  /** How the worker answers a `rollGroupKeys`: with `keysRolled`, or refusing with `keyError`. */
  rollAnswer: 'ok' as 'ok' | 'refuse',
  /** How many next `addReceiveKey` commands the worker answers with the typed `staleKeyId`. */
  staleAdds: 0,
  /** What the worker was handed by each `addReceiveKey` it answered `staleKeyId` (peers). */
  staleAnswered: [] as string[],
};

/** The E2E worker: answers `setKeys` with `keyReady` and `report` with counters, as the real one does. */
vi.mock('../workers/encryption.worker?worker', () => ({
  default: class {
    onmessage: ((e: MessageEvent) => void) | null = null;
    private listeners: ((e: MessageEvent) => void)[] = [];
    constructor() {
      workerAnswers.last = this;
    }
    addEventListener(_: string, l: (e: MessageEvent) => void) {
      this.listeners.push(l);
    }
    removeEventListener(_: string, l: (e: MessageEvent) => void) {
      this.listeners = this.listeners.filter((x) => x !== l);
    }
    postMessage(msg: {
      type: string;
      tag?: string;
      send?: ArrayBuffer;
      receive?: ArrayBuffer | { peer: string; key: ArrayBuffer }[];
      peer?: string;
      keyId?: number;
      rollId?: number;
    }) {
      if (['setGroupKeys', 'addReceiveKey', 'rollGroupKeys', 'holdSend'].includes(msg.type)) {
        workerAnswers.commands.push({
          type: msg.type,
          keyId: msg.keyId,
          rollId: msg.rollId,
          peer: msg.peer,
        });
      }
      if (msg.type === 'rollGroupKeys' || msg.type === 'holdSend') {
        const type =
          msg.type === 'holdSend'
            ? 'sendHeld'
            : workerAnswers.rollAnswer === 'ok'
              ? 'keysRolled'
              : 'keyError';
        void flushMacrotask().then(() => {
          const e = { data: { type, rollId: msg.rollId, detail: 'refused' } } as MessageEvent;
          for (const l of this.listeners.slice()) l(e);
        });
        return;
      }
      if (msg.type === 'report') {
        const frames = workerAnswers.report;
        if (!frames) return;
        workerAnswers.reads.push('report');
        const e = workerAnswers.epoch;
        const video = workerAnswers.video;
        queueMicrotask(() => {
          const data = {
            type: 'report',
            tag: msg.tag,
            transformers: { sender: 1, receiver: 1 },
            framesIn: { ...frames },
            framesInBy: {
              [`${e}|sender|audio`]: frames.sender,
              [`${e}|receiver|audio`]: frames.receiver,
              [`${e}|sender|video`]: video.sender,
              [`${e}|receiver|video`]: video.receiver,
            },
            encrypted: { audio: frames.sender, video: 0 },
            decrypted: { audio: frames.receiver, video: 0 },
            decryptFailures: 0,
            tooShort: 0,
            tooShortEmpty: 0,
            droppedNoKey: 0,
            opusInvalid: { sender: 0, receiver: 0 },
            doubleEncrypted: 0,
          };
          for (const l of this.listeners.slice()) l({ data } as MessageEvent);
        });
        return;
      }
      if (msg.type === 'addReceiveKey') {
        const peer = msg.peer!;
        if (workerAnswers.staleAdds > 0) {
          workerAnswers.staleAdds--;
          workerAnswers.staleAnswered.push(peer);
          void flushMacrotask().then(() => {
            const e = {
              data: { type: 'staleKeyId', peer, keyId: 0, heldKeyId: 5 },
            } as MessageEvent;
            for (const l of this.listeners.slice()) l(e);
          });
          return;
        }
        workerAnswers.added.push(peer);
        void flushMacrotask().then(() => {
          const e = { data: { type: 'peerKeyReady', peer } } as MessageEvent;
          for (const l of this.listeners.slice()) l(e);
        });
        return;
      }
      if (msg.type === 'setGroupKeys') {
        const receive = msg.receive as { peer: string; key: ArrayBuffer }[];
        workerAnswers.groupKeys = { send: msg.send!, peers: receive.map((r) => r.peer) };
      } else if (msg.type === 'setKeys') {
        workerAnswers.keys = { send: msg.send!, receive: msg.receive as ArrayBuffer };
      } else {
        return;
      }
      const hold = workerAnswers.keysHold ?? Promise.resolve();
      // A TASK, as a real worker's answer is (another thread posts it): an `addTrack` whose
      // transform waited for it would be one task late, which Chromium short-circuits.
      void hold.then(flushMacrotask).then(() => {
        const e = { data: { type: 'keyReady' } } as MessageEvent;
        this.onmessage?.(e);
        // A copy: the service removes its listener from inside the callback.
        for (const l of this.listeners.slice()) l(e);
      });
    }
    terminate() {
      workerAnswers.terminated++;
    }
  },
}));

class FakeSocket {
  static instances: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  deliver(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  /** The relay closes the socket with `code` and a Close frame. */
  shut(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  /** The network drops the socket: no Close frame from either side, the browser reports 1006. */
  drop() {
    this.readyState = 3;
    this.onclose?.({ code: 1006 });
  }
  framesOfType(type: string) {
    return this.sent.filter((f) => f.type === type);
  }
}

/**
 * A sender's or receiver's `transform` slot, as Chromium treats it: a transform assigned AFTER the
 * task that created the sender/transceiver is short-circuited for good - attached, never fed
 * (CALL-E2E-BYPASS-MI9T, measured on WebView 152 and Chrome 155, 2026-10-20). `late` records it.
 */
function withTransformSlot<T extends object>(o: T): T & { transform: unknown; late?: boolean } {
  let sameTask = true;
  void flushMacrotask().then(() => (sameTask = false));
  let value: unknown = null;
  const slot = o as T & { transform: unknown; late?: boolean };
  Object.defineProperty(slot, 'transform', {
    get: () => value,
    set: (v: unknown) => {
      if (!sameTask) slot.late = true;
      value = v;
    },
    enumerable: true,
  });
  return slot;
}

type FakeSender = {
  track: { kind: string } | null;
  kind: string;
  transform: unknown;
  late?: boolean;
  replaceTrack: (t: { kind: string } | null) => Promise<void>;
  /** What `setParameters` last set (the quality ladder's rung), as the browser keeps it. */
  params: { encodings: Record<string, unknown>[]; codecs?: { mimeType: string }[] };
  getParameters: () => { encodings: Record<string, unknown>[]; codecs?: { mimeType: string }[] };
  setParameters: (p: { encodings: Record<string, unknown>[] }) => Promise<void>;
};

/** A sender whose `replaceTrack` swaps its track in place, as the browser's (no negotiation). */
function fakeSender(track: { kind: string } | null, kind: string): FakeSender {
  const sender = withTransformSlot({ track, kind } as {
    track: { kind: string } | null;
    kind: string;
  }) as FakeSender;
  sender.replaceTrack = async (t) => {
    sender.track = t;
  };
  sender.params = { encodings: [{}] };
  sender.getParameters = () => structuredClone(sender.params);
  sender.setParameters = async (p) => {
    sender.params = p;
  };
  return sender;
}

/**
 * A receiver: its transform slot, and the codecs its negotiation settled on (`negotiated`, empty
 * until a test sets them), answered by `getParameters()` as the browser's.
 */
function fakeReceiver() {
  const receiver = withTransformSlot({
    negotiated: [] as { mimeType: string }[],
    getParameters(): { codecs: { mimeType: string }[] } {
      return { codecs: receiver.negotiated };
    },
  });
  return receiver;
}

/** A transceiver: its `direction` is what this side asks, `codecs` what `setCodecPreferences` set. */
type FakeTransceiver = {
  sender: FakeSender;
  receiver: ReturnType<typeof fakeReceiver>;
  direction: RTCRtpTransceiverDirection;
  readonly currentDirection: RTCRtpTransceiverDirection | null | undefined;
  codecs: { mimeType: string }[] | null;
  setCodecPreferences: (c: { mimeType: string }[]) => void;
};

class FakePeerConnection {
  static instances: FakePeerConnection[] = [];
  signalingState: RTCSignalingState = 'stable';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  senders: FakeSender[] = [];
  onnegotiationneeded: (() => Promise<void>) | null = null;
  onicecandidate = null;
  ontrack = null;
  onconnectionstatechange: (() => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onicegatheringstatechange = null;
  onsignalingstatechange = null;
  closed = false;
  iceConnectionState: RTCIceConnectionState = 'new';
  connectionState: RTCPeerConnectionState = 'new';
  /** ICE restart offers created (`createOffer({ iceRestart: true })`). */
  restarts = 0;
  /** Unanswered local offers rolled back. */
  rollbacks = 0;
  /** Inbound audio RTP packets the stats report; `null` = no inbound stream yet. */
  inboundPackets: number | null = null;
  /** Outbound RTP packets the stats report; `null` = no outbound stream yet. */
  outboundPackets: number | null = null;
  /** Video RTP packets sent; `null` = no outbound video stream. */
  videoOutboundPackets: number | null = null;
  /** Video RTP packets received; `null` = no inbound video stream. */
  videoInboundPackets: number | null = null;
  /** `addTrack` calls that REUSED a transceiver the peer's offer created. */
  reusedByAddTrack = 0;
  /**
   * Microtask turns each description operation takes before it completes. 0 = at once; above it,
   * an operation started beside another one INTERLEAVES with it, as the browser's can - the only
   * way a race between the frame chain and an offer made outside it shows up here.
   */
  latency = 0;
  /** When set, `createOffer` refuses with it (an engine that cannot make the offer). */
  offerError: Error | null = null;
  private async lag() {
    for (let i = 0; i < this.latency; i++) await Promise.resolve();
  }
  async createOffer(options?: RTCOfferOptions) {
    await this.lag();
    if (this.offerError) throw this.offerError;
    if (options?.iceRestart) this.restarts += 1;
    return { type: 'offer' as const, sdp: `v=0 offer${options?.iceRestart ? ' ice-restart' : ''}` };
  }
  /** When set, `getStats` refuses with it. */
  statsError: Error | null = null;
  /** More fields of the outbound video entry (the quality ladder's sample); `null` = none. */
  videoSend: Record<string, unknown> | null = null;
  /** When set, `getStats` answers only once it settles: a reading still in flight. */
  statsGate: Promise<void> | null = null;
  /**
   * More entries of every reading, keyed by their `id` (`remote-inbound-rtp`, `candidate-pair`,
   * `[CALL_REPORT]` byte totals and timestamps, ...).
   */
  extraStats: Record<string, unknown>[] = [];
  async getStats() {
    workerAnswers.reads.push('stats');
    if (this.statsGate) await this.statsGate;
    if (this.statsError) throw this.statsError;
    const stats = new Map<string, unknown>();
    if (this.videoOutboundPackets !== null || this.videoSend) {
      stats.set('out-v', {
        type: 'outbound-rtp',
        kind: 'video',
        packetsSent: this.videoOutboundPackets ?? 0,
        ...this.videoSend,
      });
    }
    for (const e of this.extraStats) stats.set(String(e.id), e);
    if (this.videoInboundPackets !== null) {
      stats.set('in-v', {
        type: 'inbound-rtp',
        kind: 'video',
        packetsReceived: this.videoInboundPackets,
      });
    }
    if (this.inboundPackets !== null) {
      stats.set('in-1', {
        type: 'inbound-rtp',
        kind: 'audio',
        packetsReceived: this.inboundPackets,
      });
    }
    if (this.outboundPackets !== null) {
      stats.set('out-1', {
        type: 'outbound-rtp',
        kind: 'audio',
        packetsSent: this.outboundPackets,
      });
    }
    return stats;
  }
  /** The ICE agent moves: the state, then its event, as the browser orders them. */
  setIce(state: RTCIceConnectionState) {
    this.iceConnectionState = state;
    this.oniceconnectionstatechange?.();
  }
  setConnection(state: RTCPeerConnectionState) {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
  constructor(public config: RTCConfiguration) {
    FakePeerConnection.instances.push(this);
  }
  receivers: ReturnType<typeof fakeReceiver>[] = [];
  /**
   * As the browser: `addTrack` REUSES a transceiver of the same kind whose sender never had a
   * track - one the peer's offer created (`remoteOfferAdds`). Its sender slot was created back
   * then, so a transform assigned now is `late`, as Chromium measured (2026-10-20).
   */
  addTrack(track: { kind: string }) {
    const free = this.senders.find((x) => x.track === null && x.kind === track.kind);
    if (free) {
      free.track = track;
      this.reusedByAddTrack += 1;
      return free;
    }
    const sender = fakeSender(track, track.kind);
    this.senders.push(sender);
    this.receivers.push(fakeReceiver());
    return sender;
  }
  /** Always a NEW transceiver, created in this task. */
  addTransceiver(track: { kind: string }) {
    const sender = fakeSender(track, track.kind);
    const receiver = fakeReceiver();
    this.senders.push(sender);
    this.receivers.push(receiver);
    return this.transceiverOf(sender);
  }
  ontrackHandler() {
    return this.ontrack as unknown as ((e: unknown) => void) | null;
  }
  /**
   * The peer's offer carries a NEW m-line of `kind`: `setRemoteDescription` creates its
   * transceiver (a bare sender, a receiver) and fires `ontrack` in the same task, as the browser.
   */
  remoteOfferAdds(kind: string, muted = false) {
    const sender = fakeSender(null, kind);
    const receiver = fakeReceiver();
    this.senders.push(sender);
    this.receivers.push(receiver);
    const track = { kind, id: `remote-${kind}-1`, readyState: 'live', muted };
    const transceiver = this.transceiverOf(sender);
    this.ontrackHandler()?.({ track, receiver, transceiver });
    return transceiver;
  }
  removeTrack(sender: unknown) {
    const i = this.senders.indexOf(sender as (typeof this.senders)[number]);
    if (i >= 0) {
      this.senders.splice(i, 1);
      this.receivers.splice(i, 1);
    }
  }
  /**
   * The NEGOTIATED direction of the transceiver at that sender index; `null` = not negotiated yet.
   * Unset entries read `sendrecv`, a call whose offer/answer completed.
   */
  directions = new Map<number, RTCRtpTransceiverDirection | null>();
  /** One transceiver object per sender, as the browser: identity holds across `getTransceivers`. */
  private transceivers = new Map<FakeSender, FakeTransceiver>();
  transceiverOf(sender: FakeSender): FakeTransceiver {
    let t = this.transceivers.get(sender);
    if (!t) {
      const negotiated = () => {
        const i = this.senders.indexOf(sender);
        return this.directions.has(i) ? this.directions.get(i) : 'sendrecv';
      };
      t = {
        sender,
        receiver: this.receivers[this.senders.indexOf(sender)],
        direction: 'sendrecv',
        get currentDirection() {
          return negotiated();
        },
        codecs: null,
        setCodecPreferences(c) {
          this.codecs = c;
        },
      };
      this.transceivers.set(sender, t);
    }
    return t;
  }
  getTransceivers() {
    return this.senders.map((sender) => this.transceiverOf(sender));
  }
  async setLocalDescription(desc?: RTCSessionDescriptionInit) {
    await this.lag();
    if (desc?.type === 'rollback') {
      if (this.signalingState !== 'have-local-offer')
        throw new Error('InvalidStateError: rollback');
      this.rollbacks += 1;
      this.localDescription = null;
      this.signalingState = 'stable';
      return;
    }
    if (desc?.type === 'offer') {
      this.localDescription = desc;
      this.signalingState = 'have-local-offer';
      return;
    }
    const type = this.signalingState === 'have-remote-offer' ? 'answer' : 'offer';
    this.localDescription = { type, sdp: `v=0 ${type}` };
    this.signalingState = type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async setRemoteDescription(sdp: RTCSessionDescriptionInit) {
    await this.lag();
    // As the browser: an answer applies only to an offer of ours that is pending.
    if (sdp.type === 'answer' && this.signalingState !== 'have-local-offer') {
      throw new Error(`InvalidStateError: answer in ${this.signalingState}`);
    }
    this.remoteDescription = sdp;
    this.signalingState = sdp.type === 'offer' ? 'have-remote-offer' : 'stable';
  }
  async addIceCandidate() {}
  close() {
    this.closed = true;
  }
}

class FakeTransform {
  /** Every transform's options, in the order they were made (a group call reads whose they are). */
  static made: { side: string; kind: string; epoch?: number; peer?: string }[] = [];
  constructor(
    public worker: unknown,
    public options: { side: string; kind: string; epoch?: number; peer?: string }
  ) {
    workerAnswers.epoch = options.epoch ?? 0;
    FakeTransform.made.push(options);
  }
}

/** The microphone track: an `EventTarget`, since the service watches its `mute` / `unmute` (WP-C-BG-I). */
const fakeTrack = () =>
  Object.assign(new EventTarget(), { kind: 'audio', stop: vi.fn(), enabled: true, muted: false });
/**
 * The call group as the wait of an answer from the ring reads it (`callGroupCurrent.ts`): this device
 * holds it at `local`, the server at `server`, and `frame` fires when a frame of it is applied - a
 * test moves the epoch with {@link applyCallGroupFrame}. Replaced per test.
 */
let callGroup = { local: 0, server: 1, frame: Promise.withResolvers<void>() };

/** Applies one frame of the call group: its epoch becomes `epoch`, and the wait reads it again. */
const applyCallGroupFrame = (epoch: number) => {
  const applied = callGroup.frame;
  callGroup.local = epoch;
  callGroup.frame = Promise.withResolvers<void>();
  applied.resolve();
};

const fakeMls = {
  getDeviceId: () => 'device-1',
  // THE CALL GROUP'S ONE PROOF (callGroupCurrent.ts): held here at `callGroup.local`, at the server
  // at `callGroup.server` - a test answering on the ring applies the frame that closes the gap.
  getGroupServerStatus: vi.fn(async (groupId: string) => ({
    groupId,
    activeEpoch: callGroup.server,
  })),
  getEpoch: vi.fn(() => callGroup.local),
  getLocalGroups: vi.fn(() => ['group-1']),
  leadGroup: vi.fn(() => () => {}),
  whenGroupFrameApplied: vi.fn(() => callGroup.frame.promise),
  whenGroupDrained: vi.fn(() => new Promise<void>(() => {})),
  groupDrainedNow: vi.fn(() => false),
  isWsOpen: vi.fn(() => true),
  mailboxListing: vi.fn(() => 'listed' as const),
  pullForGroup: vi.fn(async (_groupId: string) => 'listed' as const),
  ownCommitState: vi.fn(async (_groupId: string) => 'none' as const),
  settleUnresolvedCommits: vi.fn(async (_groups?: string[]) => {}),
  // The commit log holds nothing the mailbox lacks unless a test says so.
  catchUpFromCommitLog: vi.fn(async (_groupId: string) => 'still-behind' as const),
  // The conversation's MLS tree: this device is alice's; bob and carol are the other members.
  // Still a member of the conversation, unless a test says it was removed.
  isGroupActive: vi.fn(async (_groupId: string) => true),
  getGroupMemberIdentities: vi.fn(async () => ['alice:device-1', 'bob:device-b', 'carol:device-c']),
  // A key filled with the context's LAST byte: `...|caller` and `...|callee` give different keys.
  exportSecret: vi.fn(async (_g: string, _l: string, context: Uint8Array) =>
    new Uint8Array(32).fill(context[context.length - 1])
  ),
  // The same key, with the epoch the export ran at (the call key id derives from it).
  exportSecretAtEpoch: vi.fn(async (_g: string, _l: string, context: Uint8Array) => ({
    secret: new Uint8Array(32).fill(context[context.length - 1]),
    epoch: callGroup.local,
  })),
  // Accepted, with the server's receive time a real send answers - the call record's order key.
  sendMessage: vi.fn(async () => {
    order.push('mls');
    return {
      sealed: new Uint8Array(),
      authorProof: new Uint8Array(),
      receivedAt: 1_700_000_000_040,
    };
  }),
} as unknown as IMlsService;

/** The instant this device ended a call, as it hands it to the record writer (`endCall`). */
const ENDED_AT = expect.objectContaining({ timestamp: expect.any(Date) });
/** Lets the record's async writer settle, and the hangup's server-time patch land, before either is read. */
const recordWritten = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/**
 * Lets every pending promise and microtask of the service settle - TWO tasks: the fake worker
 * answers `keyReady` in a task of its own, as a real worker does.
 */
const settle = async () => {
  await flushMacrotask();
  await flushMacrotask();
};

// EVERY test runs on a fake clock, never the real one (2026-10-20). A call a test leaves up has a
// 5 s path check armed on `window.setTimeout`: on the real clock it FIRED seconds later, inside
// whichever test happened to be running, ended its service and wrote a "call end" worker report
// into a neighbour's `appendLog` (1 run in ~15 failed 'owes no report for a call that never
// connected'). A fake clock is thrown away with its test, so nothing outlives it. `setTimeout` only:
// the harness's own yields (`flushMacrotask`) hold the real one.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  server.ringTimeoutMs = 60_000;
  server.initiateStatus = 200;
  server.iceStatus = 200;
  server.iceTurn = { status: 'available' };
  server.ringStatus = 200;
  server.roomTokenStatus = 200;
  server.ringHold = null;
  server.tokenHold = null;
  server.seats = null;
  server.ongoing = null;
  server.mode = null;
  server.answeredOnRing = [];
  server.answeredOnRingStatus = 200;
  workerAnswers.groupKeys = null;
  workerAnswers.added = [];
  workerAnswers.commands = [];
  workerAnswers.rollAnswer = 'ok';
  FakeTransform.made = [];
  workerAnswers.report = { sender: 250, receiver: 251 };
  workerAnswers.terminated = 0;
  workerAnswers.video = { sender: 0, receiver: 0 };
  workerAnswers.reads = [];
  workerAnswers.keys = null;
  workerAnswers.keysHold = null;
  order.length = 0;
  FakeSocket.instances = [];
  FakePeerConnection.instances = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
  vi.stubGlobal('RTCRtpScriptTransform', FakeTransform);
  vi.stubGlobal('RTCIceCandidate', class {});
  vi.stubGlobal(
    'MediaStream',
    class {
      tracks: unknown[] = [];
      getTracks() {
        return this.tracks;
      }
      addTrack(t: unknown) {
        this.tracks.push(t);
      }
    }
  );
  cameras.length = 0;
  vi.stubGlobal('RTCRtpReceiver', { getCapabilities: () => ({ codecs: VIDEO_CODECS }) });
  vi.stubGlobal(
    'RTCRtpTransceiver',
    class {
      setCodecPreferences() {}
    }
  );
  stubMedia();
});

/** The engine's video codecs: H.264 FIRST, as WebKit lists them - VP8 must be chosen, not found. */
const VIDEO_CODECS = [
  { mimeType: 'video/H264', clockRate: 90000 },
  { mimeType: 'video/VP8', clockRate: 90000 },
  { mimeType: 'video/rtx', clockRate: 90000 },
];

type FakeCam = {
  kind: 'video';
  id: string;
  stop: ReturnType<typeof vi.fn>;
  enabled: boolean;
  readyState: string;
  muted: boolean;
  facing: string;
  getSettings: () => { facingMode: string };
  onended?: (() => void) | null;
  onunmute?: (() => void) | null;
};
/** Every camera capture the service opened, in order. */
const cameras: FakeCam[] = [];

/** The microphone stream; the service ADDS the camera track to it, as to the browser's. */
function fakeMicStream() {
  const tracks: { kind: string }[] = [fakeTrack()];
  return {
    getTracks: () => tracks.slice(),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    addTrack: (t: { kind: string }) => tracks.push(t),
    removeTrack: (t: { kind: string }) => {
      const i = tracks.indexOf(t);
      if (i >= 0) tracks.splice(i, 1);
    },
  };
}

/**
 * `getUserMedia`: the microphone, or a camera of the facing asked (`exact` refused when
 * `refuseFacing` names it); `cameraCount` video inputs listed.
 */
function stubMedia(opts: { refuseFacing?: string; cameraCount?: number } = {}) {
  vi.stubGlobal('navigator', {
    ...navigator,
    mediaDevices: {
      getUserMedia: vi.fn(async (c: MediaStreamConstraints) => {
        if (!c.video) return fakeMicStream();
        const fm = (c.video as MediaTrackConstraints).facingMode as {
          exact?: string;
          ideal?: string;
        };
        const facing = fm.exact ?? fm.ideal ?? 'user';
        if (fm.exact && fm.exact === opts.refuseFacing) throw new Error('OverconstrainedError');
        const cam: FakeCam = {
          kind: 'video',
          id: `cam-${cameras.length + 1}`,
          stop: vi.fn(),
          enabled: true,
          readyState: 'live',
          muted: false,
          facing,
          getSettings: () => ({ facingMode: facing }),
        };
        cameras.push(cam);
        return { getVideoTracks: () => [cam] };
      }),
      enumerateDevices: vi.fn(async () =>
        Array.from({ length: opts.cameraCount ?? 2 }, () => ({ kind: 'videoinput' }))
      ),
    },
  });
}

afterEach(() => {
  resetOwnMembershipCommitForTest();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Starts a call as the caller and returns its signalling socket, opened and joined. */
async function callerJoined(service: CallService) {
  const started = service.startCall('group-1', false);
  await settle();
  const ws = FakeSocket.instances[0];
  ws.open();
  ws.deliver({ type: 'Joined', room_id: 'room-1' });
  await started;
  return ws;
}

describe('a peer-to-peer call, client side', () => {
  it('opens the signalling socket with a single-use ticket, never the access token, when the mint succeeds', async () => {
    ticketMint.answer = 'call-ticket';
    const ws = await callerJoined(new CallService(fakeMls));
    expect(ws.url).toMatch(/\/api\/call\?ticket=call-ticket$/);
    expect(ws.url).not.toContain('session-token');
  });

  it('opens NO signalling socket when the mint failed, and never puts the access token in the URL', async () => {
    ticketMint.fail = true;
    try {
      FakeSocket.instances.length = 0;
      const service = new CallService(fakeMls);
      const started = service.startCall('group-1', false).catch((e: unknown) => e);
      await settle();
      expect(await started).toMatchObject({ name: 'SocketTicketMintError', reason: 'status' });
      expect(FakeSocket.instances).toHaveLength(0);
    } finally {
      ticketMint.fail = false;
    }
  });

  it('refuses on an engine that cannot encrypt, before any request', async () => {
    vi.stubGlobal('RTCRtpScriptTransform', undefined);
    const service = new CallService(fakeMls);
    const { apiFetch } = await import('$lib/utils/apiFetch');
    vi.mocked(apiFetch).mockClear();

    await expect(service.startCall('group-1', false)).rejects.toBeInstanceOf(
      CallE2eUnsupportedError
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(get(service.callState)).toBe('idle');
  });

  it('seals no invite, and asks the server for no room, while its own membership commit is in flight', async () => {
    // The 2026-12-10 reproduction: a call dialled right after the add dialog closed sealed its
    // invite at the epoch BEFORE the add, where the new member was not a member. The invite is
    // sealed after the commit's end, in an order no clock decides.
    const service = new CallService(fakeMls);
    const { apiFetch } = await import('$lib/utils/apiFetch');
    vi.mocked(apiFetch).mockClear();
    vi.mocked(fakeMls.sendMessage).mockClear();
    const lower = holdOwnMembershipCommit('group-1');
    const started = service.startCall('group-1', false);
    await settle();
    expect(apiFetch).not.toHaveBeenCalled();
    expect(fakeMls.sendMessage).not.toHaveBeenCalled();
    lower();
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });
    await started;
    expect(apiFetch).toHaveBeenCalled();
    expect(fakeMls.sendMessage).toHaveBeenCalled();
  });

  it('a hangup during the wait abandons the setup: no room, no ring, no frame', async () => {
    // The hold must never trap the person: ending the call is immediate, and the setup that wakes
    // afterwards finds its call over (`assertSetupLive`).
    const service = new CallService(fakeMls);
    const { apiFetch } = await import('$lib/utils/apiFetch');
    vi.mocked(apiFetch).mockClear();
    vi.mocked(fakeMls.sendMessage).mockClear();
    const lower = holdOwnMembershipCommit('group-1');
    const started = service.startCall('group-1', false);
    await settle();
    service.endCall(true, 'cancelled');
    lower();
    await started;
    await settle();
    expect(apiFetch).not.toHaveBeenCalled();
    expect(fakeMls.sendMessage).not.toHaveBeenCalled();
    expect(['ended', 'idle']).toContain(get(service.callState));
  });

  it('joins a p2p room with its room token, and builds its peer connection during the ring, offering nothing before PeerReady', async () => {
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);

    expect(ws.sent[0]).toEqual({
      type: 'Join',
      room_id: 'room-1',
      room_token: RT1,
      mode: 'p2p',
    });
    expect(get(service.callState)).toBe('calling');
    // Built before the ring, gathering its candidates while the callee has not answered yet.
    expect(FakePeerConnection.instances).toHaveLength(1);
    const pc = FakePeerConnection.instances[0];
    expect(pc.config.iceCandidatePoolSize).toBe(1);
    // The transforms are on, in the task that created the transceiver, as for any build.
    expect(pc.senders[0].transform).toBeInstanceOf(FakeTransform);
    expect(pc.senders[0].late).toBeUndefined();
    // The engine asks for a negotiation: nothing is offered to a room with nobody in it.
    await pc.onnegotiationneeded!();
    await settle();
    expect(ws.framesOfType('Offer')).toHaveLength(0);
    expect(pc.localDescription).toBeNull();

    // The callee joins: the SAME peer connection is adopted and offers at once.
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    expect(FakePeerConnection.instances).toHaveLength(1);
    expect(pc.closed).toBe(false);
    expect(ws.framesOfType('Offer')).toHaveLength(1);
  });

  /** Every way a ring ends before anyone answered closes the peer connection it built. */
  describe('the peer connection built during the ring is closed on every exit', () => {
    async function ringingCaller() {
      const service = new CallService(fakeMls);
      const ws = await callerJoined(service);
      const pc = FakePeerConnection.instances[0];
      expect(pc.closed).toBe(false);
      return { service, ws, pc };
    }

    it('the caller hangs up during the ring - closed at once, before the ended summary', async () => {
      const { service, pc } = await ringingCaller();
      service.endCall();
      expect(get(service.callState)).toBe('ended');
      expect(pc.closed).toBe(true);
    });

    it('the ring window closes unanswered', async () => {
      const { service, pc } = await ringingCaller();
      await vi.advanceTimersByTimeAsync(server.ringTimeoutMs);
      expect(pc.closed).toBe(true);
      expect(get(service.callState)).not.toBe('calling');
    });

    it('a callee who answered on the native ring holds the ring for the time the server says, then it is missed', async () => {
      const { service, pc } = await ringingCaller();
      server.answeredOnRing = [30_000, null];
      await vi.advanceTimersByTimeAsync(server.ringTimeoutMs);
      expect(get(service.callState)).toBe('calling');
      expect(pc.closed).toBe(false);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(get(service.callState)).toBe('calling');
      await vi.advanceTimersByTimeAsync(1);
      expect(get(service.callState)).not.toBe('calling');
      expect(pc.closed).toBe(true);
      expect(order.filter((o) => o === 'api:/api/calls/answered-on-ring')).toHaveLength(2);
    });

    it('a failed answered-on-ring read is no answer: the call ends missed', async () => {
      const { service, pc } = await ringingCaller();
      server.answeredOnRing = [30_000];
      server.answeredOnRingStatus = 503;
      await vi.advanceTimersByTimeAsync(server.ringTimeoutMs);
      expect(get(service.callState)).not.toBe('calling');
      expect(pc.closed).toBe(true);
    });

    it('the callee declines (its hangup)', async () => {
      const { service, pc } = await ringingCaller();
      await service.handleCallSignal(
        'peer@example.org',
        'group-1',
        {
          callId: 'room-1',
          hangup: true,
          deviceId: 'device-2',
          endReason: canari.CallEndReason.CALL_END_REASON_DECLINED,
        },
        'me@example.org',
        'device-1'
      );
      expect(pc.closed).toBe(true);
    });

    it('the callee is busy', async () => {
      const { service, pc } = await ringingCaller();
      await service.handleCallSignal(
        'peer@example.org',
        'group-1',
        { callId: 'room-1', busy: true, deviceId: 'device-2' },
        'me@example.org',
        'device-1'
      );
      expect(pc.closed).toBe(true);
    });

    it('the relay refuses the seat mid-ring', async () => {
      const { service, ws, pc } = await ringingCaller();
      ws.deliver({ type: 'Refused', reason: 'room closed' });
      await settle();
      expect(get(service.callState)).not.toBe('calling');
      expect(pc.closed).toBe(true);
    });

    it('the ring request itself fails after the peer connection was built', async () => {
      server.ringStatus = 503;
      const service = new CallService(fakeMls);
      const started = service.startCall('group-1', false);
      await settle();
      FakeSocket.instances[0].open();
      FakeSocket.instances[0].deliver({ type: 'Joined', room_id: 'room-1' });
      await expect(started).rejects.toThrow();
      expect(FakePeerConnection.instances).toHaveLength(1);
      expect(FakePeerConnection.instances[0].closed).toBe(true);
    });

    it('the call ends while the peer connection is being built - nothing outlives it', async () => {
      const service = new CallService(fakeMls);
      const started = service.startCall('group-1', false);
      await settle();
      FakeSocket.instances[0].open();
      // The join resolves the socket wait; the build runs next - the hangup lands in between.
      FakeSocket.instances[0].deliver({ type: 'Joined', room_id: 'room-1' });
      service.endCall();
      await started;
      await settle();
      for (const pc of FakePeerConnection.instances) expect(pc.closed).toBe(true);
    });
  });

  it('as initiator, goes direct-first with the TURN servers and offers on negotiationneeded', async () => {
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);

    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    const pc = FakePeerConnection.instances[0];
    expect(pc.config.iceTransportPolicy).toBe('all');
    expect(CALL_ICE_TRANSPORT_POLICY).toBe('all');
    expect(pc.config.iceServers).toEqual(ICE);
    // The E2E transform is on every sender before any offer exists.
    expect(pc.senders).toHaveLength(1);
    expect(pc.senders[0].transform).toBeInstanceOf(FakeTransform);
    expect((pc.senders[0].transform as FakeTransform).options.side).toBe('sender');
    // And on the RECEIVER of the same transceiver, before negotiation: Chrome 155 delivers no
    // frame to a receiver transform attached later, in `ontrack` (measured 2026-10-17).
    expect((pc.receivers[0].transform as FakeTransform).options.side).toBe('receiver');
    // Both in the TASK that created them: one task later Chromium short-circuits them for good.
    expect(pc.senders[0].late).toBeUndefined();
    expect(pc.receivers[0].late).toBeUndefined();

    await pc.onnegotiationneeded!();
    const offers = ws.framesOfType('Offer');
    expect(offers).toHaveLength(1);
    expect(JSON.parse(offers[0].sdp as string).type).toBe('offer');
    // The first offer is a milestone of the in-app log, once; a renegotiation is not a second one.
    expect(milestones.mock.calls.filter(([r]) => r === 'first offer sent')).toHaveLength(1);
    await pc.onnegotiationneeded!();
    expect(milestones.mock.calls.filter(([r]) => r === 'first offer sent')).toHaveLength(1);

    ws.deliver({ type: 'Answer', sdp: JSON.stringify({ type: 'answer', sdp: 'v=0 answer' }) });
    await settle();
    expect(pc.remoteDescription?.type).toBe('answer');
  });

  it('as the polite side, never opens and answers the initiator offer', async () => {
    const service = new CallService(fakeMls);
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      {
        callId: 'room-1',
        offerSdp: 'START',
        hasVideo: false,
        deviceId: 'device-2',
        ringTimeoutMs: 60_000,
      },
      'me@example.org',
      'device-1'
    );
    const accepted = service.acceptCall('group-1', 'room-1');
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });
    await accepted;
    expect(ws.sent[0]).toMatchObject({ type: 'Join', room_token: RT2, mode: 'p2p' });

    ws.deliver({ type: 'PeerReady', initiator: false });
    await settle();
    const pc = FakePeerConnection.instances[0];
    await pc.onnegotiationneeded!();
    expect(ws.framesOfType('Offer')).toHaveLength(0);

    ws.deliver({ type: 'Offer', sdp: JSON.stringify({ type: 'offer', sdp: 'v=0 offer' }) });
    await settle();
    const answers = ws.framesOfType('Answer');
    expect(answers).toHaveLength(1);
    expect(JSON.parse(answers[0].sdp as string).type).toBe('answer');
  });

  it('ends the call when the other party leaves the room', async () => {
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();

    ws.deliver({ type: 'PeerLeft' });
    await settle();
    expect(['ended', 'idle']).toContain(get(service.callState));
  });

  it('fails at once on a refused join instead of waiting out the timeout', async () => {
    const service = new CallService(fakeMls);
    const started = service.startCall('group-1', false);
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Refused', reason: 'room-full' });
    await expect(started).rejects.toThrow('room-full');
  });

  it('rebuilds the peer connection when the other device is replaced', async () => {
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();

    expect(FakePeerConnection.instances).toHaveLength(2);
    expect(FakePeerConnection.instances[0].closed).toBe(true);
  });
});

/**
 * The ring window (F2). Its length comes from the server's `initiate` answer and travels to the
 * callee inside the invite; these tests shrink it to a few milliseconds and wait for the timer as
 * an EVENT - registered before the wait, shorter than it - never asserting a wall clock.
 */
describe('what the call UI reads: the connected moment', () => {
  it('stamps connectedAt once, on the first connected, and a recovery does not restart it', async () => {
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    const pc = FakePeerConnection.instances[0];
    expect(get(service.connectedAt)).toBeNull();

    pc.setConnection('connected');
    const first = get(service.connectedAt);
    expect(first).not.toBeNull();
    expect(get(service.callState)).toBe('incall');

    pc.setConnection('disconnected');
    pc.setConnection('connected');
    // A recovery does not restart the timer.
    expect(get(service.connectedAt)).toBe(first);

    service.endCall();
    expect(get(service.callState)).toBe('ended');
    expect(get(service.endedAt)).not.toBeNull();
  });
});

describe('the E2E worker report (2026-10-19)', () => {
  // An engine whose sender and receiver define `transform` natively, as Chromium and WebKit do.
  class WithTransform {
    get transform() {
      return null;
    }
    /** The receiver's codec list (`RTCRtpReceiver.getCapabilities`), H.264 first as on WebKit. */
    static getCapabilities() {
      return { codecs: VIDEO_CODECS };
    }
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('RTCRtpSender', WithTransform);
    vi.stubGlobal('RTCRtpReceiver', WithTransform);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The worker's evidence that a transform of `epoch` is in the path (its first good frame). */
  function inPath(side: 'sender' | 'receiver', epoch: number) {
    const data = { type: 'inPath', side, epoch, mediaKind: 'audio' };
    workerAnswers.last?.onmessage?.({ data } as MessageEvent);
  }

  /** Our camera goes on (`toggleVideo`), with a fake capture; returns its track. */
  async function turnCameraOn(service: CallService) {
    await service.toggleVideo();
    return cameras[cameras.length - 1];
  }

  async function connectedCall() {
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    FakePeerConnection.instances[0].setConnection('connected');
    const lines = () => vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
    return { service, pc: FakePeerConnection.instances[0], lines };
  }

  it('logs ONE report 5 s after connected and one at the end, then stops the worker', async () => {
    const { service, pc, lines } = await connectedCall();
    // Audio flows both ways: the check is conclusive and does not re-arm.
    pc.inboundPackets = 300;
    pc.outboundPackets = 300;
    await vi.advanceTimersByTimeAsync(5_000);
    // A recovery does not schedule a second one.
    pc.setConnection('disconnected');
    pc.setConnection('connected');
    await vi.advanceTimersByTimeAsync(10_000);
    const reports = () => lines().filter((l) => l.includes('E2E worker report'));
    expect(reports()).toHaveLength(1);
    expect(reports()[0]).toContain('(5 s after connected)');
    expect(reports()[0]).toContain('frames in sender=250 receiver=251');
    expect(reports()[0]).not.toContain('ERROR');

    service.endCall();
    // The call summary stays 1.5 s; the cleanup after it asks the worker, THEN stops it.
    await vi.advanceTimersByTimeAsync(1_499);
    expect(workerAnswers.terminated).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(reports()).toHaveLength(2);
    expect(reports()[1]).toContain('(call end, call=room-1)');
    expect(workerAnswers.terminated).toBe(1);
  });

  it('accuses the bridge when the worker never answers, and still stops it', async () => {
    workerAnswers.report = null;
    const { service, lines } = await connectedCall();
    await vi.advanceTimersByTimeAsync(5_000 + 1_500);
    expect(lines()).toContain(
      '[Call] ERROR E2E worker report (5 s after connected): the worker did not answer in 1500 ms - its messages do not reach this thread'
    );
    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500 + 1_500);
    expect(workerAnswers.terminated).toBe(1);
  });

  it('names a receiver transform that was never fed a frame', async () => {
    workerAnswers.report = { sender: 250, receiver: 0 };
    const { lines } = await connectedCall();
    await vi.advanceTimersByTimeAsync(5_000);
    const line = lines().find((l) => l.includes('E2E worker report'));
    expect(line?.startsWith('[Call] ERROR E2E worker report')).toBe(true);
    expect(line).toContain('no frame reached the RECEIVER transform');
  });

  it('ENDS a call whose media flowed around the transform, typed, and never claims E2E (CALL-E2E-BYPASS-MI9T)', async () => {
    // The Mi 9T's reading of 2026-10-20: transformers on both sides, not one frame, packets flowing.
    workerAnswers.report = { sender: 0, receiver: 0 };
    const { service, pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 248;
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    // The codec read (3 s) also reads stats: only the path check's own reads are compared.
    await vi.advanceTimersByTimeAsync(4_999);
    workerAnswers.reads = [];
    await vi.advanceTimersByTimeAsync(1);
    // The first reading is the proof's baseline: packets with no frame YET are too young to judge.
    expect(workerAnswers.reads).toEqual(['stats', 'report']);
    expect(get(service.callState)).toBe('incall');
    expect(
      lines().some((l) =>
        l.startsWith(
          '[Call] E2E path check (5 s after connected): not yet judged: sender:audio carried packets, no frame yet, receiver:audio carried packets, no frame yet'
        )
      )
    ).toBe(true);

    pc.outboundPackets = 500;
    pc.inboundPackets = 496;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines()).toContain(
      '[Call] ERROR E2E path check (re-check): media flowed AROUND the transform on sender:audio and receiver:audio (previous check packets sent audio=250 video=0 received audio=248 video=0; now packets sent audio=500 video=0 received audio=496 video=0; frames sender:audio=0 receiver:audio=0)'
    );
    expect(lines()).toContain('[Call] terminal failure: E2E transform bypassed - ending call');
    expect(vi.mocked(showToast)).toHaveBeenCalledWith(m.call_e2e_bypassed(), 'error');
    expect(get(service.callState)).toBe('ended');
    expect(get(service.e2eProven)).toBe(false);
  });

  it('keeps a call whose transforms carry the media, and proves E2E from the worker alone', async () => {
    const { service, pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    const epoch = workerAnswers.epoch;
    inPath('sender', epoch);
    // One side seen is not the claim: the peer's frames must decrypt too.
    expect(get(service.e2eProven)).toBe(false);
    inPath('receiver', epoch);
    expect(get(service.e2eProven)).toBe(true);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines()).toContain(
      '[Call] E2E path check (5 s after connected): PASS - all media went through the E2E transform (packets sent audio=250 video=0 received audio=251 video=0)'
    );
    expect(get(service.callState)).toBe('incall');

    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    // The claim belongs to ONE call.
    expect(get(service.e2eProven)).toBe(false);
  });

  it('ignores evidence from a stale transform: an old epoch never proves the current call', async () => {
    const { service, lines } = await connectedCall();
    const epoch = workerAnswers.epoch;
    inPath('sender', epoch - 1);
    inPath('receiver', epoch - 1);
    expect(get(service.e2eProven)).toBe(false);
    expect(lines().some((l) => l.includes('from a stale transform'))).toBe(true);
  });

  it('a REBUILT peer connection loses the claim and gets its own path check', async () => {
    const { service, pc, lines } = await connectedCall();
    const first = workerAnswers.epoch;
    inPath('sender', first);
    inPath('receiver', first);
    expect(get(service.e2eProven)).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);

    // The other device was replaced: the relay pairs us again, a new peer connection is built.
    const ws = FakeSocket.instances[0];
    ws.deliver({ type: 'PeerReady', initiator: true });
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    expect(pc.closed).toBe(true);
    expect(get(service.e2eProven)).toBe(false);
    const rebuilt = FakePeerConnection.instances[1];
    expect(workerAnswers.epoch).toBeGreaterThan(first);
    // The dead one's evidence lends nothing; the new one is checked on its own frames.
    inPath('sender', first);
    expect(get(service.e2eProven)).toBe(false);
    rebuilt.setConnection('connected');
    rebuilt.outboundPackets = 120;
    await vi.advanceTimersByTimeAsync(5_000);
    const checks = lines().filter((l) => l.includes('E2E path check (5 s after connected)'));
    expect(checks).toHaveLength(2);
  });

  it('a transceiver the peer created gets BOTH transforms in ontrack, and the camera goes on a FRESH one', async () => {
    const { service, pc, lines } = await connectedCall();
    // The peer turns its camera on: its offer carries a new video m-line.
    const created = pc.remoteOfferAdds('video');
    expect((created.receiver.transform as FakeTransform).options.side).toBe('receiver');
    // Its SENDER too, in the same task: reused bare later, Chromium would have short-circuited it.
    expect((created.sender.transform as FakeTransform).options.side).toBe('sender');
    expect(created.sender.late).toBeUndefined();
    expect(created.receiver.late).toBeUndefined();
    expect(lines().filter((l) => l.includes('receiver transform attached'))).toHaveLength(1);

    // Our camera: a NEW transceiver, both transforms in its creating task - never the reused one.
    const camTrack = await turnCameraOn(service);
    expect(pc.reusedByAddTrack).toBe(0);
    const cam = pc.senders.find((x) => x.track === camTrack)!;
    expect(cam).not.toBe(created.sender);
    expect((cam.transform as FakeTransform).options.side).toBe('sender');
    expect(cam.late).toBeUndefined();
  });

  it('checks the camera on its own: a video sender that carried packets and no frame ends the call', async () => {
    const { service, pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(get(service.callState)).toBe('incall');

    await turnCameraOn(service);
    pc.videoOutboundPackets = 120;
    // The peer's camera is off: our video m-line receives nothing.
    pc.directions.set(pc.senders.length - 1, 'sendonly');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(get(service.callState)).toBe('incall');
    pc.videoOutboundPackets = 240;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines()).toContain(
      '[Call] ERROR E2E path check (re-check): media flowed AROUND the transform on sender:video (previous check packets sent audio=250 video=120 received audio=251 video=0; now packets sent audio=250 video=240 received audio=251 video=0; frames sender:video=0)'
    );
    expect(get(service.callState)).toBe('ended');
  });

  it('never ends a healthy call for a peer camera whose first frame is still in flight (review of #2159)', async () => {
    const { service, pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    // The peer turns its camera on 3 s after connected: its check JOINS the pending one.
    await vi.advanceTimersByTimeAsync(3_000);
    pc.remoteOfferAdds('video');
    // Its first packets are counted, its first frame is not complete yet.
    pc.videoInboundPackets = 12;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(
      lines().some((l) =>
        l.startsWith(
          '[Call] E2E path check (5 s after connected, after a new video m-line): not yet judged: receiver:video carried packets, no frame yet'
        )
      )
    ).toBe(true);
    expect(get(service.callState)).toBe('incall');

    // The frame went through the receiver transform: conclusive, nothing ended.
    workerAnswers.video = { sender: 0, receiver: 30 };
    pc.videoInboundPackets = 400;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines()).toContain(
      '[Call] E2E path check (re-check): PASS - all media went through the E2E transform (packets sent audio=250 video=0 received audio=251 video=400)'
    );
    expect(get(service.callState)).toBe('incall');
  });

  describe("an audio-only build judges the peer's HIDDEN video like any other (B0 of the calls plan)", () => {
    // The fakes say what the worker counts; whether WebKit and Chromium FEED a receiver transform
    // whose track has no sink is a phone reading (calls.md, B0; device-verification CALL-L1 row 13).
    beforeEach(() => {
      features.CALLS_VIDEO_ENABLED = false;
    });
    afterEach(() => {
      features.CALLS_VIDEO_ENABLED = true;
    });

    it('frames through the receiver transform: conclusive, the call goes on, nothing is shown', async () => {
      const { service, pc, lines } = await connectedCall();
      pc.outboundPackets = 250;
      pc.inboundPackets = 251;
      await vi.advanceTimersByTimeAsync(5_000);
      pc.remoteOfferAdds('video');
      workerAnswers.video = { sender: 0, receiver: 30 };
      pc.videoInboundPackets = 400;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(lines()).toContain(
        '[Call] E2E path check (after a new video m-line): PASS - all media went through the E2E transform (packets sent audio=250 video=0 received audio=251 video=400)'
      );
      expect(get(service.callState)).toBe('incall');
      const shown = get(service.remoteStream)?.getTracks() ?? [];
      expect(shown.some((t) => (t as MediaStreamTrack).kind === 'video')).toBe(false);
    });

    it('packets and never a frame: still ENDED as media around the transform, hidden or not', async () => {
      const { service, pc, lines } = await connectedCall();
      pc.outboundPackets = 250;
      pc.inboundPackets = 251;
      await vi.advanceTimersByTimeAsync(5_000);
      pc.remoteOfferAdds('video');
      pc.videoInboundPackets = 120;
      await vi.advanceTimersByTimeAsync(5_000);
      pc.videoInboundPackets = 240;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(
        lines().some(
          (l) =>
            l.startsWith('[Call] ERROR E2E path check') &&
            l.includes('AROUND the transform on receiver:video')
        )
      ).toBe(true);
      expect(get(service.callState)).not.toBe('incall');
    });
  });

  it('re-checks a camera whose negotiation outlasted the check, and catches its bypass then (review S1)', async () => {
    const { service, pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    await vi.advanceTimersByTimeAsync(5_000);
    const camTrack = await turnCameraOn(service);
    const cam = pc.senders.findIndex((x) => x.track === camTrack);
    // The answer has not come back when the check runs: zero video packets proves nothing.
    pc.directions.set(cam, null);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines()).toContain(
      '[Call] E2E path check (after the camera was added): not yet judged: video m-line not negotiated yet (packets sent audio=250 video=0 received audio=251 video=0) - re-checking, at most 6 times'
    );
    expect(get(service.callState)).toBe('incall');

    // Negotiated, sending only (the peer's camera is off), packets and no frame through its
    // transform: too young once, then a bypass against that reading.
    pc.directions.set(cam, 'sendonly');
    pc.videoOutboundPackets = 120;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(get(service.callState)).toBe('incall');
    pc.videoOutboundPackets = 240;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(
      lines().some((l) =>
        l.startsWith(
          '[Call] ERROR E2E path check (re-check): media flowed AROUND the transform on sender:video'
        )
      )
    ).toBe(true);
    expect(get(service.callState)).toBe('ended');
  });

  it('stops re-checking after its budget, withdraws the claim, and re-checks when media starts (review of #2159)', async () => {
    const { service, pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    const epoch = workerAnswers.epoch;
    inPath('sender', epoch);
    inPath('receiver', epoch);
    await vi.advanceTimersByTimeAsync(5_000);
    const camTrack = (await turnCameraOn(service)) as { onunmute?: (() => void) | null };
    pc.directions.set(pc.senders.length - 1, null);
    await vi.advanceTimersByTimeAsync(5_000 * (CALL_E2E_PATH_RECHECKS + 1));
    // ONE line for an unchanged verdict, not one per re-check.
    expect(lines().filter((l) => l.includes('not yet judged'))).toHaveLength(1);
    expect(lines()).toContain(
      `[Call] WARN E2E path check (re-check): still not judged after ${CALL_E2E_PATH_RECHECKS} re-checks (video m-line not negotiated yet; packets sent audio=250 video=0 received audio=251 video=0) - waiting for media to start`
    );
    expect(get(service.e2eProven)).toBe(false);
    // The re-checks' reports are not logged: a report per re-check is noise.
    expect(lines().filter((l) => l.includes('E2E worker report (re-check)'))).toHaveLength(0);
    // Nothing more until something starts media.
    const before = lines().length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(
      lines()
        .slice(before)
        .some((l) => l.includes('E2E path check'))
    ).toBe(false);

    // The camera unmutes, negotiated now: conclusive, and the claim comes back.
    pc.directions.delete(pc.senders.length - 1);
    pc.videoOutboundPackets = 100;
    pc.videoInboundPackets = 100;
    workerAnswers.video = { sender: 90, receiver: 90 };
    camTrack.onunmute?.();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines()).toContain(
      '[Call] E2E path check (after the camera unmuted): PASS - all media went through the E2E transform (packets sent audio=250 video=100 received audio=251 video=100)'
    );
    expect(get(service.e2eProven)).toBe(true);
  });

  it('a verdict one check away is never dropped by a spent budget (delta review of #2159)', async () => {
    const { service, pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    await vi.advanceTimersByTimeAsync(5_000);
    await turnCameraOn(service);
    pc.directions.set(pc.senders.length - 1, null);
    // Six re-checks spend the budget on the camera's m-line...
    await vi.advanceTimersByTimeAsync(5_000 * CALL_E2E_PATH_RECHECKS);
    // ...and the check that would exhaust it sees video packets with no frame through the transform.
    pc.videoInboundPackets = 50;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines().some((l) => l.includes('still not judged after'))).toBe(false);
    pc.videoInboundPackets = 300;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(
      lines().some((l) =>
        l.startsWith(
          '[Call] ERROR E2E path check (re-check): media flowed AROUND the transform on receiver:video'
        )
      )
    ).toBe(true);
    expect(get(service.callState)).toBe('ended');
  });

  it('an INITIAL local track unmuting re-checks, as the mid-call camera does (delta review of #2159)', async () => {
    const { service, pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    await vi.advanceTimersByTimeAsync(5_000);
    await turnCameraOn(service);
    pc.directions.set(pc.senders.length - 1, null);
    await vi.advanceTimersByTimeAsync(5_000 * (CALL_E2E_PATH_RECHECKS + 1));
    pc.directions.delete(pc.senders.length - 1);
    pc.videoOutboundPackets = 100;
    pc.videoInboundPackets = 100;
    workerAnswers.video = { sender: 90, receiver: 90 };
    const mic = pc.senders[0].track as { onunmute?: (() => void) | null };
    expect(typeof mic.onunmute).toBe('function');
    mic.onunmute?.();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines()).toContain(
      '[Call] E2E path check (after the local audio unmuted): PASS - all media went through the E2E transform (packets sent audio=250 video=100 received audio=251 video=100)'
    );
  });

  it('unreadable stats withdraw the claim and re-check, as a silent worker does (delta review of #2159)', async () => {
    const { service, pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    const epoch = workerAnswers.epoch;
    inPath('sender', epoch);
    inPath('receiver', epoch);
    pc.statsError = new Error('boom');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines()).toContain(
      '[Call] WARN E2E claim withdrawn (5 s after connected): the stats cannot be read'
    );
    expect(lines()).toContain(
      '[Call] E2E path check (5 s after connected): not yet judged: getStats failed (Error: boom) (no packet counts) - re-checking, at most 6 times'
    );
    expect(get(service.e2eProven)).toBe(false);
    pc.statsError = null;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(get(service.e2eProven)).toBe(true);
  });

  it('accuses a silent worker ONCE per silence, and says when it answers again (delta review of #2159)', async () => {
    const { pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    workerAnswers.report = null;
    await vi.advanceTimersByTimeAsync(3 * (5_000 + 1_500));
    expect(lines().filter((l) => l.includes('the worker did not answer in'))).toHaveLength(1);
    workerAnswers.report = { sender: 250, receiver: 251 };
    await vi.advanceTimersByTimeAsync(5_000);
    // Said ONCE, by whichever request it answers first: a path re-check or a `[CALL_REPORT]` tick
    // (both ask the same worker, and the silence is the worker's, not one asker's).
    expect(
      lines().filter((l) => /^\[Call\] E2E worker report \(.+\): the worker answers again$/.test(l))
    ).toHaveLength(1);
  });

  it('a negotiation reaching stable re-checks media the last check could not judge', async () => {
    const { service, pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    await vi.advanceTimersByTimeAsync(5_000);
    await turnCameraOn(service);
    pc.directions.set(pc.senders.length - 1, null);
    await vi.advanceTimersByTimeAsync(5_000 * (CALL_E2E_PATH_RECHECKS + 1));
    // The answer lands: the m-line is negotiated and the camera's frames go through its transform.
    pc.directions.delete(pc.senders.length - 1);
    pc.videoOutboundPackets = 100;
    pc.videoInboundPackets = 100;
    workerAnswers.video = { sender: 90, receiver: 90 };
    pc.signalingState = 'stable';
    (pc.onsignalingstatechange as unknown as () => void)();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines()).toContain(
      '[Call] E2E path check (after signalling reached stable): PASS - all media went through the E2E transform (packets sent audio=250 video=100 received audio=251 video=100)'
    );
    expect(get(service.callState)).toBe('incall');
  });

  it('keeps the EARLIEST deadline: a later trigger joins the pending check, never postpones it (review S2)', async () => {
    const { service, pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    await vi.advanceTimersByTimeAsync(3_000);
    await turnCameraOn(service);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(
      lines().some((l) =>
        l.startsWith('[Call] E2E path check (5 s after connected, after the camera was added)')
      )
    ).toBe(true);
  });

  it('names the SENDER when the sender transform is the one that fails in ontrack (review L1)', async () => {
    const { service, pc, lines } = await connectedCall();
    vi.stubGlobal(
      'RTCRtpScriptTransform',
      class extends FakeTransform {
        constructor(worker: unknown, options: { side: string; kind: string; epoch?: number }) {
          if (options.side === 'sender') throw new Error('NotSupportedError');
          super(worker, options);
        }
      }
    );
    pc.remoteOfferAdds('video');
    expect(lines()).toContain(
      '[Call] E2E sender transform failed in ontrack (video): Error: NotSupportedError'
    );
    expect(get(service.callState)).toBe('ended');
  });

  describe('the camera (video, lot 2)', () => {
    const mimes = (t: { codecs: { mimeType: string }[] | null }) =>
      t.codecs?.map((c) => c.mimeType);

    it("holds EVERY video transceiver to VP8, the camera's and the one the peer's offer made", async () => {
      const { service, pc } = await connectedCall();
      const theirs = pc.remoteOfferAdds('video');
      expect(mimes(theirs)).toEqual(['video/VP8', 'video/rtx']);
      const cam = await turnCameraOn(service);
      const mine = pc.getTransceivers().find((t) => t.sender.track === cam)!;
      expect(mimes(mine)).toEqual(['video/VP8', 'video/rtx']);
    });

    it('tells EVERY video transform the codec its transceiver was held to BEFORE it was made - never the frame metadata (WebKit names none, 2026-11-07)', async () => {
      /**
       * Each transform made, with the codec EVERY transceiver held at that moment: matched below
       * to the one transceiver the transform was assigned to, so another transceiver's
       * preferences can never answer for it.
       */
      const made: {
        transform: unknown;
        options: Record<string, unknown>;
        held: Map<unknown, string | undefined>;
      }[] = [];
      const { service, pc } = await connectedCall();
      vi.stubGlobal(
        'RTCRtpScriptTransform',
        class extends FakeTransform {
          constructor(worker: unknown, options: { side: string; kind: string; epoch?: number }) {
            super(worker, options);
            const held = new Map(pc.getTransceivers().map((t) => [t, mimes(t)?.[0]]));
            made.push({ transform: this, options, held });
          }
        }
      );
      const theirs = pc.remoteOfferAdds('video');
      await turnCameraOn(service);
      const cam = pc.getTransceivers().find((t) => t.sender.track?.kind === 'video')!;
      for (const t of [theirs, cam]) {
        for (const end of [t.sender, t.receiver]) {
          const entry = made.find((m) => m.transform === end.transform);
          expect(entry, 'a transform on every video sender and receiver').toBeDefined();
          expect(entry!.options.videoCodec).toBe('video/vp8');
          // ITS transceiver held VP8 when the transform was made.
          expect(entry!.held.get(t)).toBe('video/VP8');
        }
      }
      // The peer's m-line (receiver + armed sender) and the camera's (sender + receiver).
      expect(made.filter((t) => t.options.kind === 'video')).toHaveLength(4);
    });

    // WebKit's frames name no codec, so only the NEGOTIATED codec can show an engine that ignored
    // `setCodecPreferences` (2026-11-07): a report, once per call, at ERROR - never a behaviour.
    it('reports ONCE, at ERROR, a video side whose negotiated codec is not the one its transform frames', async () => {
      const { service, pc, lines } = await connectedCall();
      const theirs = pc.remoteOfferAdds('video');
      const settle = () => {
        pc.signalingState = 'stable';
        (pc.onsignalingstatechange as unknown as () => void)();
      };
      theirs.receiver.negotiated = [{ mimeType: 'video/VP8' }, { mimeType: 'video/rtx' }];
      settle();
      expect(lines().filter((l) => l.includes('ERROR E2E report'))).toEqual([]);

      theirs.receiver.negotiated = [{ mimeType: 'video/H264' }, { mimeType: 'video/rtx' }];
      settle();
      settle();
      expect(lines().filter((l) => l.includes('ERROR E2E report'))).toEqual([
        `[Call] ERROR E2E report: the video receiver (mid -) negotiated video/H264, transform frames video/vp8 - its frames cannot decode`,
      ]);
      // A report only: the transform the receiver carries is the one it was given.
      expect(get(service.callState)).toBe('incall');
    });

    it('OFF stops the capture, empties the SAME sender and goes recvonly; ON hands it a new capture, sendrecv', async () => {
      const { service, pc, lines } = await connectedCall();
      const first = await turnCameraOn(service);
      const t = pc.getTransceivers().find((x) => x.sender.track === first)!;
      const count = pc.senders.length;

      await service.toggleVideo();
      expect(first.stop).toHaveBeenCalled();
      expect(t.sender.track).toBeNull();
      expect(t.direction).toBe('recvonly');
      expect(get(service.isVideoOff)).toBe(true);
      expect(lines()).toContain(
        '[Call] camera off (turned off) - sender emptied, recvonly (renegotiating)'
      );

      const second = await turnCameraOn(service);
      expect(second).not.toBe(first);
      // The same transceiver and its transform: no new m-line, no transform to attach late.
      expect(pc.senders.length).toBe(count);
      expect(t.sender.track).toBe(second);
      expect(t.direction).toBe('sendrecv');
      expect(t.sender.late).toBeUndefined();
      expect(get(service.isVideoOff)).toBe(false);
    });

    it('switches to the other camera on the same sender, the old capture stopped first', async () => {
      const { service, pc } = await connectedCall();
      const front = await turnCameraOn(service);
      const t = pc.getTransceivers().find((x) => x.sender.track === front)!;
      expect(get(service.canSwitchCamera)).toBe(true);

      await service.switchCamera();
      const back = cameras[cameras.length - 1];
      expect(front.stop).toHaveBeenCalled();
      expect(back.facing).toBe('environment');
      expect(t.sender.track).toBe(back);
      expect(get(service.cameraFacing)).toBe('environment');
    });

    it('a switch that cannot open the other camera leaves the camera OFF, said and logged', async () => {
      const { service, pc, lines } = await connectedCall();
      const front = await turnCameraOn(service);
      const t = pc.getTransceivers().find((x) => x.sender.track === front)!;
      stubMedia({ refuseFacing: 'environment' });
      const { showToast } = await import('$lib/stores/toast.svelte');
      vi.mocked(showToast).mockClear();

      await service.switchCamera();
      expect(front.stop).toHaveBeenCalled();
      expect(t.sender.track).toBeNull();
      expect(t.direction).toBe('recvonly');
      expect(get(service.isVideoOff)).toBe(true);
      expect(showToast).toHaveBeenCalledWith(m.call_camera_switch_failed(), 'error');
      expect(
        lines().some((l) => l.startsWith('[Call] ERROR camera switch to environment failed'))
      ).toBe(true);
    });

    it('offers no switch on a device with one camera', async () => {
      stubMedia({ cameraCount: 1 });
      const { service } = await connectedCall();
      await turnCameraOn(service);
      expect(get(service.canSwitchCamera)).toBe(false);
    });

    it('never opens the camera on an engine that cannot hold video to VP8', async () => {
      vi.stubGlobal('RTCRtpReceiver', {
        getCapabilities: () => ({ codecs: [{ mimeType: 'video/H264', clockRate: 90000 }] }),
      });
      const { service, pc, lines } = await connectedCall();
      const before = pc.senders.length;
      const { showToast } = await import('$lib/stores/toast.svelte');
      vi.mocked(showToast).mockClear();

      await service.toggleVideo();
      expect(cameras).toHaveLength(0);
      expect(pc.senders.length).toBe(before);
      expect(get(service.isVideoOff)).toBe(true);
      expect(showToast).toHaveBeenCalledWith(m.call_camera_unavailable(), 'error');
      expect(lines()).toContain(
        '[Call] ERROR this engine cannot hold video to VP8 - the camera stays off'
      );
    });

    /** The next camera capture waits for `release()`: a permission prompt still up. */
    function holdNextCapture() {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const md = navigator.mediaDevices as unknown as {
        getUserMedia: (c: MediaStreamConstraints) => Promise<unknown>;
      };
      const real = md.getUserMedia;
      md.getUserMedia = async (c) => {
        md.getUserMedia = real;
        await gate;
        return real(c);
      };
      return release;
    }

    it('never adopts a capture that resolves after its call ended - not into the NEXT call', async () => {
      const { service, lines } = await connectedCall();
      const release = holdNextCapture();
      const pending = service.toggleVideo();
      service.endCall();
      await vi.advanceTimersByTimeAsync(1_500);
      // Another call is up before the old prompt answers.
      const next = service.startCall('group-1', false);
      await settle();
      const ws = FakeSocket.instances[FakeSocket.instances.length - 1];
      ws.open();
      ws.deliver({ type: 'Joined', room_id: 'room-2' });
      await next;
      release();
      await pending;
      const cam = cameras[cameras.length - 1];
      expect(cam.stop).toHaveBeenCalled();
      expect(get(service.isVideoOff)).toBe(true);
      expect(
        (
          service as unknown as { localStream: { getVideoTracks: () => unknown[] } }
        ).localStream.getVideoTracks()
      ).toEqual([]);
      expect(lines().some((l) => l.includes('resolved after it ended - capture stopped'))).toBe(
        true
      );
    });

    it('an OFF tapped while the camera is still opening wins: the camera ends OFF', async () => {
      const { service, pc, lines } = await connectedCall();
      const release = holdNextCapture();
      const opening = service.toggleVideo();
      // The button already shows ON's destination; this tap means OFF and is queued, not dropped.
      await service.toggleVideo();
      expect(lines()).toContain(
        '[Call] camera off queued - applied once the running camera operation ends'
      );
      release();
      await opening;
      await settle();
      const cam = cameras[cameras.length - 1];
      expect(cam.stop).toHaveBeenCalled();
      expect(get(service.isVideoOff)).toBe(true);
      const t = pc.getTransceivers().find((x) => x.sender.kind === 'video');
      expect(t?.sender.track ?? null).toBeNull();
    });

    it('the background turns the camera OFF for real and the return turns it ON again - never black frames', async () => {
      const { service, pc } = await connectedCall();
      const first = await turnCameraOn(service);
      const t = pc.getTransceivers().find((x) => x.sender.track === first)!;
      let hidden = true;
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => (hidden ? 'hidden' : 'visible'),
      });
      try {
        document.dispatchEvent(new Event('visibilitychange'));
        await settle();
        expect(first.stop).toHaveBeenCalled();
        expect(first.enabled).toBe(true); // never the black-frame pause
        expect(t.sender.track).toBeNull();
        expect(t.direction).toBe('recvonly');

        hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
        await settle();
        const back = cameras[cameras.length - 1];
        expect(back).not.toBe(first);
        expect(t.sender.track).toBe(back);
        expect(t.direction).toBe('sendrecv');
        expect(get(service.isVideoOff)).toBe(false);
      } finally {
        delete (document as unknown as { visibilityState?: string }).visibilityState;
        // Ended, so its listener cannot answer a later test's `canari:foreground` with a camera.
        service.endCall();
      }
    });

    describe('on Android, where the WebView stays "visible" in the background', () => {
      // MainActivity writes `window.__canariForeground` and dispatches `canari:foreground`; the
      // document never changes (utils/appForeground.ts). The camera must follow THAT signal.
      const win = window as unknown as { __canariForeground?: boolean };
      const announce = (foreground: boolean) => {
        win.__canariForeground = foreground;
        window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground } }));
      };
      // Each test's call is ENDED: a call left up keeps its window listener, and its camera would
      // answer the next test's `canari:foreground` into the shared `cameras` list.
      const live: CallService[] = [];
      const androidCall = async () => {
        const c = await connectedCall();
        live.push(c.service);
        return c;
      };
      afterEach(() => {
        for (const s of live.splice(0)) s.endCall();
        delete win.__canariForeground;
      });

      it('canari:foreground false turns the camera OFF, true turns it ON again', async () => {
        const { service, pc, lines } = await androidCall();
        const first = await turnCameraOn(service);
        const t = pc.getTransceivers().find((x) => x.sender.track === first)!;

        announce(false);
        await settle();
        expect(first.stop).toHaveBeenCalled();
        expect(t.sender.track).toBeNull();
        expect(lines()).toContain(
          '[Call] backgrounded - camera off until the app returns (audio continues)'
        );

        announce(true);
        await settle();
        const back = cameras[cameras.length - 1];
        expect(back).not.toBe(first);
        expect(t.sender.track).toBe(back);
        expect(get(service.isVideoOff)).toBe(false);
      });

      it('a camera the OS ends while the app is off screen comes back at the return', async () => {
        const { service, pc, lines } = await androidCall();
        const first = await turnCameraOn(service);
        const t = pc.getTransceivers().find((x) => x.sender.track === first)!;

        // The OS wins the race: the flag is already false, the event not yet delivered.
        win.__canariForeground = false;
        first.onended?.();
        await settle();
        expect(t.sender.track).toBeNull();
        expect(lines()).toContain(
          '[Call] the system ended the camera of a backgrounded app - on again at return'
        );

        announce(false); // the late event finds the camera off and changes nothing
        await settle();
        announce(true);
        await settle();
        const back = cameras[cameras.length - 1];
        expect(back).not.toBe(first);
        expect(t.sender.track).toBe(back);
      });

      /** The sender's next `replaceTrack` waits for `release()`: an OFF still in flight. */
      function holdNextReplace(sender: {
        replaceTrack: (t: { kind: string } | null) => Promise<void>;
      }) {
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        const real = sender.replaceTrack;
        sender.replaceTrack = async (t) => {
          sender.replaceTrack = real;
          await gate;
          return real(t);
        };
        return release;
      }

      it('the permission dialog pauses the activity: the first camera still ends ON', async () => {
        const { service, pc, lines } = await androidCall();
        const release = holdNextCapture();
        const opening = service.toggleVideo(); // the dialog is up
        announce(false); // MainActivity.onPause - the pause's off is queued behind the ON
        await settle();
        announce(true); // granted: onResume
        await settle();
        expect(lines()).toContain(
          '[Call] foregrounded - the queued background off is cancelled, the camera opens'
        );
        release();
        await opening;
        await settle();
        const cam = cameras[cameras.length - 1];
        const t = pc.getTransceivers().find((x) => x.sender.kind === 'video');
        expect(t?.sender.track).toBe(cam);
        expect(get(service.isVideoOff)).toBe(false);
      });

      it('an OFF in flight, then the background and the return: the camera stays OFF', async () => {
        const { service, pc } = await androidCall();
        const first = await turnCameraOn(service);
        const t = pc.getTransceivers().find((x) => x.sender.track === first)!;
        const release = holdNextReplace(t.sender);
        const off = service.toggleVideo(); // the user's off, waiting on replaceTrack(null)
        await settle();
        announce(false); // backgrounded while the user's off still runs
        await settle();
        release();
        await off;
        await settle();
        announce(true); // the return, the off long done
        await settle();
        expect(t.sender.track).toBeNull();
        expect(get(service.isVideoOff)).toBe(true);
        // No capture came back into THIS call (the shared `cameras` list also sees other tests').
        const own = service as unknown as { localStream: { getVideoTracks(): unknown[] } };
        expect(own.localStream.getVideoTracks()).toHaveLength(0);
      });

      it('an OFF tapped while an ON opens, then the background and the return: stays OFF', async () => {
        const { service, pc } = await androidCall();
        const release = holdNextCapture();
        const opening = service.toggleVideo();
        await service.toggleVideo(); // off, queued behind the opening ON
        announce(false);
        await settle();
        release(); // the ON ends, the user's queued off applies - all while off screen
        await opening;
        await settle();
        announce(true);
        await settle();
        const t = pc.getTransceivers().find((x) => x.sender.kind === 'video');
        expect(t?.sender.track ?? null).toBeNull();
        expect(get(service.isVideoOff)).toBe(true);
      });

      it('the return while the background off still runs: the camera comes back when it ends', async () => {
        const { service, pc, lines } = await androidCall();
        const first = await turnCameraOn(service);
        const t = pc.getTransceivers().find((x) => x.sender.track === first)!;
        const release = holdNextReplace(t.sender);
        announce(false); // the pause's off, held on replaceTrack(null)
        await settle();
        announce(true);
        await settle();
        expect(lines()).toContain(
          '[Call] foregrounded - camera on again once the running off ends'
        );
        release();
        await settle();
        await settle();
        const back = cameras[cameras.length - 1];
        expect(back).not.toBe(first);
        expect(t.sender.track).toBe(back);
        expect(get(service.isVideoOff)).toBe(false);
      });

      it('the OS ends a camera the user was turning off, off screen: it stays OFF at the return', async () => {
        const { service, pc } = await androidCall();
        const first = await turnCameraOn(service);
        const t = pc.getTransceivers().find((x) => x.sender.track === first)!;
        await service.toggleVideo(); // off, done
        await settle();
        const release = holdNextReplace(t.sender);
        const opening = service.toggleVideo(); // on again: the capture is adopted, replaceTrack held
        await settle();
        const cam = cameras[cameras.length - 1];
        await service.toggleVideo(); // the user's off, queued behind the opening ON
        announce(false); // not headed on: nothing to pause
        await settle();
        cam.onended?.(); // the OS takes it in the same replaceTrack await
        await settle();
        release();
        await opening;
        await settle();
        announce(true);
        await settle();
        expect(get(service.isVideoOff)).toBe(true);
        const own = service as unknown as { localStream: { getVideoTracks(): unknown[] } };
        expect(own.localStream.getVideoTracks()).toHaveLength(0);
      });

      it("an OFF that outlives its call does not release the NEXT call's camera lock", async () => {
        const { service, pc } = await androidCall();
        const first = await turnCameraOn(service);
        const t = pc.getTransceivers().find((x) => x.sender.track === first)!;
        const releaseOff = holdNextReplace(t.sender);
        const off = service.toggleVideo(); // the old call's off, held on replaceTrack(null)
        await settle();
        service.endCall();
        await vi.advanceTimersByTimeAsync(1_500);
        const next = service.startCall('group-1', false);
        await settle();
        const ws = FakeSocket.instances[FakeSocket.instances.length - 1];
        ws.open();
        ws.deliver({ type: 'Joined', room_id: 'room-2' });
        await next;
        const releaseOn = holdNextCapture();
        const opening = service.toggleVideo(); // the new call's camera, its lock held
        await settle();
        const lock = service as unknown as { cameraBusy: boolean };
        expect(lock.cameraBusy).toBe(true);
        releaseOff();
        await off; // the old finally runs now
        await settle();
        expect(lock.cameraBusy).toBe(true);
        releaseOn();
        await opening;
        await settle();
        expect(lock.cameraBusy).toBe(false);
        expect(get(service.isVideoOff)).toBe(false);
      });

      it('a camera the OS ends ON screen stays off (another app took it)', async () => {
        const { service, pc } = await androidCall();
        const first = await turnCameraOn(service);
        const t = pc.getTransceivers().find((x) => x.sender.track === first)!;
        first.onended?.();
        await settle();
        announce(false);
        await settle();
        announce(true);
        await settle();
        expect(t.sender.track).toBeNull();
        expect(get(service.isVideoOff)).toBe(true);
      });
    });

    describe('the quality ladder (utils/callVideoQuality.ts)', () => {
      /** The camera sender's link as `getStats` reports it, advanced by one 2 s sample. */
      function linkReporter(pc: FakePeerConnection) {
        let frames = 0;
        let sent = 0;
        let lost = 0;
        let reports = 0;
        return async (o: { loss?: number; limit?: string; available?: number } = {}) => {
          frames += 60;
          reports += 1;
          sent += 400;
          lost += Math.round(400 * (o.loss ?? 0));
          pc.videoSend = {
            framesEncoded: frames,
            packetsSent: sent,
            qualityLimitationReason: o.limit ?? 'none',
          };
          pc.extraStats = [
            {
              id: 'rv',
              type: 'remote-inbound-rtp',
              kind: 'video',
              localId: 'out-v',
              packetsLost: lost,
              roundTripTime: 0.05,
              reportsReceived: reports,
            },
            { id: 't', type: 'transport', selectedCandidatePairId: 'p' },
            {
              id: 'p',
              type: 'candidate-pair',
              availableOutgoingBitrate: o.available ?? 5_000_000,
            },
          ];
          await vi.advanceTimersByTimeAsync(2_000);
        };
      }

      async function cameraCall() {
        const call = await connectedCall();
        call.pc.outboundPackets = 250;
        call.pc.inboundPackets = 251;
        workerAnswers.video = { sender: 100, receiver: 0 };
        const cam = await turnCameraOn(call.service);
        await vi.advanceTimersByTimeAsync(0);
        const sender = call.pc.getTransceivers().find((x) => x.sender.track === cam)!.sender;
        return { ...call, sender, sample: linkReporter(call.pc) };
      }

      it('starts the camera on 480p, climbs to 720p on clean samples, drops on a starved encoder and says it', async () => {
        const { service, sender, sample, lines } = await cameraCall();
        expect(sender.params.encodings[0]).toEqual({
          maxBitrate: 1_200_000,
          maxFramerate: 30,
          scaleResolutionDownBy: 1.5,
        });

        expect(lines()).toContain(
          '[Call] video quality ladder starts on 480p30 (degradationPreference=unset)'
        );
        await sample(); // the baseline
        await sample();
        await sample();
        await sample();
        expect(lines()).toContain(
          '[Call] video quality up 480p30 -> 720p30 after 3 clean samples (loss=0% rtt=50ms limit=none avail=5000kbps sent=? enc=?)'
        );
        expect(sender.params.encodings[0]).toEqual({
          maxBitrate: 2_500_000,
          maxFramerate: 30,
          scaleResolutionDownBy: 1,
        });
        expect(get(service.videoSendReduced)).toBe(false);

        await sample(); // read across the change, never judged
        await sample({ limit: 'bandwidth', available: 190_000 });
        expect(lines()).toContain(
          '[Call] video quality down 720p30 -> 360p15 after a severe sample, the climb into 720p30 failed - the next one needs 6 clean samples (loss=0% rtt=50ms limit=bandwidth avail=190kbps sent=? enc=?)'
        );
        expect(sender.params.encodings[0]).toEqual({
          maxBitrate: 400_000,
          maxFramerate: 15,
          scaleResolutionDownBy: 2,
        });
        expect(get(service.videoSendReduced)).toBe(true);
        expect(get(service.callState)).toBe('incall');

        // The call ends: the ladder stops with it and reads nothing more.
        service.endCall();
        expect(get(service.videoSendReduced)).toBe(false);
        workerAnswers.reads = [];
        await vi.advanceTimersByTimeAsync(10_000);
        expect(workerAnswers.reads).not.toContain('stats');
      });

      it('a camera that is off is no evidence: the ladder waits and moves nothing', async () => {
        const { service, sender, sample, lines } = await cameraCall();
        await service.toggleVideo();
        expect(sender.track).toBeNull();
        for (let i = 0; i < 6; i++) await sample({ loss: 0.5 });
        expect(lines().some((l) => /video quality (up|down)/.test(l))).toBe(false);
        expect(sender.params.encodings[0]).toMatchObject({ scaleResolutionDownBy: 1.5 });
        // The camera back on: the ladder samples again, from a new baseline.
        await service.toggleVideo();
        await vi.advanceTimersByTimeAsync(0);
        expect(sender.track).not.toBeNull();
        for (let i = 0; i < 3; i++) await sample({ loss: 0.5 });
        expect(lines()).toContain(
          '[Call] video quality down 480p30 -> 360p30 after a severe sample (loss=50% rtt=50ms limit=none avail=5000kbps sent=? enc=?)'
        );
      });

      it('stops, at ERROR, when the engine refuses a rung - never keeps proposing it', async () => {
        const { service, sender, sample, lines } = await cameraCall();
        sender.setParameters = async () => {
          throw new Error('InvalidModificationError');
        };
        await sample();
        await sample({ loss: 0.3 });
        expect(lines()).toContain(
          '[Call] ERROR video sender setParameters(360p30) refused: Error: InvalidModificationError'
        );
        expect(lines()).toContain(
          '[Call] ERROR video quality ladder stopped: the sender refused a rung'
        );
        const before = lines().length;
        for (let i = 0; i < 5; i++) await sample({ loss: 0.3 });
        expect(
          lines()
            .slice(before)
            .some((l) => l.includes('video quality') || l.includes('setParameters'))
        ).toBe(false);
        expect(get(service.videoSendReduced)).toBe(false);
      });
    });

    it('names a non-VP8 video frame ONCE per call at ERROR, and the kind of a failed decrypt', async () => {
      const { lines } = await connectedCall();
      const post = (data: Record<string, unknown>) =>
        workerAnswers.last?.onmessage?.({ data } as MessageEvent);
      const frame = { mimeType: 'video/H264', transformCodec: 'video/VP8' };
      post({ type: 'videoCodecUnexpected', ...frame, count: 1 });
      post({ type: 'videoCodecUnexpected', ...frame, count: 2 });
      post({ type: 'decryptError', detail: 'OperationError', count: 1, mediaKind: 'video' });
      expect(lines().filter((l) => l.includes('not framed as VP8'))).toEqual([
        '[Call] ERROR E2E: video frames not framed as VP8 crossed the transform (frame codec video/H264, transform codec video/VP8) - encrypted whole, they cannot decode (1 so far)',
      ]);
      expect(lines()).toContain('[Call] E2E decrypt failed (video, 1): OperationError');
    });

    it("republishes the remote stream when the peer's camera goes off (its track mutes)", async () => {
      const { service, pc } = await connectedCall();
      pc.remoteOfferAdds('video');
      let published = 0;
      const unsub = service.remoteStreams.subscribe(() => (published += 1));
      const before = published;
      const remote = (
        service as unknown as {
          legs: Map<string, { mergedRemoteStream: { tracks: { onmute?: () => void }[] } }>;
        }
      ).legs
        .get('')!
        .mergedRemoteStream.tracks.find((x) => x)!;
      remote.onmute?.();
      expect(published).toBe(before + 1);
      unsub();
    });
  });

  it('arms the sender of a peer-created transceiver as armed, not attached (review L1)', async () => {
    const { pc, lines } = await connectedCall();
    pc.remoteOfferAdds('video');
    expect(lines()).toContain('[Call] E2E sender transform armed, no track yet (video, video/vp8)');
  });

  it('WITHDRAWS the claim when the worker can no longer be asked, re-checks, and only an answered check returns it (review of #2159)', async () => {
    const { service, pc, lines } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    const epoch = workerAnswers.epoch;
    inPath('sender', epoch);
    inPath('receiver', epoch);
    expect(get(service.e2eProven)).toBe(true);
    workerAnswers.report = null;
    await vi.advanceTimersByTimeAsync(5_000 + 1_500);
    expect(lines()).toContain(
      '[Call] WARN E2E claim withdrawn (5 s after connected): the worker cannot be asked'
    );
    expect(get(service.e2eProven)).toBe(false);
    // Frame evidence alone does not bring it back while withdrawn.
    inPath('sender', epoch);
    inPath('receiver', epoch);
    expect(get(service.e2eProven)).toBe(false);
    // The worker answers again: the scheduled re-check concludes, and the claim returns.
    workerAnswers.report = { sender: 500, receiver: 501 };
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines()).toContain(
      '[Call] E2E path check (re-check): PASS - all media went through the E2E transform (packets sent audio=250 video=0 received audio=251 video=0)'
    );
    expect(get(service.e2eProven)).toBe(true);
  });

  it("a check of a REPLACED peer connection cannot withdraw the new one's claim", async () => {
    const { service, lines } = await connectedCall();
    workerAnswers.report = null;
    // The check of the first peer connection is in flight (waiting for its answer)...
    await vi.advanceTimersByTimeAsync(5_000);
    // ...when the relay pairs us again and the new peer connection proves its transforms.
    FakeSocket.instances[0].deliver({ type: 'PeerReady', initiator: true });
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    const epoch = workerAnswers.epoch;
    inPath('sender', epoch);
    inPath('receiver', epoch);
    expect(get(service.e2eProven)).toBe(true);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(lines().some((l) => l.includes('dropped: its peer connection was replaced'))).toBe(true);
    expect(get(service.e2eProven)).toBe(true);
  });

  it('the end report after a REBUILT peer connection does not accuse a side its own check never judged', async () => {
    workerAnswers.report = { sender: 250, receiver: 251 };
    const { service, pc } = await connectedCall();
    pc.outboundPackets = 250;
    pc.inboundPackets = 251;
    await vi.advanceTimersByTimeAsync(5_000);
    FakeSocket.instances[0].deliver({ type: 'PeerReady', initiator: true });
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    // The new peer connection's transforms have no frame yet when the call ends.
    workerAnswers.report = { sender: 0, receiver: 0 };
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    const end = vi
      .mocked(appendLog)
      .mock.calls.map(([l]) => String(l))
      .find((l) => l.includes('E2E worker report (call end'));
    expect(end).toBeDefined();
    expect(end).not.toContain('ERROR');
  });

  it('does not accuse an empty side at the end of a call shorter than the 5 s report', async () => {
    workerAnswers.report = { sender: 40, receiver: 0 };
    const { service, lines } = await connectedCall();
    await vi.advanceTimersByTimeAsync(1_000);
    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    const line = lines().find((l) => l.includes('E2E worker report'));
    expect(line).toContain('(call end, call=room-1)');
    expect(line).toContain('frames in sender=40 receiver=0');
    expect(line).not.toContain('ERROR');
  });

  it('owes no report for a call that never connected', async () => {
    const service = new CallService(fakeMls);
    await callerJoined(service);
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    service.endCall();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(vi.mocked(appendLog).mock.calls.some(([l]) => String(l).includes('worker report'))).toBe(
      false
    );
  });
});

/** The CallMsg frames this device sent over MLS since the last `mockClear`. */
const sentCallFrames = () =>
  vi
    .mocked(fakeMls.sendMessage)
    .mock.calls.map((c) => decodeAppMessage((c as unknown as [string, Uint8Array])[1])?.call)
    .filter((c) => !!c);

describe('a second call while one is up', () => {
  it('does not ring over the call in progress, answers it with a typed BUSY frame, and says why', async () => {
    const service = new CallService(fakeMls);
    await callerJoined(service);
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    vi.mocked(fakeMls.sendMessage).mockClear();

    await service.handleCallSignal(
      'other@example.org',
      'group-2',
      {
        callId: 'room-2',
        offerSdp: 'START',
        hasVideo: false,
        deviceId: 'device-9',
        ringTimeoutMs: 60_000,
      },
      'me@example.org',
      'device-1'
    );

    expect(get(service.callState)).toBe('calling');
    expect(service.currentCallId).toBe('room-1');
    expect(service.incomingCallerId).toBeNull();
    // B16: the caller is ANSWERED (one typed busy frame for the second call, no hangup), so it does
    // not ring out the server's window. The call in progress is untouched.
    const frames = sentCallFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0]?.callId).toBe('room-2');
    expect(frames[0]?.busy).toBe(true);
    expect(frames[0]?.hangup).toBeFalsy();
    expect(
      vi
        .mocked(appendLog)
        .mock.calls.map((c) => c[0])
        .join(' ')
    ).toContain('invite room-2 in group-2 meets state=calling call=room-1');
  });
});

describe('when a busy answer is, and is not, given', () => {
  const inviteOf = (callId: string, ringTimeoutMs = 60_000) => ({
    callId,
    offerSdp: 'START',
    hasVideo: false,
    deviceId: 'device-9',
    ringTimeoutMs,
  });
  const ring = (
    service: CallService,
    callId: string,
    group = 'group-2',
    from = 'other@example.org'
  ) => service.handleCallSignal(from, group, inviteOf(callId), 'me@example.org', 'device-1');

  it('an invite during the ended summary rings, with no busy', async () => {
    const service = new CallService(fakeMls);
    await callerJoined(service);
    service.endCall();
    expect(get(service.callState)).toBe('ended');
    vi.mocked(fakeMls.sendMessage).mockClear();

    await ring(service, 'room-2', 'group-1');

    expect(sentCallFrames()).toHaveLength(0);
    expect(get(service.callState)).toBe('incoming');
    expect(service.currentCallId).toBe('room-2');
    // The summary's old timer must not cut the new ring short.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(get(service.callState)).toBe('incoming');
  });

  it('a call still in its setup (no id yet) loses a glare and rings the invite', async () => {
    const service = new CallService(fakeMls);
    const internals = service as unknown as { currentGroupId: string | null };
    service.callState.set('calling');
    internals.currentGroupId = 'group-1';
    expect(service.currentCallId).toBeNull();

    await ring(service, 'room-2', 'group-1');

    expect(sentCallFrames().some((c) => c?.busy)).toBe(false);
    expect(get(service.callState)).toBe('incoming');
    expect(service.currentCallId).toBe('room-2');
  });

  it('answers no busy to a sender it has blocked', async () => {
    const { isBlockedWith } = await import('$lib/users/blocks');
    vi.mocked(isBlockedWith).mockResolvedValueOnce(true);
    const service = new CallService(fakeMls);
    await callerJoined(service);
    vi.mocked(fakeMls.sendMessage).mockClear();

    await ring(service, 'room-2');

    expect(sentCallFrames()).toHaveLength(0);
  });

  it('answers no busy to an invite with no ring window', async () => {
    const service = new CallService(fakeMls);
    await callerJoined(service);
    vi.mocked(fakeMls.sendMessage).mockClear();

    await service.handleCallSignal(
      'other@example.org',
      'group-2',
      inviteOf('room-2', 0),
      'me@example.org',
      'device-1'
    );

    expect(sentCallFrames()).toHaveLength(0);
  });

  it('answers no busy to a redelivery of the invite of the call it is already in', async () => {
    const service = new CallService(fakeMls);
    await ring(service, 'room-1', 'group-1', 'peer@example.org');
    vi.mocked(fakeMls.sendMessage).mockClear();

    await ring(service, 'room-1', 'group-1', 'peer@example.org');

    expect(sentCallFrames()).toHaveLength(0);
    expect(get(service.callState)).toBe('incoming');
  });

  it('glare: the LOWER callId wins, ignoring the other invite and sending no busy', async () => {
    const service = new CallService(fakeMls);
    await callerJoined(service);
    vi.mocked(fakeMls.sendMessage).mockClear();

    await ring(service, 'room-9', 'group-1');

    expect(sentCallFrames()).toHaveLength(0);
    expect(get(service.callState)).toBe('calling');
    expect(service.currentCallId).toBe('room-1');
  });

  it('glare: the HIGHER callId yields, cancels its call and rings the winner', async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    await callerJoined(service);
    vi.mocked(fakeMls.sendMessage).mockClear();

    await ring(service, 'room-0', 'group-1');

    expect(get(service.callState)).toBe('incoming');
    expect(service.currentCallId).toBe('room-0');
    await recordWritten();
    expect(chat.onCallEnded).toHaveBeenCalledWith(
      'group-1',
      'room-1',
      ENDED_AT,
      'cancelled',
      undefined,
      false
    );
    expect(sentCallFrames().some((c) => c?.busy)).toBe(false);
  });

  it('a busy answer only ends the caller own call, never another one', async () => {
    const service = new CallService(fakeMls);
    await callerJoined(service);

    await service.handleCallSignal(
      'callee@example.org',
      'group-1',
      { callId: 'room-0', busy: true },
      'me@example.org',
      'device-1'
    );

    expect(get(service.callState)).toBe('calling');
  });
});

describe('a call whose callee reached the room but whose media never connected is NOT CONNECTED (B15, 2026-11-22)', () => {
  const asked = async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    vi.mocked(fakeMls.sendMessage).mockClear();
    return { chat, service, ws };
  };
  const failCall = (service: CallService, why: string) =>
    (service as unknown as { failCall: (r: string) => void }).failCall(why);

  it('the callee leaves before any media: PeerLeft writes not-connected, never a duration', async () => {
    const { chat, service, ws } = await asked();
    ws.deliver({ type: 'PeerLeft' });
    await settle();

    expect(['ended', 'idle']).toContain(get(service.callState));
    await recordWritten();
    expect(chat.onCallEnded).toHaveBeenCalledTimes(1);
    expect(chat.onCallEnded.mock.calls[0][3]).toBe('not-connected');
  });

  /** The callee's MLS hangup, as a 1.7.x build sends it (no reason) or as this build does. */
  const calleeHangup = (service: CallService, endReason?: number) =>
    service.handleCallSignal(
      'callee@example.org',
      'group-1',
      { callId: 'room-1', hangup: true, ...(endReason !== undefined ? { endReason } : {}) },
      'me@example.org',
      'device-1'
    );

  it('the callee MLS hangup FIRST (a 1.7.x callee, no reason): this device writes its own fact', async () => {
    const { chat, service, ws } = await asked();
    // The signal path is told this device owns the record, before the service handles the frame.
    expect(callRecordOwnedHere('room-1')).toBe(true);
    await calleeHangup(service);
    ws.deliver({ type: 'PeerLeft' });
    await settle();
    expect(['ended', 'idle']).toContain(get(service.callState));
    await recordWritten();
    expect(chat.onCallEnded).toHaveBeenCalledTimes(1);
    expect(chat.onCallEnded.mock.calls[0][3]).toBe('not-connected');
    // The other party hung up: nothing says the connection failed.
    expect(chat.onCallEnded.mock.calls[0][5]).toBe(false);
  });

  it('PeerLeft FIRST, the MLS hangup after: the same record', async () => {
    const { chat, service, ws } = await asked();
    ws.deliver({ type: 'PeerLeft' });
    await settle();
    await calleeHangup(service, canari.CallEndReason.CALL_END_REASON_NOT_CONNECTED);
    await recordWritten();
    expect(chat.onCallEnded).toHaveBeenCalledTimes(1);
    expect(chat.onCallEnded.mock.calls[0][3]).toBe('not-connected');
    expect(chat.onCallEnded.mock.calls[0][5]).toBe(false);
  });

  it("this device's own connection decides, never the other side's reason", async () => {
    const { chat, service } = await asked();
    FakePeerConnection.instances[0].setConnection('connected');
    await calleeHangup(service, canari.CallEndReason.CALL_END_REASON_NOT_CONNECTED);
    await recordWritten();
    expect(chat.onCallEnded).toHaveBeenCalledTimes(1);
    expect(chat.onCallEnded.mock.calls[0][3]).toBeUndefined();
  });

  it('a hangup whose send fails drops the record patch it was waiting for', async () => {
    const { service } = await asked();
    const chat = {
      onCallStarted: vi.fn(),
      onCallEnded: vi.fn(),
      onCallEndAnswered: vi.fn(),
      onCallEndUnsent: vi.fn(),
    };
    service.setChatNotifier(chat);
    vi.mocked(fakeMls.sendMessage).mockRejectedValueOnce(new Error('send failed'));
    service.endCall();
    await settle();
    await recordWritten();
    expect(chat.onCallEndUnsent).toHaveBeenCalledWith('room-1');
    expect(chat.onCallEndAnswered).not.toHaveBeenCalled();
  });

  it('a seat that went AWAY and never came back ends the call as a FAILURE', async () => {
    const { chat, ws } = await asked();
    ws.deliver({ type: 'PeerAway', disposition: 'transport-error' });
    await settle();
    ws.deliver({ type: 'PeerLeft' });
    await settle();
    await recordWritten();
    expect(chat.onCallEnded.mock.calls[0][3]).toBe('not-connected');
    expect(chat.onCallEnded.mock.calls[0][5]).toBe(true);
  });

  it('a hang-up by the caller after the callee arrived, before any media, says NOT CONNECTED on the wire', async () => {
    const { chat, service } = await asked();
    service.endCall();

    await recordWritten();
    expect(chat.onCallEnded.mock.calls[0][3]).toBe('not-connected');
    // A person hung up: a neutral "not completed", never a claimed failure.
    expect(chat.onCallEnded.mock.calls[0][5]).toBe(false);
    const hangup = sentCallFrames().find((c) => c?.hangup);
    expect(hangup?.endReason).toBe(canari.CallEndReason.CALL_END_REASON_NOT_CONNECTED);
  });

  it('a stalled media path after the callee joined fails the call as not connected, with a hangup', async () => {
    const { chat, service } = await asked();
    failCall(service, 'ice failed');

    await recordWritten();
    expect(chat.onCallEnded.mock.calls[0][3]).toBe('not-connected');
    expect(chat.onCallEnded.mock.calls[0][5]).toBe(true);
    expect(sentCallFrames().some((c) => c?.hangup)).toBe(true);
  });

  it('a call whose media CONNECTED keeps no outcome: it was answered, and has a duration', async () => {
    const { chat, service } = await asked();
    FakePeerConnection.instances[0].setConnection('connected');
    service.endCall();

    await recordWritten();
    expect(chat.onCallEnded.mock.calls[0][3]).toBeUndefined();
    const hangup = sentCallFrames().find((c) => c?.hangup);
    expect(hangup?.endReason ?? 0).toBe(canari.CallEndReason.CALL_END_REASON_UNSPECIFIED);
  });

  it('the peer away before the first connection is SAID (peerLost), and the relay disposition is logged', async () => {
    const { service, ws } = await asked();
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    ws.deliver({ type: 'PeerAway', disposition: 'transport-error' });
    await settle();

    expect(get(service.peerLost)).toBe(true);
    const lines = vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
    expect(lines.some((l) => l.includes('relay: transport-error, media never connected'))).toBe(
      true
    );
    expect(lines.some((l) => l.includes('peer_lost=true') && l.includes('cands_in=h0/s0/r0'))).toBe(
      true
    );

    // The same device resumes its seat: the party is back, the screen says connecting again.
    ws.deliver({ type: 'PeerReady', initiator: true, resumed: true });
    await settle();
    expect(get(service.peerLost)).toBe(false);
  });

  it('an old relay names no disposition, and a newer one a token this build does not know', async () => {
    const { ws } = await asked();
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    ws.deliver({ type: 'PeerAway' });
    await settle();
    ws.deliver({ type: 'PeerReady', initiator: true, resumed: true });
    await settle();
    ws.deliver({ type: 'PeerAway', disposition: 'something-new' });
    await settle();
    const lines = vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
    expect(lines.some((l) => l.includes('relay: unstated'))).toBe(true);
    expect(lines.some((l) => l.includes('relay: unrecognised'))).toBe(true);
    expect(lines.some((l) => l.includes('something-new'))).toBe(false);
  });

  it('a peer away AFTER the media connected is a reconnection, never peerLost', async () => {
    const { service, ws } = await asked();
    FakePeerConnection.instances[0].setConnection('connected');
    FakePeerConnection.instances[0].setIce('connected');
    ws.deliver({ type: 'PeerAway', disposition: 'keepalive-lost' });
    await settle();
    expect(get(service.peerLost)).toBe(false);
  });
});

describe('a call that fails after its invite left (B15)', () => {
  it('is NOT ANSWERED, never cancelled, and its hangup says so', async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    await callerJoined(service);
    vi.mocked(fakeMls.sendMessage).mockClear();

    (service as unknown as { failCall: (r: string) => void }).failCall('signalling closed');

    await recordWritten();
    expect(chat.onCallEnded).toHaveBeenCalledWith(
      'group-1',
      'room-1',
      ENDED_AT,
      'not-answered',
      undefined,
      false
    );
    const hangup = sentCallFrames().find((c) => c?.hangup);
    expect(hangup?.endReason).toBe(canari.CallEndReason.CALL_END_REASON_NOT_ANSWERED);
  });
});

describe('a busy answer, caller side (B16)', () => {
  const busyFrame = { callId: 'room-1', busy: true, deviceId: 'device-9' };

  it('ends the ringing call at once, tells the user, and records it as busy', async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    await callerJoined(service);
    vi.mocked(fakeMls.sendMessage).mockClear();
    const { showToast } = await import('$lib/stores/toast.svelte');

    await service.handleCallSignal(
      'callee@example.org',
      'group-1',
      busyFrame,
      'me@example.org',
      'device-1'
    );

    expect(['ended', 'idle']).toContain(get(service.callState));
    expect(showToast).toHaveBeenCalledWith(m.call_busy(), 'info');
    await recordWritten();
    expect(chat.onCallEnded).toHaveBeenCalledTimes(1);
    expect(chat.onCallEnded).toHaveBeenCalledWith(
      'group-1',
      'room-1',
      ENDED_AT,
      'busy',
      undefined,
      false
    );
    // The hangup stops the callee's other devices ringing, and says why.
    const hangup = sentCallFrames().find((c) => c?.hangup);
    expect(hangup?.endReason).toBe(canari.CallEndReason.CALL_END_REASON_BUSY);
  });

  it('ignores a busy frame from the own account, for another call, or once connected', async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    await callerJoined(service);

    await service.handleCallSignal(
      'me@example.org',
      'group-1',
      busyFrame,
      'me@example.org',
      'device-1'
    );
    await service.handleCallSignal(
      'callee@example.org',
      'group-1',
      { ...busyFrame, callId: 'other-call' },
      'me@example.org',
      'device-1'
    );

    expect(get(service.callState)).toBe('calling');
    await recordWritten();
    expect(chat.onCallEnded).not.toHaveBeenCalled();
  });
});

describe('the typed end reason of an unanswered call (B15)', () => {
  const incoming = { callId: 'room-1', offerSdp: 'START', ringTimeoutMs: 60_000, deviceId: 'd-2' };

  it('says CANCELLED when the caller hangs up a ring', async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    await callerJoined(service);
    vi.mocked(fakeMls.sendMessage).mockClear();

    service.endCall();

    await recordWritten();
    expect(chat.onCallEnded).toHaveBeenCalledWith(
      'group-1',
      'room-1',
      ENDED_AT,
      'cancelled',
      undefined,
      false
    );
    const hangup = sentCallFrames().find((c) => c?.hangup);
    expect(hangup?.endReason).toBe(canari.CallEndReason.CALL_END_REASON_CANCELLED);
  });

  it('ONE ACT, ONE INSTANT: the record is dated by the hangup frame it sent, then given its server time', async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn(), onCallEndAnswered: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    await callerJoined(service);
    vi.mocked(fakeMls.sendMessage).mockClear();

    service.endCall();
    // Written AT THE ACT, before the send answers: never held for it.
    expect(chat.onCallEnded).toHaveBeenCalledTimes(1);
    await recordWritten();

    const frame = vi
      .mocked(fakeMls.sendMessage)
      .mock.calls.map((c) => decodeAppMessage((c as unknown as [string, Uint8Array])[1]))
      .find((f) => f?.call?.hangup);
    const at = chat.onCallEnded.mock.calls[0][2] as { timestamp: Date; ownAct?: boolean };
    expect(at.timestamp.getTime()).toBe(appMessageSentAtMs(frame?.sentAt));
    expect(at.ownAct).toBe(true);
    // The server's acceptance of the hangup is patched in once the send answers.
    expect(chat.onCallEndAnswered).toHaveBeenCalledWith('group-1', 'room-1', 1_700_000_000_040);
  });

  it('says DECLINED, naming the caller, when the callee refuses a ring', async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      incoming,
      'me@example.org',
      'device-1'
    );
    vi.mocked(fakeMls.sendMessage).mockClear();

    service.endCall();

    await recordWritten();
    expect(chat.onCallEnded).toHaveBeenCalledWith(
      'group-1',
      'room-1',
      ENDED_AT,
      'declined',
      'peer@example.org',
      false
    );
    const hangup = sentCallFrames().find((c) => c?.hangup);
    expect(hangup?.endReason).toBe(canari.CallEndReason.CALL_END_REASON_DECLINED);
  });

  it('writes nothing for a hangup the OTHER party sent: the signal path is the writer', async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      incoming,
      'me@example.org',
      'device-1'
    );

    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      { callId: 'room-1', hangup: true, endReason: canari.CallEndReason.CALL_END_REASON_CANCELLED },
      'me@example.org',
      'device-1'
    );

    expect(get(service.callState)).toBe('idle');
    await recordWritten();
    expect(chat.onCallEnded).not.toHaveBeenCalled();
  });
});

describe('the ring window, both sides', () => {
  // The window is a timer: fake it, and step past it. `setTimeout` only, so the harness's own
  // microtask and macrotask yields still run.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const pastWindow = () => vi.advanceTimersByTimeAsync(30);
  const invite = (ringTimeoutMs?: number) => ({
    callId: 'room-1',
    offerSdp: 'START',
    hasVideo: false,
    deviceId: 'device-2',
    ringTimeoutMs,
  });

  it('relays the server window in the invite, and ends an unanswered call as missed', async () => {
    server.ringTimeoutMs = 5;
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    await callerJoined(service);

    await pastWindow();

    expect(['ended', 'idle']).toContain(get(service.callState));
    // The typed reason, sent on the hangup and handed to the ONE record writer.
    await recordWritten();
    expect(chat.onCallEnded).toHaveBeenCalledTimes(1);
    expect(chat.onCallEnded).toHaveBeenCalledWith(
      'group-1',
      'room-1',
      ENDED_AT,
      'not-answered',
      undefined,
      false
    );
    const hangup = sentCallFrames().find((c) => c?.hangup);
    expect(hangup?.endReason).toBe(canari.CallEndReason.CALL_END_REASON_NOT_ANSWERED);
  });

  it('keeps the call once the other party has arrived', async () => {
    server.ringTimeoutMs = 5;
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();

    await pastWindow();

    expect(get(service.callState)).toBe('calling');
  });

  it('rings as a VIDEO call only when the invite says so, and an audio one opens no camera', async () => {
    const video = new CallService(fakeMls);
    await video.handleCallSignal(
      'peer@example.org',
      'group-1',
      { ...invite(5), hasVideo: true },
      'me@example.org',
      'device-1'
    );
    expect(video.incomingHasVideo).toBe(true);

    const audio = new CallService(fakeMls);
    await audio.handleCallSignal(
      'peer@example.org',
      'group-2',
      { ...invite(5), hasVideo: undefined },
      'me@example.org',
      'device-1'
    );
    expect(audio.incomingHasVideo).toBe(false);
    expect(cameras).toHaveLength(0);
  });

  it('stops ringing the callee when the window closes, and writes nothing', async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      invite(5),
      'me@example.org',
      'device-1'
    );
    expect(get(service.callState)).toBe('incoming');

    await pastWindow();

    expect(get(service.callState)).toBe('idle');
    await recordWritten();
    expect(chat.onCallEnded).not.toHaveBeenCalled();
  });

  it('does not ring in a conversation whose call permission refuses it', async () => {
    const { notificationPreferences } = await import('$lib/stores/notificationPreferences.svelte');
    vi.mocked(notificationPreferences.callsAllowed).mockReturnValueOnce(false);
    const service = new CallService(fakeMls);
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      invite(5),
      'me@example.org',
      'device-1'
    );
    expect(notificationPreferences.callsAllowed).toHaveBeenCalledWith('group-1');
    expect(get(service.callState)).toBe('idle');
  });

  it('does not ring while the server kill switch reads off', async () => {
    serverSwitch.mode = 'off';
    try {
      const service = new CallService(fakeMls);
      await service.handleCallSignal(
        'peer@example.org',
        'group-1',
        invite(5),
        'me@example.org',
        'device-1'
      );
      expect(get(service.callState)).toBe('idle');
    } finally {
      serverSwitch.mode = 'audio';
    }
  });

  it('waits for a pending version check, then rings on audio and not on off', async () => {
    for (const answer of ['audio', 'off'] as const) {
      serverSwitch.mode = 'off';
      serverSwitch.answered = false;
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      serverSwitch.refresh = async () => {
        await gate;
        serverSwitch.mode = answer;
        serverSwitch.answered = true;
      };
      try {
        const service = new CallService(fakeMls);
        const handled = service.handleCallSignal(
          'peer@example.org',
          'group-1',
          invite(5),
          'me@example.org',
          'device-1'
        );
        await Promise.resolve();
        expect(get(service.callState)).toBe('idle');
        release();
        await handled;
        expect(get(service.callState)).toBe(answer === 'audio' ? 'incoming' : 'idle');
      } finally {
        serverSwitch.mode = 'audio';
        serverSwitch.answered = true;
        serverSwitch.refresh = async () => {};
      }
    }
  });

  it('does not ring for an invite that carries no window', async () => {
    const service = new CallService(fakeMls);
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      invite(undefined),
      'me@example.org',
      'device-1'
    );
    expect(get(service.callState)).toBe('idle');
  });
});

/**
 * G1: the server's answer window opens at `POST /calls/ring`, so that request is load-bearing - a
 * refused ring leaves a callee nothing it could ever answer, and it is already ringing in-app.
 */
describe('the ring opens the server window', () => {
  /**
   * The window opens BEFORE anyone can learn of the call: a callee answering at once (a quick tap,
   * an auto-accept) must find the window open, never a 410 whose hangup would end a sound call.
   */
  it('opens the window before the invite leaves', async () => {
    const service = new CallService(fakeMls);
    await callerJoined(service);

    const ring = order.indexOf('api:/api/calls/ring');
    expect(ring).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('mls')).toBeGreaterThan(ring);
  });

  it('sends no invite, and writes no missed call, when the ring is refused', async () => {
    server.ringStatus = 410;
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);

    const started = service.startCall('group-1', false);
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });

    await expect(started).rejects.toThrow('calls/ring failed (410)');
    // The server opens the window before it fans out: a refused ring rang nobody.
    expect(order).not.toContain('mls');
    // Nobody was rung: the end carries no outcome, so no record is written.
    await recordWritten();
    expect(chat.onCallEnded.mock.calls.every((c) => c[3] === undefined)).toBe(true);
  });

  it('does not invite, arm or publish presence for a call hung up while the ring was in flight', async () => {
    let releaseRing!: () => void;
    server.ringHold = new Promise((r) => (releaseRing = r));
    const { publishCallPresence } = await import('$lib/utils/callPresence');
    vi.mocked(publishCallPresence).mockClear();
    const service = new CallService(fakeMls);

    const started = service.startCall('group-1', false);
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });
    await vi.waitFor(() => expect(order).toContain('api:/api/calls/ring'));

    service.endCall();
    releaseRing();
    await started;

    // The hangup told the group (the ring may have reached devices); no invite followed it.
    expect(order.filter((o) => o === 'mls')).toHaveLength(1);
    expect(vi.mocked(publishCallPresence).mock.calls.some(([p]) => p.active)).toBe(false);
  });
});

/** G2: a callee answering after the window closed is told the call is over, not that it failed. */
describe('a late answer', () => {
  it('reads the room-token 410 as "this call is over"', async () => {
    server.roomTokenStatus = 410;
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    const service = new CallService(fakeMls);
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      {
        callId: 'room-1',
        offerSdp: 'START',
        hasVideo: false,
        deviceId: 'device-2',
        ringTimeoutMs: 60_000,
      },
      'me@example.org',
      'device-1'
    );

    await service.acceptCall('group-1', 'room-1');

    expect(showToast).toHaveBeenCalledWith(m.call_over(), 'error');
    expect(FakeSocket.instances).toHaveLength(0);
  });
});

/** A refused answer (a block set while the call rang) told nobody it was answered. */
describe('a refused answer', () => {
  it('asks for the token before sending the answered frame, so a refusal sends only the hangup', async () => {
    server.roomTokenStatus = 403;
    const service = new CallService(fakeMls);
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      {
        callId: 'room-1',
        offerSdp: 'START',
        hasVideo: false,
        deviceId: 'device-2',
        ringTimeoutMs: 60_000,
      },
      'me@example.org',
      'device-1'
    );
    order.length = 0;
    vi.mocked(fakeMls.sendMessage).mockClear();

    await service.acceptCall('group-1', 'room-1');
    await settle();

    expect(order[0]).toBe('api:/api/calls/room-token');
    // The one MLS frame is the hangup; the answered frame never left, nor the ring-end 'answered'.
    expect(order.filter((o) => o === 'mls')).toHaveLength(1);
    expect(sentCallFrames().some((msg) => msg?.answered)).toBe(false);
    // The ICE servers are asked BESIDE the token (2026-10-31): fetched, never used - no room joined.
    expect(FakeSocket.instances).toHaveLength(0);
    expect(FakePeerConnection.instances).toHaveLength(0);
  });

  it('releases a microphone granted beside a token the server refused', async () => {
    server.roomTokenStatus = 403;
    const service = new CallService(fakeMls);
    await ringingCallee(service);
    await service.acceptCall('group-1', 'room-1');
    await settle();
    await vi.advanceTimersByTimeAsync(1_500);
    const getUserMedia = vi.mocked(navigator.mediaDevices.getUserMedia);
    for (const r of getUserMedia.mock.results) {
      const stream = (await r.value) as ReturnType<typeof fakeMicStream>;
      for (const t of stream.getTracks() as unknown as ReturnType<typeof fakeTrack>[])
        expect(t.stop).toHaveBeenCalled();
    }
    expect(get(service.callState)).toBe('idle');
  });
});

/** An incoming call, ringing on this device (the callee's side of `room-1`). */
async function ringingCallee(service: CallService) {
  await service.handleCallSignal(
    'peer@example.org',
    'group-1',
    {
      callId: 'room-1',
      offerSdp: 'START',
      hasVideo: false,
      deviceId: 'device-2',
      ringTimeoutMs: 60_000,
    },
    'me@example.org',
    'device-1'
  );
}

/**
 * The callee's answer (owner, Android 1.5.3, 2026-10-31): its setup was strictly serial - token,
 * an AWAITED "answered" notice, ICE servers, microphone, keys, join - 1.2-2.6 s of "connecting".
 */
describe("the callee's answer runs its independent steps side by side", () => {
  it('asks the ICE servers, opens the microphone and derives the keys while the token is in flight', async () => {
    let releaseToken!: () => void;
    server.tokenHold = new Promise((r) => (releaseToken = r));
    const service = new CallService(fakeMls);
    await ringingCallee(service);
    vi.mocked(fakeMls.exportSecret).mockClear();
    vi.mocked(navigator.mediaDevices.getUserMedia).mockClear();
    order.length = 0;

    const accepted = service.acceptCall('group-1', 'room-1');
    await settle();
    // The token has not answered, and the three other steps already ran.
    expect(order).toContain('api:/api/calls/room-token');
    expect(order).toContain('api:/api/calls/ice-servers');
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
    expect(fakeMls.exportSecret).toHaveBeenCalled();
    // Nothing told anyone it was answered before the server said it may be.
    expect(order).not.toContain('mls');
    expect(order).not.toContain('api:/api/calls/ring-end');
    expect(FakeSocket.instances).toHaveLength(0);

    releaseToken();
    await settle();
    // The notice and the ring-end left once the token was in hand, and the room is joined.
    expect(order).toContain('mls');
    expect(order).toContain('api:/api/calls/ring-end');
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });
    await accepted;
    expect(ws.sent[0]).toMatchObject({ type: 'Join', room_token: RT2 });
  });

  it('never waits for the "answered" notice: a notice still in flight does not hold the join', async () => {
    const service = new CallService(fakeMls);
    await ringingCallee(service);
    // The MLS send of the notice never settles.
    vi.mocked(fakeMls.sendMessage).mockImplementationOnce(() => new Promise<never>(() => {}));
    const accepted = service.acceptCall('group-1', 'room-1');
    await settle();
    const ws = FakeSocket.instances[0];
    expect(ws).toBeDefined();
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });
    await accepted;
    expect(get(service.callState)).toBe('incall');
  });

  it('says a notice that failed at ERROR, and the call goes on', async () => {
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    const service = new CallService(fakeMls);
    await ringingCallee(service);
    vi.mocked(fakeMls.sendMessage).mockImplementationOnce(async () => {
      throw new Error('MLS send refused');
    });
    const accepted = service.acceptCall('group-1', 'room-1');
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });
    await accepted;
    expect(get(service.callState)).toBe('incall');
    const lines = vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
    expect(
      lines.some((l) =>
        l.startsWith(
          '[Call] ERROR answered notice for room-1 not sent - our other devices keep ringing'
        )
      )
    ).toBe(true);
  });

  it('logs each step with its own duration, and the answer with the ring it closed', async () => {
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    const service = new CallService(fakeMls);
    await ringingCallee(service);
    const accepted = service.acceptCall('group-1', 'room-1');
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });
    await accepted;
    const lines = vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
    for (const step of ['room-token', 'ice-servers', 'media', 'keys', 'join'])
      expect(
        lines.some((l) => new RegExp(`^\\[Call\\] setup step ${step}: \\d+ ms$`).test(l))
      ).toBe(true);
    expect(
      lines.some((l) => /^\[Call\] answered \(this device answered\) ring_ms=\d+$/.test(l))
    ).toBe(true);
  });

  it('a sibling device still stops ringing on the notice, which leaves after the token', async () => {
    // The guarantee the notice carries, kept: our OTHER device ringing this call is dismissed by it.
    const sibling = new CallService(fakeMls);
    await ringingCallee(sibling);
    expect(get(sibling.callState)).toBe('incoming');
    await sibling.handleCallSignal(
      'me@example.org',
      'group-1',
      { callId: 'room-1', answered: true, deviceId: 'device-9' },
      'me@example.org',
      'device-1'
    );
    expect(get(sibling.callState)).toBe('idle');
  });
});

/**
 * B7: a spent relay budget or an unreadable meter withholds TURN, never the call. The server answers
 * STUN only, typed; the client goes on with the direct path and says so at error.
 */
describe('a call whose TURN relay the server withheld', () => {
  it.each(['TURN_BUDGET_REACHED', 'TURN_METER_UNAVAILABLE'])(
    'still starts on the direct path, and logs %s at error',
    async (code) => {
      server.iceTurn = { status: 'unavailable', code };
      const { appendLog } = await import('$lib/utils/sessionLog');
      vi.mocked(appendLog).mockClear();
      const service = new CallService(fakeMls);

      await callerJoined(service);

      expect(order).toContain('api:/api/calls/ring');
      expect(vi.mocked(appendLog).mock.calls.map(([l]) => String(l))).toContain(
        `[Call] ERROR: TURN relay withheld by the server (${code}) - direct path only`
      );
      service.endCall();
    }
  );

  it('logs TURN off by configuration at info, never as an ERROR', async () => {
    server.iceTurn = { status: 'unavailable', code: 'TURN_DISABLED' };
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    const service = new CallService(fakeMls);

    await callerJoined(service);

    const lines = vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
    expect(lines).toContain(
      '[Call] TURN relay disabled by the server (TURN_DISABLED) - direct path only'
    );
    expect(lines.some((l) => l.includes('ERROR') && l.includes('TURN'))).toBe(false);
    service.endCall();
  });

  it.each([
    [
      'withheld',
      { status: 'unavailable', code: 'TURN_BUDGET_REACHED' },
      () => m.call_relay_withheld(),
    ],
    ['disabled', { status: 'unavailable', code: 'TURN_DISABLED' }, () => m.call_relay_disabled()],
    ['available', { status: 'available' }, () => m.call_connection_lost()],
  ])('a call that never connects with the relay %s says so', async (_n, turn, sentence) => {
    server.iceTurn = turn;
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();

    FakePeerConnection.instances[0].setIce('failed');
    await settle();

    expect(showToast).toHaveBeenCalledWith(sentence(), 'error');
    expect(get(service.callState)).not.toBe('incall');
  });

  it('logs nothing of the kind when the relay is available', async () => {
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    const service = new CallService(fakeMls);

    await callerJoined(service);

    expect(
      vi.mocked(appendLog).mock.calls.some(([l]) => String(l).includes('TURN relay withheld'))
    ).toBe(false);
    service.endCall();
  });
});

/** F7: a call that failed before its invite rang nobody, so nothing was missed. */
describe('no missed call for a call that never rang', () => {
  it.each([
    ['the ICE servers are refused', () => (server.iceStatus = 503)],
    ['the initiate is refused', () => (server.initiateStatus = 403)],
  ])('writes no missed call when %s', async (_, arrange) => {
    arrange();
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);

    await expect(service.startCall('group-1', false)).rejects.toThrow();

    await recordWritten();
    expect(chat.onCallEnded.mock.calls.every((c) => c[3] === undefined)).toBe(true);
    expect(FakeSocket.instances).toHaveLength(0);
  });
});

/**
 * CALL-WIFI (measured 2026-10-19 on the Mi 9T): a 6 s and a 14 s Wi-Fi outage each ended the call
 * on the first signalling close (`terminal failure: signalling WebSocket closed code=1006`). A
 * network blip is a TRANSPORT failure, so it is resumed; only an answer (a refused resume,
 * `PeerLeft`, the MLS hangup) or the attempt budget ends the call. The ladder is a timer by
 * nature: it is faked and stepped, never waited for.
 */
describe('a network blip does not end the call', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A caller whose call CONNECTED: joined with a resume token, paired, ICE connected, in call. */
  async function connectedCaller(service: CallService) {
    const started = service.startCall('group-1', false);
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-1' });
    await started;
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    const pc = FakePeerConnection.instances[0];
    // The first offer left at the adoption of the peer connection built during the ring: answered,
    // as the callee does, and forgotten - the tests below count what happens AFTER the connect.
    await answer(ws);
    expect(pc.signalingState).toBe('stable');
    ws.sent.length = 0;
    pc.setIce('connected');
    pc.setConnection('connected');
    expect(get(service.callState)).toBe('incall');
    expect(get(service.reconnecting)).toBe(false);
    return { ws, pc };
  }

  /** The delay before resume attempt `n` (1-based), on the call's CAPPED ladder. */
  const resumeDelay = (n: number) =>
    cappedReconnectDelayMs(n - 1, CALL_SIGNALLING_RESUME_MAX_DELAY_MS);

  /** Steps the ladder to resume attempt `n` (1-based) and returns the socket it opened. */
  async function resumeAttempt(n: number) {
    const before = FakeSocket.instances.length;
    await vi.advanceTimersByTimeAsync(resumeDelay(n));
    await settle();
    expect(FakeSocket.instances).toHaveLength(before + 1);
    return FakeSocket.instances[before];
  }

  /** The other party's answer to this side's latest offer, through the relay. */
  async function answer(ws: FakeSocket) {
    ws.deliver({ type: 'Answer', sdp: JSON.stringify({ type: 'answer', sdp: 'v=0 answer' }) });
    await settle();
  }

  /** Moves ICE and lets the restart it may trigger (an async offer) be sent. */
  async function ice(pc: FakePeerConnection, state: RTCIceConnectionState) {
    pc.setIce(state);
    await settle();
  }

  it('resumes the seat with its token, keeps the peer connection, and the initiator restarts ICE', async () => {
    const service = new CallService(fakeMls);
    const { pc } = await connectedCaller(service);

    FakeSocket.instances[0].drop();
    expect(get(service.callState)).toBe('incall');
    expect(get(service.reconnecting)).toBe(true);
    // The media path goes down with the network; no restart while the relay cannot carry it.
    await ice(pc, 'disconnected');
    expect(pc.restarts).toBe(0);

    const ws2 = await resumeAttempt(1);
    ws2.open();
    expect(ws2.sent[0]).toEqual({
      type: 'Join',
      room_id: 'room-1',
      room_token: 'resume-1',
      mode: 'p2p',
    });
    ws2.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-2' });
    ws2.deliver({ type: 'PeerReady', initiator: true, resumed: true });
    await settle();

    expect(FakePeerConnection.instances).toHaveLength(1);
    expect(pc.closed).toBe(false);
    expect(pc.restarts).toBe(1);
    // The restart's offer goes out at once, on the NEW socket.
    expect(ws2.framesOfType('Offer')).toHaveLength(1);
    expect(get(service.reconnecting)).toBe(true);

    await answer(ws2);
    await ice(pc, 'connected');
    expect(get(service.reconnecting)).toBe(false);
    expect(get(service.callState)).toBe('incall');

    // The NEXT drop resumes with the token of the latest Joined.
    ws2.drop();
    const ws3 = await resumeAttempt(1);
    ws3.open();
    expect(ws3.sent[0]).toMatchObject({ type: 'Join', room_token: 'resume-2' });
  });

  it('re-joins AT ONCE when the socket closes right after a hand-off Joined', async () => {
    // A release hands the ringing caller to the next replica: the Joined says so, the socket closes.
    const handed = new CallService(fakeMls);
    const started = handed.startCall('group-1', false);
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'handoff-1', handoff: true });
    await started;
    const before = FakeSocket.instances.length;
    ws.drop();
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    expect(FakeSocket.instances).toHaveLength(before + 1);
    FakeSocket.instances[before].open();
    expect(FakeSocket.instances[before].sent[0]).toMatchObject({
      type: 'Join',
      room_token: 'handoff-1',
    });
  });

  it('an ordinary lost socket still waits its first rung', async () => {
    const plain = new CallService(fakeMls);
    const { ws } = await connectedCaller(plain);
    const before = FakeSocket.instances.length;
    ws.drop();
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    expect(FakeSocket.instances).toHaveLength(before);
    await resumeAttempt(1);
  });

  it('caps the resume ladder at 4 s: a call cannot wait 8 or 16 s for a network that is back', () => {
    const delays = Array.from({ length: CALL_SIGNALLING_RESUME_ATTEMPTS }, (_, i) =>
      resumeDelay(i + 1)
    );
    expect(delays.slice(0, 5)).toEqual([1000, 2000, 4000, 4000, 4000]);
    expect(Math.max(...delays)).toBe(CALL_SIGNALLING_RESUME_MAX_DELAY_MS);
    // The last attempt still starts inside the relay's 60 s seat grace.
    expect(delays.reduce((a, b) => a + b, 0)).toBeLessThan(60_000);
  });

  it('retries a resume that fails in transport, on the capped ladder, and ends only when the attempt budget is spent', async () => {
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    const service = new CallService(fakeMls);
    await connectedCaller(service);

    FakeSocket.instances[0].drop();
    for (let n = 1; n <= CALL_SIGNALLING_RESUME_ATTEMPTS; n++) {
      const ws = await resumeAttempt(n);
      // Still offline: the socket never opens.
      ws.drop();
      await settle();
      if (n < CALL_SIGNALLING_RESUME_ATTEMPTS) {
        expect(get(service.callState)).toBe('incall');
        expect(get(service.reconnecting)).toBe(true);
      }
    }

    expect(get(service.callState)).toBe('ended');
    expect(get(service.reconnecting)).toBe(false);
    expect(showToast).toHaveBeenCalledWith(m.call_connection_lost(), 'error');
    // One socket per attempt, and no more once the budget is spent.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.instances).toHaveLength(1 + CALL_SIGNALLING_RESUME_ATTEMPTS);
  });

  it('a 4403 close from the relay notes the suspension and dials no resume', async () => {
    const service = new CallService(fakeMls);
    await connectedCaller(service);
    try {
      FakeSocket.instances[0].shut(4403);
      await settle();

      expect(isAccountSuspended()).toBe(true);
      expect(['ended', 'idle']).toContain(get(service.callState));
      // The same drop with any other code resumes (above); the suspension dials nothing.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(FakeSocket.instances).toHaveLength(1);
    } finally {
      clearAccountSuspension();
    }
  });

  it('ends the call at once when the relay ANSWERS that the seat is gone', async () => {
    const service = new CallService(fakeMls);
    await connectedCaller(service);

    FakeSocket.instances[0].drop();
    const ws2 = await resumeAttempt(1);
    ws2.open();
    ws2.deliver({ type: 'Refused', reason: 'call-over' });
    await settle();

    expect(['ended', 'idle']).toContain(get(service.callState));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('a relay without the resume protocol (no token) still ends the call on a drop, and says why', async () => {
    const { appendLog } = await import('$lib/utils/sessionLog');
    const service = new CallService(fakeMls);
    const started = service.startCall('group-1', false);
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });
    await started;

    ws.drop();

    expect(get(service.callState)).toBe('ended');
    expect(vi.mocked(appendLog).mock.calls.map(([l]) => l)).toContain(
      '[Call] terminal failure: signalling WebSocket closed code=1006 and the relay gave no resume token - ending call'
    );
  });

  it('shows the other party reconnecting on PeerAway, and ends only on PeerLeft', async () => {
    const service = new CallService(fakeMls);
    const { ws } = await connectedCaller(service);

    ws.deliver({ type: 'PeerAway' });
    await settle();
    expect(get(service.callState)).toBe('incall');
    expect(get(service.reconnecting)).toBe(true);

    ws.deliver({ type: 'PeerLeft' });
    await settle();
    expect(get(service.callState)).toBe('ended');
    expect(get(service.reconnecting)).toBe(false);
  });

  it('defers the ICE restart while the other party is away, and makes it when it comes back', async () => {
    const service = new CallService(fakeMls);
    const { ws, pc } = await connectedCaller(service);

    ws.deliver({ type: 'PeerAway' });
    await settle();
    await ice(pc, 'failed');
    expect(pc.restarts).toBe(0);
    expect(get(service.callState)).toBe('incall');

    ws.deliver({ type: 'PeerReady', initiator: true, resumed: true });
    await settle();
    expect(pc.restarts).toBe(1);
    expect(ws.framesOfType('Offer')).toHaveLength(1);
    expect(FakePeerConnection.instances).toHaveLength(1);
  });

  it('restarts ICE on a lost media path while signalling holds, one offer at a time, and ends after the restart budget', async () => {
    const service = new CallService(fakeMls);
    const { ws, pc } = await connectedCaller(service);

    // `disconnected` triggers the first restart; each later one needs the path to report `failed`
    // AFTER the previous offer was answered - one offer in flight, its answer a relay away.
    await ice(pc, 'disconnected');
    expect(pc.restarts).toBe(1);
    await ice(pc, 'disconnected');
    await ice(pc, 'failed');
    expect(pc.restarts).toBe(1);
    for (let n = 2; n <= CALL_ICE_RESTART_ATTEMPTS; n++) {
      await answer(ws);
      await ice(pc, 'failed');
      expect(pc.restarts).toBe(n);
      expect(get(service.callState)).toBe('incall');
    }
    await answer(ws);
    await ice(pc, 'failed');
    expect(pc.restarts).toBe(CALL_ICE_RESTART_ATTEMPTS);
    expect(get(service.callState)).toBe('ended');
  });

  it('acts on connectionState=failed when ICE itself stays disconnected (Android Chromium)', async () => {
    const service = new CallService(fakeMls);
    const { ws, pc } = await connectedCaller(service);

    await ice(pc, 'disconnected');
    expect(pc.restarts).toBe(1);
    await answer(ws);
    pc.setConnection('failed');
    await settle();
    expect(pc.iceConnectionState).toBe('disconnected');
    expect(pc.restarts).toBe(2);
    expect(ws.framesOfType('Offer')).toHaveLength(2);
  });

  it('a reconnected media path resets the restart budget', async () => {
    const service = new CallService(fakeMls);
    const { ws, pc } = await connectedCaller(service);

    for (let loss = 0; loss < CALL_ICE_RESTART_ATTEMPTS + 2; loss++) {
      await ice(pc, 'failed');
      await answer(ws);
      await ice(pc, 'connected');
    }
    expect(get(service.callState)).toBe('incall');
    expect(pc.restarts).toBe(CALL_ICE_RESTART_ATTEMPTS + 2);
  });

  /** The callee of a connected call: polite, joined with a resume token, ICE connected. */
  async function connectedCallee(service: CallService) {
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      {
        callId: 'room-1',
        offerSdp: 'START',
        hasVideo: false,
        deviceId: 'device-2',
        ringTimeoutMs: 60_000,
      },
      'me@example.org',
      'device-1'
    );
    const accepted = service.acceptCall('group-1', 'room-1');
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-b' });
    await accepted;
    ws.deliver({ type: 'PeerReady', initiator: false });
    await settle();
    const pc = FakePeerConnection.instances[0];
    pc.setIce('connected');
    pc.setConnection('connected');
    return { ws, pc };
  }

  /** The initiator's (restart) offer reaching the polite side. */
  async function offer(ws: FakeSocket) {
    ws.deliver({ type: 'Offer', sdp: JSON.stringify({ type: 'offer', sdp: 'v=0 ice-restart' }) });
    await settle();
  }

  it('the polite side never restarts ICE itself: it ASKS the initiator, one request at a time, on its own budget', async () => {
    const service = new CallService(fakeMls);
    const { ws, pc } = await connectedCallee(service);

    await ice(pc, 'disconnected');
    expect(ws.framesOfType('IceRestartRequest')).toHaveLength(1);
    // Until the initiator's offer arrives, a second loss event asks nothing more.
    await ice(pc, 'failed');
    expect(ws.framesOfType('IceRestartRequest')).toHaveLength(1);
    for (let n = 2; n <= CALL_ICE_RESTART_ATTEMPTS; n++) {
      await offer(ws);
      await ice(pc, 'failed');
      expect(ws.framesOfType('IceRestartRequest')).toHaveLength(n);
      expect(get(service.callState)).toBe('incall');
    }
    expect(pc.restarts).toBe(0);
    expect(ws.framesOfType('Offer')).toHaveLength(0);
    expect(get(service.reconnecting)).toBe(true);

    // The initiator never brought the path back: the polite side's budget ends the call.
    await offer(ws);
    await ice(pc, 'failed');
    expect(ws.framesOfType('IceRestartRequest')).toHaveLength(CALL_ICE_RESTART_ATTEMPTS);
    expect(get(service.callState)).toBe('ended');
  });

  it('the initiator honours a restart request even while its own path looks connected', async () => {
    const service = new CallService(fakeMls);
    const { ws, pc } = await connectedCaller(service);

    ws.deliver({ type: 'IceRestartRequest' });
    await settle();
    expect(pc.restarts).toBe(1);

    // Both sides saw the loss: a request arriving while this pairing's offer is in flight adds none.
    ws.deliver({ type: 'IceRestartRequest' });
    await settle();
    expect(pc.restarts).toBe(1);

    // Answered, and still not healed: the next request is honoured, and the budget ends a loop.
    await answer(ws);
    ws.deliver({ type: 'IceRestartRequest' });
    await settle();
    expect(pc.restarts).toBe(2);
    await answer(ws);
    await ice(pc, 'failed');
    expect(pc.restarts).toBe(CALL_ICE_RESTART_ATTEMPTS);
    await answer(ws);
    await ice(pc, 'failed');
    expect(get(service.callState)).toBe('ended');
  });

  it('a resume attempt stuck before its Joined counts as ONE failed attempt at its deadline', async () => {
    const service = new CallService(fakeMls);
    await connectedCaller(service);

    FakeSocket.instances[0].drop();
    const stuck = await resumeAttempt(1);
    // Never opens (a black-holed network): the deadline fails the attempt and arms the next.
    await vi.advanceTimersByTimeAsync(CALL_SIGNALLING_RESUME_TIMEOUT_MS);
    await settle();
    expect(stuck.readyState).toBe(3);
    expect(get(service.callState)).toBe('incall');
    // Opened but never joined: the SAME deadline covers it.
    const opened = await resumeAttempt(2);
    opened.open();
    await vi.advanceTimersByTimeAsync(CALL_SIGNALLING_RESUME_TIMEOUT_MS);
    await settle();
    expect(opened.readyState).toBe(3);
    // The third attempt joins: the call goes on.
    const ws = await resumeAttempt(3);
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-3' });
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(get(service.callState)).toBe('incall');
    expect(FakeSocket.instances).toHaveLength(4);
  });

  it('a mint that never answers cannot outlive the resume attempt: no socket is built past the deadline, and the ladder goes on', async () => {
    const service = new CallService(fakeMls);
    await connectedCaller(service);

    FakeSocket.instances[0].drop();
    ticketMint.answer = new Promise(() => {});
    try {
      const before = FakeSocket.instances.length;
      await vi.advanceTimersByTimeAsync(resumeDelay(1));
      await settle();
      // The mint is still pending: NO socket yet, and the call is not over.
      expect(FakeSocket.instances).toHaveLength(before);
      // At the attempt's own deadline the mint is given up and the attempt fails BEFORE a socket
      // (and so a URL carrying the access token) is built: still no socket.
      await vi.advanceTimersByTimeAsync(CALL_SIGNALLING_RESUME_TIMEOUT_MS);
      await settle();
      expect(FakeSocket.instances).toHaveLength(before);
      expect(get(service.callState)).toBe('incall');
    } finally {
      ticketMint.answer = 'call-ticket';
    }
    // The next attempt joins with the ladder as before: the call survives.
    const ws = await resumeAttempt(2);
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-3' });
    await settle();
    expect(get(service.callState)).toBe('incall');
  });

  it('a path that NEVER connected still ends the call on ICE failed - there is nothing to restore', async () => {
    const service = new CallService(fakeMls);
    const started = service.startCall('group-1', false);
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-1' });
    await started;
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    const pc = FakePeerConnection.instances[0];

    await ice(pc, 'failed');

    expect(pc.restarts).toBe(0);
    expect(['ended', 'idle']).toContain(get(service.callState));
  });

  /** CALL-GATHER-0: a gathering cut short by a working direct pair is not a TURN fault. */
  describe('the no-relay WARN accuses only a call that settled with no working pair', () => {
    async function callWithRelayGap() {
      const service = new CallService(fakeMls);
      const started = service.startCall('group-1', false);
      await settle();
      const ws = FakeSocket.instances[0];
      ws.open();
      ws.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-1' });
      await started;
      ws.deliver({ type: 'PeerReady', initiator: true });
      await settle();
      const pc = FakePeerConnection.instances[0];
      const { appendLog } = await import('$lib/utils/sessionLog');
      vi.mocked(appendLog).mockClear();
      // Gathering ends with host candidates only, ICE still checking.
      pc.iceConnectionState = 'checking';
      const onCandidate = pc.onicecandidate as unknown as (e: {
        candidate: RTCIceCandidate | null;
      }) => void;
      onCandidate({ candidate: { type: 'host' } as RTCIceCandidate });
      onCandidate({ candidate: null });
      const warned = () =>
        vi
          .mocked(appendLog)
          .mock.calls.some(([l]) => String(l).includes('WARN no TURN relay candidate'));
      return { pc, warned };
    }

    it('is silent when the direct pair then connects', async () => {
      const { pc, warned } = await callWithRelayGap();
      expect(warned()).toBe(false);
      await ice(pc, 'connected');
      expect(warned()).toBe(false);
    });

    it('warns when ICE then fails without ever connecting', async () => {
      const { pc, warned } = await callWithRelayGap();
      await ice(pc, 'failed');
      expect(warned()).toBe(true);
    });
  });

  // Review F6 of #2830: a socket lost DURING THE RING recorded the outage baseline from the peer
  // connection built for the ring (no media, `null`), and that baseline outlived the ring - so a
  // later outage whose path still read `connected` while carrying nothing was never restarted.
  it('a signalling loss during the ring leaves no baseline: a later dead-but-"connected" path is restarted', async () => {
    const service = new CallService(fakeMls);
    const started = service.startCall('group-1', false);
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-1' });
    await started;
    const pc = FakePeerConnection.instances[0];
    expect(pc.inboundPackets).toBeNull();

    // The caller's socket drops while it rings, and the seat is resumed - nobody answered yet.
    ws.drop();
    await settle();
    const ws2 = await resumeAttempt(1);
    ws2.open();
    ws2.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-2' });
    await settle();

    // The callee answers: the ring's peer connection is adopted, the call connects and carries audio.
    ws2.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    await answer(ws2);
    pc.setIce('connected');
    pc.setConnection('connected');
    pc.inboundPackets = 500;
    expect(get(service.callState)).toBe('incall');

    // An outage: the socket drops, comes back, and the path still SAYS connected - with no packet.
    ws2.drop();
    await settle();
    const ws3 = await resumeAttempt(1);
    ws3.open();
    ws3.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-3' });
    ws3.deliver({ type: 'PeerReady', initiator: true, resumed: true });
    await settle();
    expect(pc.restarts).toBe(1);
    expect(ws3.framesOfType('Offer')).toHaveLength(1);
  });

  /**
   * The three outages of the 2026-10-19 bench reading of `1.3.1-alpha.2`, replayed. The Mi 9T is
   * the POLITE callee whose Wi-Fi goes off; the iPhone is the INITIATOR, whose own socket never
   * drops. Each side is driven alone, with the frames the relay sends it in that outage.
   */
  describe('the bench outages of 2026-10-19, replayed', () => {
    /** Steps attempts `from..to`, each refused at once by a network that is still off. */
    async function failAttempts(from: number, to: number) {
      for (let n = from; n <= to; n++) {
        const ws = await resumeAttempt(n);
        ws.drop();
        await settle();
      }
    }

    it('6 s (PASS on alpha.2, kept): the media came back on its own, so nothing is restarted', async () => {
      const service = new CallService(fakeMls);
      const { pc } = await connectedCallee(service);
      pc.inboundPackets = 300;

      FakeSocket.instances[0].drop();
      await ice(pc, 'disconnected');
      await failAttempts(1, 2); // +1 s, +3 s: still off
      // The network is back at +6 s: ICE heals on its own and audio flows again.
      pc.inboundPackets = 420;
      await ice(pc, 'connected');
      const ws = await resumeAttempt(3); // +7 s
      ws.open();
      ws.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-c' });
      ws.deliver({ type: 'PeerReady', initiator: false, resumed: true });
      await settle();

      expect(ws.framesOfType('IceRestartRequest')).toHaveLength(0);
      expect(get(service.reconnecting)).toBe(false);
      expect(get(service.callState)).toBe('incall');
    });

    it('14 s, the Mi (polite): resumed at +15 s, finds no packet since the break, and ASKS for the restart that brings the audio back', async () => {
      const service = new CallService(fakeMls);
      const { pc } = await connectedCallee(service);
      pc.inboundPackets = 300;

      FakeSocket.instances[0].drop();
      await ice(pc, 'disconnected');
      pc.setConnection('failed');
      await settle();
      expect(get(service.callState)).toBe('incall');

      await failAttempts(1, 4); // +1, +3, +7, +11 s
      const ws = await resumeAttempt(5); // +15 s - was +31 s on the uncapped ladder
      expect([1, 2, 3, 4, 5].reduce((t, n) => t + resumeDelay(n), 0)).toBe(15_000);
      ws.open();
      ws.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-c' });
      ws.deliver({ type: 'PeerReady', initiator: false, resumed: true });
      await settle();

      // Not one packet arrived across the outage: the polite side asks, on the NEW socket.
      expect(ws.framesOfType('IceRestartRequest')).toHaveLength(1);
      expect(get(service.reconnecting)).toBe(true);
      // The initiator's restart offer arrives and is answered; ICE reconnects; audio is back.
      await offer(ws);
      expect(ws.framesOfType('Answer')).toHaveLength(1);
      pc.inboundPackets = 360;
      pc.setConnection('connected');
      await ice(pc, 'connected');
      expect(get(service.reconnecting)).toBe(false);
      expect(get(service.callState)).toBe('incall');
    });

    it('14 s, the iPhone (initiator): its first restart offer died in the dead socket; on the resume it rolls it back and offers again', async () => {
      const service = new CallService(fakeMls);
      const { ws, pc } = await connectedCaller(service);
      pc.inboundPackets = 500;

      // The path drops; the restart offer goes to the relay, which hands it to the Mi's DEAD
      // socket. Nothing answers it: the connection is left in `have-local-offer`.
      await ice(pc, 'disconnected');
      await ice(pc, 'failed');
      expect(pc.restarts).toBe(1);
      expect(pc.signalingState).toBe('have-local-offer');

      // The Mi resumes before the relay held its old socket dead: no PeerAway, straight PeerReady.
      ws.deliver({ type: 'PeerReady', initiator: true, resumed: true });
      await settle();
      expect(pc.rollbacks).toBe(1);
      expect(pc.restarts).toBe(2);
      expect(ws.framesOfType('Offer')).toHaveLength(2);

      // The Mi's own request crosses that offer: it is not a second restart.
      ws.deliver({ type: 'IceRestartRequest' });
      await settle();
      expect(pc.restarts).toBe(2);

      await answer(ws);
      expect(pc.signalingState).toBe('stable');
      await ice(pc, 'connected');
      expect(get(service.reconnecting)).toBe(false);
      expect(get(service.callState)).toBe('incall');
    });

    it('F6: the POLITE side rolls back its own unanswered offer on a resume, by design and not by collision', async () => {
      const service = new CallService(fakeMls);
      const { ws, pc } = await connectedCallee(service);
      pc.inboundPackets = 300;
      // A renegotiation (a camera turned on) whose answer died with the dead socket.
      pc.signalingState = 'have-local-offer';

      ws.deliver({ type: 'PeerReady', initiator: false, resumed: true });
      await settle();

      expect(pc.rollbacks).toBe(1);
      expect(pc.signalingState).toBe('stable');
      expect(get(service.callState)).toBe('incall');
      // Audio kept flowing: the rollback is the only action, no restart is asked for it.
      expect(ws.framesOfType('IceRestartRequest')).toHaveLength(0);
    });

    it('a polite side in `stable` on a resume rolls nothing back', async () => {
      const service = new CallService(fakeMls);
      const { ws, pc } = await connectedCallee(service);
      pc.inboundPackets = 300;
      ws.deliver({ type: 'PeerReady', initiator: false, resumed: true });
      await settle();
      expect(pc.rollbacks).toBe(0);
    });

    it('a stale answer to a rolled-back offer is dropped, never a call failure', async () => {
      const service = new CallService(fakeMls);
      const { ws, pc } = await connectedCaller(service);

      await ice(pc, 'disconnected');
      await answer(ws);
      await answer(ws); // a second answer: nothing of ours is pending
      expect(get(service.callState)).toBe('incall');
      expect(pc.signalingState).toBe('stable');
    });

    it('90 s, the Mi: gives up by its attempt budget, inside the relay grace', async () => {
      const service = new CallService(fakeMls);
      await connectedCallee(service);

      FakeSocket.instances[0].drop();
      await failAttempts(1, CALL_SIGNALLING_RESUME_ATTEMPTS);

      expect(get(service.callState)).toBe('ended');
      expect(get(service.reconnecting)).toBe(false);
    });

    it('90 s, the iPhone: told PeerAway once the relay holds the Mi dead, then PeerLeft at the grace - and the call ENDS', async () => {
      const service = new CallService(fakeMls);
      const { ws, pc } = await connectedCaller(service);

      await ice(pc, 'disconnected');
      await ice(pc, 'failed');
      // Within 30 s: the Mi answered no keepalive ping (`keepalive-lost`), its seat goes away.
      ws.deliver({ type: 'PeerAway' });
      await settle();
      expect(get(service.reconnecting)).toBe(true);
      await ice(pc, 'failed');
      expect(pc.restarts).toBe(1);

      // 60 s later the seat's grace runs out: the relay ANSWERS, and the screen leaves "Reconnexion...".
      ws.deliver({ type: 'PeerLeft' });
      await settle();
      expect(get(service.callState)).toBe('ended');
      expect(get(service.reconnecting)).toBe(false);
    });

    /** The number the latest offer this side sent carries. */
    const lastOfferSeq = (ws: FakeSocket) =>
      (JSON.parse(ws.framesOfType('Offer').at(-1)!.sdp as string) as { seq: number }).seq;
    /** The peer's answer to offer `seq`, numbered as a current client numbers it. */
    const answerTo = (seq: number) => ({
      type: 'Answer',
      sdp: JSON.stringify({ type: 'answer', sdp: `v=0 answer #${seq}`, seq }),
    });

    it('with every description operation ASYNCHRONOUS, a late answer to the rolled-back offer never fails the call nor pairs with its replacement, whenever it lands', async () => {
      // The answer to the offer that went into the dead socket is delivered at EVERY point of the
      // resume: before, during and after the rollback and the new offer. Only the queue and the
      // offer number keep it from an InvalidStateError or from being applied to the new offer.
      for (let turns = 0; turns <= 24; turns += 2) {
        FakeSocket.instances = [];
        FakePeerConnection.instances = [];
        const service = new CallService(fakeMls);
        const { ws, pc } = await connectedCaller(service);
        await ice(pc, 'disconnected');
        const lost = lastOfferSeq(ws);
        // Longer than the queue's hand-off between two steps, so a step run BESIDE the queue
        // overlaps the rollback (measured: at 3 turns a bypass of the queue went unnoticed; at 8,
        // turning `enqueueIceRestartOffer` into a direct call fails this test, as does removing
        // the offer-number check).
        pc.latency = 8;

        ws.deliver({ type: 'PeerReady', initiator: true, resumed: true });
        for (let i = 0; i < turns; i++) await Promise.resolve();
        ws.deliver(answerTo(lost));
        await settle();

        expect(get(service.callState), `turns=${turns}`).toBe('incall');
        const latest = lastOfferSeq(ws);
        expect(latest, `turns=${turns}`).toBeGreaterThan(lost);
        expect(pc.signalingState, `turns=${turns}`).toBe('have-local-offer');
        ws.deliver(answerTo(latest));
        await settle();
        expect(pc.signalingState, `turns=${turns}`).toBe('stable');
        expect(pc.remoteDescription?.sdp, `turns=${turns}`).toBe(`v=0 answer #${latest}`);
        service.endCall();
      }
    });

    it('an answer to an earlier offer is dropped while a later one is pending', async () => {
      const service = new CallService(fakeMls);
      const { ws, pc } = await connectedCaller(service);
      await ice(pc, 'disconnected');
      const lost = lastOfferSeq(ws);
      ws.deliver({ type: 'PeerReady', initiator: true, resumed: true });
      await settle();
      expect(pc.rollbacks).toBe(1);

      ws.deliver(answerTo(lost));
      await settle();
      expect(pc.signalingState).toBe('have-local-offer');
      expect(get(service.callState)).toBe('incall');
    });

    it('the polite side answers with the number of the offer it answers', async () => {
      const service = new CallService(fakeMls);
      const { ws } = await connectedCallee(service);
      ws.deliver({
        type: 'Offer',
        sdp: JSON.stringify({ type: 'offer', sdp: 'v=0 ice-restart', seq: 7 }),
      });
      await settle();
      const answer = JSON.parse(ws.framesOfType('Answer').at(-1)!.sdp as string);
      expect(answer).toMatchObject({ type: 'answer', seq: 7 });
    });

    it('an engine that cannot CREATE the restart offer ends the call, and says why', async () => {
      const { appendLog } = await import('$lib/utils/sessionLog');
      const service = new CallService(fakeMls);
      const { pc } = await connectedCaller(service);
      pc.offerError = new Error('OperationError: refused');

      await ice(pc, 'disconnected');

      expect(get(service.callState)).toBe('ended');
      expect(vi.mocked(appendLog).mock.calls.map(([l]) => l)).toContain(
        '[Call] terminal failure: ICE restart offer could not be made: Error: OperationError: refused - ending call'
      );
    });

    it('a peer that keeps dropping its signalling cannot restart for ever: the budget counts per media loss, across pairings', async () => {
      const service = new CallService(fakeMls);
      const { ws, pc } = await connectedCaller(service);

      await ice(pc, 'failed');
      expect(pc.restarts).toBe(1);
      for (let flap = 2; flap <= CALL_ICE_RESTART_ATTEMPTS; flap++) {
        ws.deliver({ type: 'PeerAway' });
        ws.deliver({ type: 'PeerReady', initiator: true, resumed: true });
        await settle();
        expect(pc.restarts).toBe(flap);
        expect(get(service.callState)).toBe('incall');
      }
      // The path never came back across three pairings: the next one ends the call.
      ws.deliver({ type: 'PeerAway' });
      ws.deliver({ type: 'PeerReady', initiator: true, resumed: true });
      await settle();
      expect(pc.restarts).toBe(CALL_ICE_RESTART_ATTEMPTS);
      expect(get(service.callState)).toBe('ended');
    });

    it('a restart that WORKED is refunded on packet evidence, even when ICE never left connected: four blips do not end a call', async () => {
      const service = new CallService(fakeMls);
      const { ws, pc } = await connectedCaller(service);
      pc.inboundPackets = 100;

      for (let blip = 1; blip <= CALL_ICE_RESTART_ATTEMPTS + 1; blip++) {
        // The Mi drops its signalling; ICE on this side never leaves `connected`.
        ws.deliver({ type: 'PeerAway' });
        await settle();
        ws.deliver({ type: 'PeerReady', initiator: true, resumed: true });
        await settle();
        // No packet across the outage: the evidence forces a restart.
        expect(pc.restarts, `blip ${blip}`).toBe(blip);
        await answer(ws);
        // The restart worked: audio flows again, ICE still reads `connected` throughout.
        pc.inboundPackets += 50;
        expect(pc.iceConnectionState).toBe('connected');
        expect(get(service.callState), `blip ${blip}`).toBe('incall');
      }
    });

    it('a restart dropped before it was sent (its pairing broke while it queued) costs no budget', async () => {
      const service = new CallService(fakeMls);
      const { ws, pc } = await connectedCaller(service);

      // The request is decided, then queued behind the PeerAway that arrived in the same tick:
      // when its turn comes the pairing is gone, and it is dropped unsent.
      ws.deliver({ type: 'IceRestartRequest' });
      ws.deliver({ type: 'PeerAway' });
      await settle();
      expect(pc.restarts).toBe(0);
      ws.deliver({ type: 'PeerReady', initiator: true, resumed: true });
      await settle();

      // The WHOLE budget is still there: three restarts go out before the fourth loss ends it.
      for (let n = 1; n <= CALL_ICE_RESTART_ATTEMPTS; n++) {
        await ice(pc, 'failed');
        expect(pc.restarts).toBe(n);
        expect(get(service.callState)).toBe('incall');
        await answer(ws);
      }
      await ice(pc, 'failed');
      expect(get(service.callState)).toBe('ended');
    });

    it('steps queued for the SAME call, arriving after its hangup, are dropped SILENTLY and fail nothing', async () => {
      const { appendLog } = await import('$lib/utils/sessionLog');
      const service = new CallService(fakeMls);
      const { ws, pc } = await connectedCaller(service);
      pc.latency = 8;

      // An ordinary hangup: the MLS hangup ends the call, and the relay's frames - a PeerLeft
      // among them - still arrive. They are expected, so no line names them.
      ws.deliver({ type: 'IceRestartRequest' });
      ws.deliver({ type: 'IceRestartRequest' });
      ws.deliver({ type: 'PeerLeft' });
      vi.mocked(appendLog).mockClear();
      service.endCall();
      await settle();

      const lines = vi.mocked(appendLog).mock.calls.map(([l]) => l as string);
      expect(lines.filter((l) => l.includes('dropped - the call is now'))).toHaveLength(0);
      expect(lines.some((l) => l.includes('terminal failure'))).toBe(false);
      expect(get(service.callState)).toBe('ended');
    });

    it('steps that outlived their call into the next state (cleaned up) are dropped and logged ONCE', async () => {
      const { appendLog } = await import('$lib/utils/sessionLog');
      const service = new CallService(fakeMls);
      const { ws } = await connectedCaller(service);

      ws.deliver({ type: 'IceRestartRequest' });
      ws.deliver({ type: 'PeerLeft' });
      vi.mocked(appendLog).mockClear();
      service.endCall();
      // The ended summary's 1.5 s passes BEFORE the queued steps get their turn (synchronous
      // advance: no microtask runs), so they meet a different call - none.
      vi.advanceTimersByTime(2_000);
      expect(get(service.callState)).toBe('idle');
      await settle();

      const lines = vi.mocked(appendLog).mock.calls.map(([l]) => l as string);
      expect(lines.filter((l) => l.includes('dropped - the call is now none'))).toHaveLength(1);
      expect(lines.some((l) => l.includes('terminal failure'))).toBe(false);
    });

    it('no refund without evidence: unreadable stats across a resume give nothing back', async () => {
      const service = new CallService(fakeMls);
      const { ws, pc } = await connectedCaller(service);
      expect(pc.inboundPackets).toBeNull();

      await ice(pc, 'disconnected');
      expect(pc.restarts).toBe(1);
      await answer(ws);
      // ICE recovers without the browser saying so (no transition event): only evidence refunds.
      pc.iceConnectionState = 'connected';
      ws.deliver({ type: 'PeerAway' });
      ws.deliver({ type: 'PeerReady', initiator: true, resumed: true });
      await settle();
      expect(pc.restarts).toBe(1);

      // The first restart is still charged: two more, then the call ends.
      for (let n = 2; n <= CALL_ICE_RESTART_ATTEMPTS; n++) {
        await ice(pc, 'failed');
        expect(pc.restarts).toBe(n);
        await answer(ws);
      }
      await ice(pc, 'failed');
      expect(get(service.callState)).toBe('ended');
    });
  });
});

/**
 * THE OS TAKING THE MICROPHONE (WP-C-BG-I, CALL-IOS-MIC-HIDDEN): measured on the iPhone, locked or in
 * the background, the capture track goes `muted` while the call and its WebRTC stack keep running -
 * the partner hears nothing and, before this, nothing said why. The sender tells the partner over
 * the relay; each pairing rebuilds that state from the sender's own truth.
 */
describe('a microphone the system took', () => {
  /** A capture track whose `mute` / `unmute` the OS fires - an EventTarget, as the real one is. */
  class FakeMic extends EventTarget {
    kind = 'audio';
    enabled = true;
    muted = false;
    readyState = 'live';
    stop = vi.fn();
    systemTakes() {
      this.muted = true;
      this.dispatchEvent(new Event('mute'));
    }
    systemGivesBack() {
      this.muted = false;
      this.dispatchEvent(new Event('unmute'));
    }
  }

  let mic: FakeMic;
  beforeEach(() => {
    mic = new FakeMic();
    const stream = {
      getTracks: () => [mic],
      getVideoTracks: () => [],
      getAudioTracks: () => [mic],
    };
    vi.stubGlobal('navigator', {
      ...navigator,
      mediaDevices: { getUserMedia: vi.fn(async () => stream) },
    });
  });

  async function pairedCaller(service: CallService) {
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    return ws;
  }

  it('tells the other party when the system takes the microphone and when it gives it back', async () => {
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    const service = new CallService(fakeMls);
    const ws = await pairedCaller(service);

    mic.systemTakes();
    expect(get(service.localMicSuspended)).toBe(true);
    expect(ws.framesOfType('MicSuspended')).toEqual([{ type: 'MicSuspended', suspended: true }]);
    // Not the user's mute: the button state is untouched.
    expect(get(service.isMuted)).toBe(false);

    mic.systemGivesBack();
    expect(get(service.localMicSuspended)).toBe(false);
    expect(ws.framesOfType('MicSuspended').at(-1)).toEqual({
      type: 'MicSuspended',
      suspended: false,
    });
    // The screen was hidden while it lasted: the user is told on the way back.
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it('shows what the other party said, and clears it when it says the microphone is back', async () => {
    const service = new CallService(fakeMls);
    const ws = await pairedCaller(service);

    ws.deliver({ type: 'MicSuspended', suspended: true });
    await settle();
    expect(get(service.peerMicSuspended)).toBe(true);
    ws.deliver({ type: 'MicSuspended', suspended: false });
    await settle();
    expect(get(service.peerMicSuspended)).toBe(false);
  });

  it('says nothing before the pairing, and announces a microphone still held when the pair forms', async () => {
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);

    mic.systemTakes();
    expect(get(service.localMicSuspended)).toBe(true);
    expect(ws.framesOfType('MicSuspended')).toHaveLength(0);

    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    expect(ws.framesOfType('MicSuspended')).toEqual([{ type: 'MicSuspended', suspended: true }]);
  });

  it("forgets the other party's report at a new pairing: a `false` lost with a socket cannot leave it stuck", async () => {
    const service = new CallService(fakeMls);
    const ws = await pairedCaller(service);
    ws.deliver({ type: 'MicSuspended', suspended: true });
    await settle();
    expect(get(service.peerMicSuspended)).toBe(true);

    ws.deliver({ type: 'PeerReady', initiator: true, resumed: true });
    await settle();
    expect(get(service.peerMicSuspended)).toBe(false);
  });

  it("clears the other party's report when it goes away: no fresh evidence, no claim", async () => {
    const service = new CallService(fakeMls);
    const ws = await pairedCaller(service);
    ws.deliver({ type: 'MicSuspended', suspended: true });
    await settle();
    expect(get(service.peerMicSuspended)).toBe(true);

    ws.deliver({ type: 'PeerAway' });
    await settle();
    expect(get(service.peerMicSuspended)).toBe(false);
  });

  it('names the state a dead socket could not carry, and re-announces it after a RESUMED pairing', async () => {
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const service = new CallService(fakeMls);
      const started = service.startCall('group-1', false);
      await settle();
      const ws = FakeSocket.instances[0];
      ws.open();
      ws.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-1' });
      await started;
      ws.deliver({ type: 'PeerReady', initiator: true });
      await settle();
      const pc = FakePeerConnection.instances[0];
      pc.setIce('connected');
      pc.setConnection('connected');

      ws.drop();
      vi.mocked(appendLog).mockClear();
      mic.systemTakes();
      expect(get(service.localMicSuspended)).toBe(true);
      expect(ws.framesOfType('MicSuspended')).toHaveLength(0);
      expect(
        vi
          .mocked(appendLog)
          .mock.calls.some(([line]) =>
            /\[Call\] signalling MicSuspended NOT sent - socket/.test(String(line))
          )
      ).toBe(true);

      await vi.advanceTimersByTimeAsync(
        cappedReconnectDelayMs(0, CALL_SIGNALLING_RESUME_MAX_DELAY_MS)
      );
      await settle();
      const ws2 = FakeSocket.instances[1];
      ws2.open();
      ws2.deliver({ type: 'Joined', room_id: 'room-1', resume_token: 'resume-2' });
      ws2.deliver({ type: 'PeerReady', initiator: true, resumed: true });
      await settle();
      expect(ws2.framesOfType('MicSuspended')).toEqual([{ type: 'MicSuspended', suspended: true }]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('the audio focus another app took (D056, decided 2026-11-12)', () => {
    it('a loss silences the microphone and tells both ends; its return gives the sound back', async () => {
      const { showToast } = await import('$lib/stores/toast.svelte');
      vi.mocked(showToast).mockClear();
      const service = new CallService(fakeMls);
      const ws = await pairedCaller(service);

      service.onAudioFocus('lost');
      expect(mic.enabled).toBe(false);
      expect(get(service.localMicSuspended)).toBe(true);
      expect(ws.framesOfType('MicSuspended')).toEqual([{ type: 'MicSuspended', suspended: true }]);
      // Never the member's own mute, and never a hang-up.
      expect(get(service.isMuted)).toBe(false);
      expect(get(service.callState)).not.toBe('idle');

      service.onAudioFocus('lost');
      expect(ws.framesOfType('MicSuspended')).toHaveLength(1);

      service.onAudioFocus('gained');
      expect(mic.enabled).toBe(true);
      expect(get(service.localMicSuspended)).toBe(false);
      expect(ws.framesOfType('MicSuspended').at(-1)).toEqual({
        type: 'MicSuspended',
        suspended: false,
      });
      expect(showToast).toHaveBeenCalledTimes(1);
    });

    it("gives back the member's OWN mute: muted before stays muted, a tap during the loss stays silent until it ends", async () => {
      const service = new CallService(fakeMls);
      await pairedCaller(service);

      service.toggleMute();
      service.onAudioFocus('lost');
      service.onAudioFocus('gained');
      expect(get(service.isMuted)).toBe(true);
      expect(mic.enabled).toBe(false);

      service.onAudioFocus('lost');
      service.toggleMute();
      expect(get(service.isMuted)).toBe(false);
      expect(mic.enabled).toBe(false);
      service.onAudioFocus('gained');
      expect(mic.enabled).toBe(true);
    });

    it('the focus and the system hold do not clear each other: the last to let go frees the microphone', async () => {
      const service = new CallService(fakeMls);
      const ws = await pairedCaller(service);

      service.onAudioFocus('lost');
      mic.systemTakes();
      expect(ws.framesOfType('MicSuspended')).toHaveLength(1);
      mic.systemGivesBack();
      expect(get(service.localMicSuspended)).toBe(true);
      expect(ws.framesOfType('MicSuspended')).toHaveLength(1);

      service.onAudioFocus('gained');
      expect(get(service.localMicSuspended)).toBe(false);
      expect(ws.framesOfType('MicSuspended').at(-1)).toEqual({
        type: 'MicSuspended',
        suspended: false,
      });
    });

    it('a focus lost before the pairing is announced when the pair forms', async () => {
      const service = new CallService(fakeMls);
      const ws = await callerJoined(service);
      service.onAudioFocus('lost');
      expect(ws.framesOfType('MicSuspended')).toHaveLength(0);
      ws.deliver({ type: 'PeerReady', initiator: true });
      await settle();
      expect(ws.framesOfType('MicSuspended')).toEqual([{ type: 'MicSuspended', suspended: true }]);
    });

    it("a second loss while held keeps the first one's start: the member is told the whole length", async () => {
      const { showToast } = await import('$lib/stores/toast.svelte');
      vi.mocked(showToast).mockClear();
      const service = new CallService(fakeMls);
      await pairedCaller(service);
      const now = vi.spyOn(performance, 'now');
      try {
        now.mockReturnValue(1_000);
        service.onAudioFocus('lost');
        now.mockReturnValue(6_000);
        service.onAudioFocus('lost');
        now.mockReturnValue(11_000);
        service.onAudioFocus('gained');
      } finally {
        now.mockRestore();
      }
      expect(String(vi.mocked(showToast).mock.calls[0][0])).toContain('10');
    });

    it('a gain with no loss before it changes nothing', async () => {
      const service = new CallService(fakeMls);
      const ws = await pairedCaller(service);
      service.onAudioFocus('gained');
      expect(mic.enabled).toBe(true);
      expect(ws.framesOfType('MicSuspended')).toHaveLength(0);
    });

    /**
     * A PERMANENT LOSS IS NEVER FOLLOWED BY A GAIN (a video started in another app): the member's tap
     * is the way back - ONE tap on a control that shows the call muted asks the focus again and
     * leaves the member's own mute alone; a refusal keeps the hold and says why.
     */
    it('LOSS, no gain ever, then the member taps once: the tap asks, a refusal keeps the hold, a grant ends it', async () => {
      const { showToast } = await import('$lib/stores/toast.svelte');
      vi.mocked(showToast).mockClear();
      const service = new CallService(fakeMls);
      const ws = await pairedCaller(service);
      const ask = vi.fn();
      service.setAudioFocusAsker(ask);

      service.onAudioFocus('lost');
      expect(get(service.audioFocusHeld)).toBe(true);
      service.muteButtonTap(); // the control shows muted: the member wants to be heard
      expect(ask.mock.calls).toEqual([['an unmute tap while held']]);
      expect(get(service.isMuted)).toBe(false);
      expect(mic.enabled).toBe(false);

      service.onAudioFocus('refused');
      expect(mic.enabled).toBe(false);
      expect(get(service.localMicSuspended)).toBe(true);
      expect(showToast).toHaveBeenCalledTimes(1);

      service.onAudioFocus('gained');
      expect(mic.enabled).toBe(true);
      expect(get(service.audioFocusHeld)).toBe(false);
      expect(ws.framesOfType('MicSuspended').at(-1)).toEqual({
        type: 'MicSuspended',
        suspended: false,
      });
    });

    it('a tap with no hold asks nothing', async () => {
      const service = new CallService(fakeMls);
      await pairedCaller(service);
      const ask = vi.fn();
      service.setAudioFocusAsker(ask);
      service.muteButtonTap();
      expect(ask).not.toHaveBeenCalled();
      expect(get(service.isMuted)).toBe(true);
    });

    it('a member who had muted before the hold unmutes with one tap, which also asks the focus', async () => {
      const service = new CallService(fakeMls);
      await pairedCaller(service);
      const ask = vi.fn();
      service.setAudioFocusAsker(ask);
      service.muteButtonTap(); // muted by the member
      service.onAudioFocus('lost');

      service.muteButtonTap();
      expect(get(service.isMuted)).toBe(false);
      expect(ask.mock.calls).toEqual([['an unmute tap']]);
      expect(mic.enabled).toBe(false);
      service.onAudioFocus('gained');
      expect(mic.enabled).toBe(true);
    });

    it("a mute control's unmute while held asks the focus and leaves the member's own mute alone", async () => {
      const service = new CallService(fakeMls);
      await pairedCaller(service);
      const ask = vi.fn();
      service.setAudioFocusAsker(ask);
      service.onAudioFocus('lost');

      service.muteButtonTap();
      expect(ask).toHaveBeenCalledWith('an unmute tap while held');
      expect(get(service.isMuted)).toBe(false);

      service.onAudioFocus('gained');
      service.muteButtonTap(); // no hold: the member's own toggle
      expect(get(service.isMuted)).toBe(true);
    });

    it("a service gone while held releases the hold to the member's own state", async () => {
      const service = new CallService(fakeMls);
      await pairedCaller(service);
      service.onAudioFocus('lost');
      service.onAudioFocus('released');
      expect(mic.enabled).toBe(true);
      expect(get(service.localMicSuspended)).toBe(false);
    });

    it('a capture starts unheld whatever a hold left behind', async () => {
      const service = new CallService(fakeMls);
      // A hold no cleanup cleared (the state a late event could leave on a path that skipped it).
      (service as unknown as { focusLostSince: number | null }).focusLostSince = 1;
      await pairedCaller(service);
      service.toggleMute();
      service.toggleMute();
      expect(mic.enabled).toBe(true);
    });

    it('a late loss after the call ended reaches nothing, and the next call starts unheld', async () => {
      const first = new CallService(fakeMls);
      await pairedCaller(first);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        first.endCall();
        await settle();
        // During the ended summary: the capture still exists, the call does not.
        first.onAudioFocus('lost');
        expect(get(first.audioFocusHeld)).toBe(false);
        expect(get(first.localMicSuspended)).toBe(false);
        vi.advanceTimersByTime(1_500);
      } finally {
        vi.useRealTimers();
      }
      expect(get(first.callState)).toBe('idle');
      first.onAudioFocus('lost');
      expect(get(first.audioFocusHeld)).toBe(false);

      // The same service places the next call: nothing of the late event is carried over.
      const started = first.startCall('group-1', false);
      await settle();
      const ws = FakeSocket.instances[FakeSocket.instances.length - 1];
      ws.open();
      ws.deliver({ type: 'Joined', room_id: 'room-2' });
      await started;
      ws.deliver({ type: 'PeerReady', initiator: true });
      await settle();
      expect(mic.enabled).toBe(true);
      expect(get(first.audioFocusHeld)).toBe(false);
      expect(ws.framesOfType('MicSuspended')).toHaveLength(0);
    });

    /**
     * A hold that ends WITH the call (a hang-up while held) is not given back: no track enabled, no
     * `MicSuspended: false`, no "suspended for N s" toast - and a `released` landing in the ended
     * summary changes nothing either (re-review of #3395).
     */
    it('a hang-up while held enables nothing, sends nothing and toasts nothing', async () => {
      const { showToast } = await import('$lib/stores/toast.svelte');
      const service = new CallService(fakeMls);
      const ws = await pairedCaller(service);
      service.onAudioFocus('lost');
      vi.mocked(showToast).mockClear();
      const framesBefore = ws.framesOfType('MicSuspended').length;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        service.endCall();
        await settle();
        service.onAudioFocus('released');
        expect(mic.enabled).toBe(false);
        vi.advanceTimersByTime(1_500);
      } finally {
        vi.useRealTimers();
      }
      expect(ws.framesOfType('MicSuspended')).toHaveLength(framesBefore);
      expect(vi.mocked(showToast).mock.calls.filter((c) => c[1] === 'error')).toEqual([]);
    });
  });

  it('a track handed over already muted counts from the start', async () => {
    mic.muted = true;
    const service = new CallService(fakeMls);
    await callerJoined(service);
    expect(get(service.localMicSuspended)).toBe(true);
  });

  it('leaves no state and no listener behind when the call ends', async () => {
    const service = new CallService(fakeMls);
    const ws = await pairedCaller(service);
    mic.systemTakes();
    ws.deliver({ type: 'MicSuspended', suspended: true });
    await settle();

    service.endCall();
    await settle();
    expect(get(service.localMicSuspended)).toBe(false);
    expect(get(service.peerMicSuspended)).toBe(false);
    const sentBefore = ws.sent.length;
    mic.systemGivesBack();
    expect(ws.sent.length).toBe(sentBefore);
  });
});

/**
 * THE FIRST PRODUCTION CALLS ARE AUDIO ONLY (owner, 2026-10-21), and hiding the video button is not
 * what holds that: an invite with `hasVideo: true` - from a modified client, or later from a build
 * with video - reaches an audio-only build too, and accepting it used to open the camera with no
 * control on screen to close it. Every camera open is refused at the service.
 */
describe('an audio-only build (CALLS_VIDEO_ENABLED off)', () => {
  beforeEach(() => {
    features.CALLS_VIDEO_ENABLED = false;
  });
  afterEach(() => {
    features.CALLS_VIDEO_ENABLED = true;
  });

  const videoAsked = () =>
    vi
      .mocked(navigator.mediaDevices.getUserMedia)
      .mock.calls.filter(([c]) => !!(c as MediaStreamConstraints).video);

  it('accepts a VIDEO invite as an audio call and never asks for a camera', async () => {
    const service = new CallService(fakeMls);
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      {
        callId: 'room-1',
        offerSdp: 'START',
        hasVideo: true,
        deviceId: 'device-2',
        ringTimeoutMs: 60_000,
      },
      'me@example.org',
      'device-1'
    );
    expect(service.incomingHasVideo).toBe(false);

    // Even an explicit `video: true` from a caller of the API.
    const accepted = service.acceptCall('group-1', 'room-1', true);
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });
    await accepted;

    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalled();
    expect(videoAsked()).toHaveLength(0);
    expect(cameras).toHaveLength(0);
  });

  it('places an audio call when asked for video, and the invite says no video', async () => {
    const service = new CallService(fakeMls);
    const started = service.startCall('group-1', true);
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });
    await started;

    expect(videoAsked()).toHaveLength(0);
    const { apiFetch } = await import('$lib/utils/apiFetch');
    const ring = vi
      .mocked(apiFetch)
      .mock.calls.find(([url]) => String(url).includes('/calls/ring'));
    expect(JSON.parse(String((ring![1] as RequestInit).body)).hasVideo).toBe(false);
  });

  it('never opens the camera from the call screen', async () => {
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();

    await service.toggleVideo();
    expect(videoAsked()).toHaveLength(0);
    expect(FakePeerConnection.instances[0].senders.filter((x) => x.track)).toHaveLength(1);
  });

  it("receives the peer's video under its transforms and never shows it", async () => {
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    const pc = FakePeerConnection.instances[0];

    const created = pc.remoteOfferAdds('video');
    // Decrypted, so the E2E path check still judges this m-line rather than ending the call.
    expect((created.receiver.transform as FakeTransform).options.side).toBe('receiver');
    const shown = get(service.remoteStream)?.getTracks() ?? [];
    expect(shown.some((t) => (t as MediaStreamTrack).kind === 'video')).toBe(false);
  });
});

/** The media keys: one per direction, logged as a hash, and a mismatch the user SEES (F5 of #1997). */
describe('the call keys (port of #2013, 2026-10-21)', () => {
  const byte = (b: ArrayBuffer) => new Uint8Array(b)[0];
  const CALLER = 'r'.charCodeAt(0); // the last byte of `room-1|caller`
  const CALLEE = 'e'.charCodeAt(0); // the last byte of `room-1|callee`
  const logLines = async () => {
    const { appendLog } = await import('$lib/utils/sessionLog');
    return vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
  };
  /** A message the worker's transforms post, delivered to the service's handler. */
  const fromWorker = (data: Record<string, unknown>) =>
    workerAnswers.last?.onmessage?.({ data } as MessageEvent);

  it('the caller sends with the caller key and decrypts with the callee key', async () => {
    const service = new CallService(fakeMls);
    await callerJoined(service);
    expect(byte(workerAnswers.keys!.send)).toBe(CALLER);
    expect(byte(workerAnswers.keys!.receive)).toBe(CALLEE);
    expect(fakeMls.exportSecret).toHaveBeenCalledWith(
      'group-1',
      'mls-webrtc-media-v2',
      new TextEncoder().encode('room-1|caller'),
      32
    );
  });

  it('the callee holds the same two keys, the other way round', async () => {
    const service = new CallService(fakeMls);
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      {
        callId: 'room-1',
        offerSdp: 'START',
        hasVideo: false,
        deviceId: 'device-2',
        ringTimeoutMs: 60_000,
      },
      'me@example.org',
      'device-1'
    );
    const accepted = service.acceptCall('group-1', 'room-1');
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });
    await accepted;
    expect(byte(workerAnswers.keys!.send)).toBe(CALLEE);
    expect(byte(workerAnswers.keys!.receive)).toBe(CALLER);
  });

  it('hangup during the mic prompt, then a second call: the keys of call 2 reach the worker', async () => {
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    // The microphone prompt of call 1 stays up until `release()`.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const md = navigator.mediaDevices as unknown as {
      getUserMedia: (c: MediaStreamConstraints) => Promise<ReturnType<typeof fakeMicStream>>;
    };
    const real = md.getUserMedia;
    let lateStream: ReturnType<typeof fakeMicStream> | null = null;
    md.getUserMedia = async (c) => {
      md.getUserMedia = real;
      await gate;
      lateStream = await real(c);
      return lateStream;
    };

    const service = new CallService(fakeMls);
    const first = service.startCall('group-1', false);
    await settle();
    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(get(service.callState)).toBe('idle');
    // The prompt is answered after the call was cleaned up.
    release();
    await first;
    await settle();
    const lateTracks = lateStream!.getTracks() as unknown as ReturnType<typeof fakeTrack>[];
    expect(lateTracks).toHaveLength(1);
    for (const t of lateTracks) expect(t.stop).toHaveBeenCalledTimes(1);
    expect(workerAnswers.keys).toBeNull();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(await logLines()).toContain(
      '[Call] the call ended during its setup (after the microphone prompt, state=idle) - setup abandoned'
    );

    // Call 2 keys ITS worker; nothing of call 1 is left to stand in for it.
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    expect(byte(workerAnswers.keys!.send)).toBe(CALLER);
    expect(byte(workerAnswers.keys!.receive)).toBe(CALLEE);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('never keys a worker for a call that ended while its keys were exported', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.mocked(fakeMls.exportSecret).mockImplementationOnce(async (_g, _l, context) => {
      await gate;
      return new Uint8Array(32).fill(context[context.length - 1]);
    });
    const service = new CallService(fakeMls);
    const first = service.startCall('group-1', false);
    await settle();
    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    release();
    await first;
    await settle();
    expect(workerAnswers.keys).toBeNull();
    expect(await logLines()).toContain(
      '[Call] the call ended during its setup (after the key export, state=idle) - setup abandoned'
    );
  });

  /** The next microphone prompt waits for `release()` (or fails with `refuse(e)`). */
  function holdNextMicrophone() {
    let release!: () => void;
    let refuse!: (e: Error) => void;
    const gate = new Promise<void>((resolve, reject) => {
      release = resolve;
      refuse = reject;
    });
    const md = navigator.mediaDevices as unknown as {
      getUserMedia: (c: MediaStreamConstraints) => Promise<ReturnType<typeof fakeMicStream>>;
    };
    const real = md.getUserMedia;
    const got: ReturnType<typeof fakeMicStream>[] = [];
    md.getUserMedia = async (c) => {
      md.getUserMedia = real;
      await gate;
      const stream = await real(c);
      got.push(stream);
      return stream;
    };
    return { release, refuse, got };
  }

  /** An incoming call, ringing on this device. */
  async function ringing(service: CallService) {
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      {
        callId: 'room-1',
        offerSdp: 'START',
        hasVideo: false,
        deviceId: 'device-2',
        ringTimeoutMs: 60_000,
      },
      'me@example.org',
      'device-1'
    );
  }

  // Review F8 of #2830: the steps run side by side, so one failing ends the call under the others.
  // Only the step that failed says "failed"; the others were abandoned.
  it('acceptCall: a step stopped by a sibling step failing says "abandoned", never "failed"', async () => {
    server.roomTokenStatus = 403;
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    const mic = holdNextMicrophone();
    const service = new CallService(fakeMls);
    await ringing(service);
    const accepted = service.acceptCall('group-1', 'room-1');
    await settle();
    await accepted;
    mic.release();
    await settle();
    const lines = await logLines();
    expect(lines.some((l) => l.startsWith('[Call] setup step room-token failed after'))).toBe(true);
    expect(
      lines.some((l) =>
        /^\[Call\] setup step media abandoned after \d+ ms \(the call ended\)$/.test(l)
      )
    ).toBe(true);
    expect(lines.some((l) => l.startsWith('[Call] setup step media failed'))).toBe(false);
  });

  it('acceptCall: a hangup during the ended SUMMARY (same sequence, state ended) abandons the setup', async () => {
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    const mic = holdNextMicrophone();
    const service = new CallService(fakeMls);
    await ringing(service);
    const accepted = service.acceptCall('group-1', 'room-1');
    await settle();
    service.endCall();
    expect(get(service.callState)).toBe('ended');
    // The prompt is answered INSIDE the 1.5 s summary: cleanup has not run yet.
    mic.release();
    await accepted;
    await settle();
    expect(mic.got[0].getTracks()).toHaveLength(1);
    for (const t of mic.got[0].getTracks() as unknown as ReturnType<typeof fakeTrack>[]) {
      expect(t.stop).toHaveBeenCalledTimes(1);
    }
    // The keys are derived BESIDE the microphone prompt (2026-10-31), so they reached the worker
    // while the call was live; the worker holding them dies with the call.
    expect(FakeSocket.instances).toHaveLength(0);
    expect(showToast).not.toHaveBeenCalled();
    expect(await logLines()).toContain(
      '[Call] the call ended during its setup (after the microphone prompt, state=ended) - setup abandoned'
    );
    await vi.advanceTimersByTimeAsync(1_500);
    expect(get(service.callState)).toBe('idle');
    expect(workerAnswers.terminated).toBe(1);
  });

  it('acceptCall: a step that FAILS after its call ended is logged, not shown as a call failure', async () => {
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    const mic = holdNextMicrophone();
    const service = new CallService(fakeMls);
    await ringing(service);
    const accepted = service.acceptCall('group-1', 'room-1');
    await settle();
    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    mic.refuse(new Error('NotAllowedError'));
    await accepted;
    await settle();
    expect(showToast).not.toHaveBeenCalled();
    expect(await logLines()).toContain(
      '[Call] a setup step failed after its call ended: Error: NotAllowedError - not reported'
    );
  });

  it('a key wait the cleanup interrupts is settled, and its timer never touches the NEXT call', async () => {
    let release!: () => void;
    workerAnswers.keysHold = new Promise<void>((r) => (release = r));
    const service = new CallService(fakeMls);
    const first = service.startCall('group-1', false);
    await settle();
    expect(workerAnswers.keys).not.toBeNull();
    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    await first;
    expect(await logLines()).toContain(
      '[Call] the call ended while the worker took its keys - the wait is settled'
    );

    // Call 2, keyed at once; then the first wait's 3 s would have passed.
    workerAnswers.keysHold = null;
    workerAnswers.keys = null;
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    expect(byte(workerAnswers.keys!.send)).toBe(CALLER);
    await vi.advanceTimersByTimeAsync(3_000);
    release();
    await settle();
    const lines = await logLines();
    expect(lines.some((l) => l.includes('encryption worker key timeout'))).toBe(false);
    // Call 2's transforms still find their worker keyed.
    expect(get(service.callState)).not.toBe('idle');
    expect(lines.some((l) => l.includes('the worker holds no call key'))).toBe(false);
  });

  it("hands every transform its track's kind, authenticated by the worker in each frame", async () => {
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    const pc = FakePeerConnection.instances[0];
    expect((pc.senders[0].transform as FakeTransform).options).toMatchObject({
      side: 'sender',
      kind: 'audio',
    });
    expect((pc.receivers[0].transform as FakeTransform).options).toMatchObject({
      side: 'receiver',
      kind: 'audio',
    });
  });

  it('logs a SHA-256 fingerprint of each key, never key bytes', async () => {
    const service = new CallService(fakeMls);
    await callerJoined(service);
    await vi.waitFor(async () =>
      expect((await logLines()).some((l) => l.includes('media keys derived'))).toBe(true)
    );
    const line = (await logLines()).find((l) => l.includes('media keys derived'))!;
    expect(line).toMatch(/\(role=caller send_fp=[0-9a-f]{8} recv_fp=[0-9a-f]{8}, sha256\)$/);
    const keyHex = (b: number) => b.toString(16).repeat(4);
    expect(line).not.toContain(keyHex(CALLER));
    expect(line).not.toContain(keyHex(CALLEE));
  });

  describe('a receiver that decrypts nothing', () => {
    async function inCall() {
      const { showToast } = await import('$lib/stores/toast.svelte');
      vi.mocked(showToast).mockClear();
      const service = new CallService(fakeMls);
      const ws = await callerJoined(service);
      ws.deliver({ type: 'PeerReady', initiator: true });
      await settle();
      return { showToast, epoch: workerAnswers.epoch, ws };
    }
    const undecryptable = (epoch: number, mediaKind = 'audio') =>
      fromWorker({ type: 'undecryptable', epoch, mediaKind, failures: 100 });

    it('is a key mismatch when NO receiver decrypted: said at ERROR and shown ONCE per call', async () => {
      const { showToast, epoch } = await inCall();
      undecryptable(epoch);
      undecryptable(epoch, 'video');
      expect(showToast).toHaveBeenCalledTimes(1);
      expect(showToast).toHaveBeenCalledWith(m.call_e2e_key_mismatch(), 'error');
      expect(
        (await logLines()).filter((l) => l.startsWith('[Call] ERROR E2E key mismatch - 100 '))
      ).toHaveLength(2);
    });

    it('is NOT a key mismatch when another receiver of the call decrypts: ERROR, no notice', async () => {
      const { showToast, epoch } = await inCall();
      fromWorker({ type: 'inPath', side: 'receiver', epoch, mediaKind: 'audio' });
      undecryptable(epoch, 'video');
      expect(showToast).not.toHaveBeenCalled();
      expect((await logLines()).some((l) => l.endsWith('- not a key mismatch'))).toBe(true);
    });

    it("ignores a replaced peer connection's receiver: its epoch proves nothing about this one", async () => {
      const { showToast, epoch } = await inCall();
      undecryptable(epoch - 1);
      expect(showToast).not.toHaveBeenCalled();
    });

    it("judges a REPLACED device on its own frames: the old one's decrypts do not silence it", async () => {
      const { showToast, epoch, ws } = await inCall();
      fromWorker({ type: 'inPath', side: 'receiver', epoch, mediaKind: 'audio' });
      // The other party's device is replaced: a new peer connection, a new epoch.
      ws.deliver({ type: 'PeerReady', initiator: true });
      await settle();
      expect(workerAnswers.epoch).toBe(epoch + 1);
      undecryptable(epoch + 1);
      expect(showToast).toHaveBeenCalledWith(m.call_e2e_key_mismatch(), 'error');
    });
  });
});

/** WP-C2 (port of #2011): the `[CALL_REPORT]` line, every 10 s of a live call and once at its end. */
describe('the call report (port of #2011, 2026-10-21)', () => {
  const reports = async (phase: string) => {
    const { appendLog } = await import('$lib/utils/sessionLog');
    return vi
      .mocked(appendLog)
      .mock.calls.map(([l]) => String(l))
      .filter((l) => l.startsWith('[CALL_REPORT]') && l.includes(`phase=${phase}`));
  };

  async function liveCall() {
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    const service = new CallService(fakeMls);
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    return { service, ws, pc: FakePeerConnection.instances[0] };
  }

  it('ticks every 10 s while in a call - never before - and stops at its end', async () => {
    const { service, pc } = await liveCall();
    // Not in a call yet (still ringing): nothing to report on.
    await vi.advanceTimersByTimeAsync(CALL_REPORT_INTERVAL_MS);
    expect(await reports('tick')).toHaveLength(0);

    pc.setConnection('connected');
    await vi.advanceTimersByTimeAsync(CALL_REPORT_INTERVAL_MS);
    expect(await reports('tick')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(CALL_REPORT_INTERVAL_MS);
    expect(await reports('tick')).toHaveLength(2);

    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await reports('end')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3 * CALL_REPORT_INTERVAL_MS);
    expect(await reports('tick')).toHaveLength(2);
  });

  it('counts the candidates each way by type, names the first remote of each, never an address', async () => {
    const { service, ws, pc } = await liveCall();
    const remote = (line: string) =>
      ws.deliver({
        type: 'IceCandidate',
        candidate: JSON.stringify({ candidate: line, sdpMid: '0' }),
      });
    remote('candidate:1 1 udp 2122260223 192.0.2.7 50000 typ host');
    remote('candidate:2 1 tcp 1518280447 192.0.2.7 9 typ host tcptype active');
    remote('candidate:3 1 udp 1686052607 198.51.100.4 50001 typ srflx raddr 0.0.0.0 rport 0');
    // The end-of-candidates marker is not a candidate.
    remote('');
    const onCandidate = pc.onicecandidate as unknown as (e: {
      candidate: { candidate: string } | null;
    }) => void;
    onCandidate({
      candidate: {
        candidate: 'candidate:4 1 udp 1 198.51.100.9 50002 typ relay raddr 0.0.0.0 rport 0',
      },
    });
    await settle();
    pc.setConnection('connected');
    service.endCall();
    await settle();

    const [end] = await reports('end');
    expect(end).toContain('cands_in=h2/s1/r0 cands_out=h0/s0/r1');
    const { appendLog } = await import('$lib/utils/sessionLog');
    const lines = vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
    expect(lines.filter((l) => l.includes('first remote host candidate'))).toHaveLength(1);
    expect(lines.some((l) => l.includes('first remote srflx candidate (udp'))).toBe(true);
    expect(lines.some((l) => l.includes('first local relay candidate (udp) sent'))).toBe(true);
    expect(lines.some((l) => /192\.0\.2\.7|198\.51\.100/.test(l))).toBe(false);
  });

  it('cands_out counts only what reached the socket; a local candidate of no known type is named', async () => {
    const { service, ws, pc } = await liveCall();
    const onCandidate = pc.onicecandidate as unknown as (e: {
      candidate: { candidate: string } | null;
    }) => void;
    onCandidate({ candidate: { candidate: 'candidate:1 1 udp 1 198.51.100.9 50002 typ host' } });
    onCandidate({ candidate: { candidate: 'candidate:2 1 udp 1 198.51.100.9 50003 typ bogus' } });
    // The socket is gone: a candidate gathered now is not sent, and not counted as sent.
    (ws as unknown as { readyState: number }).readyState = 3;
    onCandidate({ candidate: { candidate: 'candidate:3 1 udp 1 198.51.100.9 50004 typ srflx' } });
    pc.setConnection('connected');
    service.endCall();
    await settle();
    const [end] = await reports('end');
    expect(end).toContain('cands_out=h1/s0/r0');
    const { appendLog } = await import('$lib/utils/sessionLog');
    const lines = vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
    expect(lines.some((l) => l.includes('WARN a local ICE candidate names no known type'))).toBe(
      true
    );
  });

  it('names an icecandidateerror by its server host and code only, once per server and code', async () => {
    const { pc } = await liveCall();
    const onError = (pc as unknown as { onicecandidateerror: (e: unknown) => void })
      .onicecandidateerror;
    const error = {
      url: 'turn:turn.cloudflare.com:3478?transport=udp',
      errorCode: 701,
      errorText: 'STUN host lookup received error.',
      address: '192.0.2.44',
      port: 50000,
    };
    onError(error);
    onError(error);
    const { appendLog } = await import('$lib/utils/sessionLog');
    const lines = vi
      .mocked(appendLog)
      .mock.calls.map(([l]) => String(l))
      .filter((l) => l.includes('ICE candidate error'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('server=turn.cloudflare.com:3478 code=701');
    expect(lines[0]).not.toContain('192.0.2.44');
    expect(lines[0]).not.toContain('transport=udp');
  });

  it('a remote track still muted after 5 s names every layer: ICE, gathering, candidates, both signallings', async () => {
    const { ws, pc } = await liveCall();
    pc.remoteOfferAdds('audio', true);
    ws.deliver({ type: 'PeerAway', disposition: 'transport-error' });
    await settle();
    await vi.advanceTimersByTimeAsync(5_000);
    const { appendLog } = await import('$lib/utils/sessionLog');
    const warn = vi
      .mocked(appendLog)
      .mock.calls.map(([l]) => String(l))
      .find((l) => l.includes('still muted after 5s'));
    expect(warn).toMatch(
      /ice=\S+ gathering=\S+ cands_in=h0\/s0\/r0 cands_out=h0\/s0\/r0 signalling=up peer=away\(transport-error\)/
    );
  });

  it("writes the end report from a peer connection still open, with the worker's counts", async () => {
    const { service, pc } = await liveCall();
    pc.setConnection('connected');
    service.endCall();
    // The reading starts at the hangup; the summary keeps the peer connection 1.5 s.
    await settle();
    expect(pc.closed).toBe(false);
    const [end] = await reports('end');
    expect(end).toContain('call=room-1 phase=end');
    // The fake worker's report: 250 encrypted, 251 decrypted, no failure.
    expect(end).toContain('e2e=on enc_frames=250 dec_frames=251 dec_fail=0');
    await vi.advanceTimersByTimeAsync(1_500);
    expect(pc.closed).toBe(true);
  });

  it('never rates the end line against a tick of a peer connection the call no longer has', async () => {
    const { service, ws, pc } = await liveCall();
    pc.setConnection('connected');
    // The old peer connection's tick is held in flight with LARGE totals.
    let release!: () => void;
    pc.statsGate = new Promise<void>((resolve) => (release = resolve));
    pc.extraStats = [
      { id: 'o', type: 'outbound-rtp', kind: 'audio', bytesSent: 9_000_000, timestamp: 10_000 },
    ];
    await vi.advanceTimersByTimeAsync(CALL_REPORT_INTERVAL_MS);
    // The other device is replaced: a new peer connection, counting its bytes from zero.
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    const fresh = FakePeerConnection.instances[1];
    fresh.extraStats = [
      { id: 'o', type: 'outbound-rtp', kind: 'audio', bytesSent: 40_000, timestamp: 20_000 },
    ];
    // The call ends while the old tick is STILL in flight, then that tick lands.
    service.endCall();
    release();
    await vi.advanceTimersByTimeAsync(1_500);
    const [end] = await reports('end');
    // No `previous` from the dead peer connection: no rate at all, never a negative or a bogus one.
    expect(end).toContain('out_kbps=- in_kbps=-');
  });

  it('ICE connecting during the 1.5 s summary does not reopen the call: cleanup runs, the mic stops', async () => {
    const { service, pc } = await liveCall();
    const mic = get(service.localStreamStore)!.getTracks() as unknown as ReturnType<
      typeof fakeTrack
    >[];
    service.endCall();
    expect(get(service.callState)).toBe('ended');
    pc.setConnection('connected');
    expect(get(service.callState)).toBe('ended');
    await vi.advanceTimersByTimeAsync(1_500);
    expect(get(service.callState)).toBe('idle');
    for (const t of mic) expect(t.stop).toHaveBeenCalled();
  });

  // Owner, 2026-10-31: `setup_ms` ran from the tap, so a person taking 40 s to answer read as a
  // 40 s setup. The ring (a human) and the connect (the app) are two numbers.
  it('splits the wait into ring_ms (ring left to answer, the setup excluded) and connect_ms (answer to the E2E proof)', async () => {
    let now = 1_000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const { appendLog } = await import('$lib/utils/sessionLog');
      vi.mocked(appendLog).mockClear();
      const service = new CallService(fakeMls);
      let releaseRing!: () => void;
      server.ringHold = new Promise((r) => (releaseRing = r));
      const started = service.startCall('group-1', false);
      await settle();
      const ws = FakeSocket.instances[0];
      ws.open();
      ws.deliver({ type: 'Joined', room_id: 'room-1' });
      await settle();
      now = 1_500; // half a second of the app's setup (ICE, mic, keys, join): not the ring
      releaseRing();
      await started;
      now = 7_000; // five and a half seconds of ring
      ws.deliver({ type: 'PeerReady', initiator: true });
      await settle();
      const pc = FakePeerConnection.instances[0];
      pc.setConnection('connected');
      now = 7_800; // the first frame each way crosses the worker
      const epoch = workerAnswers.epoch;
      for (const side of ['sender', 'receiver'])
        workerAnswers.last?.onmessage?.({
          data: { type: 'inPath', side, epoch, mediaKind: 'audio' },
        } as MessageEvent);
      expect(get(service.e2eProven)).toBe(true);
      const lines = vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
      expect(lines).toContain('[Call] answered (the peer joined) ring_ms=5500');
      expect(lines.some((l) => l.endsWith('(connect_ms=800)'))).toBe(true);
      service.endCall();
      await vi.advanceTimersByTimeAsync(1_500);
      const [end] = await reports('end');
      expect(end).toContain('ring_ms=5500 connect_ms=800');
      expect(end).not.toContain('setup_ms');
    } finally {
      clock.mockRestore();
    }
  });

  it('says a ring nobody answered as such: no ring_ms, no connect_ms', async () => {
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    const service = new CallService(fakeMls);
    await callerJoined(service);
    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    // The peer connection built during the ring never met a peer: no report at all.
    expect(await reports('end')).toHaveLength(0);
  });

  it('zeroes the call keys at the end of the call', async () => {
    const { service } = await liveCall();
    const keys = (service as unknown as { callKeys: { send: Uint8Array; receive: Uint8Array } })
      .callKeys;
    expect(keys.send.some((b) => b !== 0)).toBe(true);
    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(keys.send.every((b) => b === 0)).toBe(true);
    expect(keys.receive.every((b) => b === 0)).toBe(true);
  });

  it('says e2e=- when the worker does not answer, rather than vouching for it', async () => {
    const { service, pc } = await liveCall();
    pc.setConnection('connected');
    workerAnswers.report = null;
    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    const [end] = await reports('end');
    expect(end).toContain('e2e=- enc_frames=-');
  });

  it('says so when the stats cannot be read, and still ends the call', async () => {
    const { service, pc } = await liveCall();
    pc.setConnection('connected');
    pc.statsError = new Error('getStats failed');
    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    const { appendLog } = await import('$lib/utils/sessionLog');
    const lines = vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
    expect(lines).toContain('[Call] WARN call report (end) not written: Error: getStats failed');
    expect(pc.closed).toBe(true);
    expect(get(service.callState)).toBe('idle');
  });

  it('writes no end report for a call that never built a peer connection', async () => {
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    const service = new CallService(fakeMls);
    await callerJoined(service);
    service.endCall();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await reports('end')).toHaveLength(0);
  });

  it('writes a refused line on an engine that cannot encrypt', async () => {
    vi.stubGlobal('RTCRtpScriptTransform', undefined);
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    await expect(new CallService(fakeMls).startCall('group-1', false)).rejects.toBeInstanceOf(
      CallE2eUnsupportedError
    );
    expect(await reports('refused')).toEqual([
      expect.stringMatching(
        /^\[CALL_REPORT\] call=- phase=refused engine=\S+ e2e=refused reason=no-rtp-script-transform$/
      ),
    ]);
  });
});

/**
 * AN ANSWER ON THE NATIVE RING JOINS WITH NO INVITE (calls-answer-from-ring.md, "An answer from the ring joins on the
 * ring's facts", "The answer joins on its own group"). Driven through the real `pendingCallAccept`
 * gate and the real `acceptCall`: the screen at once, the room token / ICE / microphone once MLS is
 * up, and the keys and the "answered" notice once the call's own group is at the server's epoch.
 */
describe('an answer on the native ring, no invite ever delivered', () => {
  const RING_ANSWER = {
    groupId: 'group-1',
    callId: 'room-1',
    hasVideo: false,
    callerId: 'peer@example.org',
  };

  beforeEach(async () => {
    callGroup = { local: 0, server: 1, frame: Promise.withResolvers<void>() };
    const { setMlsReady } = await import('$lib/composables/session/mlsReadiness');
    setMlsReady(true, fakeMls);
  });

  afterEach(async () => {
    const gate = await import('$lib/stores/pendingCallAccept');
    gate.setSessionCaughtUp(false);
    gate.takePendingCallAccept();
    gate.setPendingCallAcceptHandler(null);
    const { setMlsReady } = await import('$lib/composables/session/mlsReadiness');
    setMlsReady(false);
    vi.mocked(fakeMls.groupDrainedNow).mockReturnValue(false);
    const { resetEpochGapRegistry } = await import('$lib/utils/chat/epochGapRegistry');
    resetEpochGapRegistry();
  });

  async function answeredOnTheRing(service: CallService) {
    const gate = await import('$lib/stores/pendingCallAccept');
    gate.setPendingCallAcceptHandler((why) => service.answerFromSystemSurface(why));
    gate.setPendingCallAccept({ ...RING_ANSWER, acceptedAt: Date.now() });
    return gate;
  }

  const logLines = async () => {
    const { appendLog } = await import('$lib/utils/sessionLog');
    return vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
  };

  it('shows the call at once, starts the setup, and derives the keys only at the server epoch', async () => {
    const service = new CallService(fakeMls);
    order.length = 0;
    vi.mocked(fakeMls.sendMessage).mockClear();
    vi.mocked(fakeMls.exportSecret).mockClear();
    vi.mocked(fakeMls.leadGroup).mockClear();
    await answeredOnTheRing(service);
    await settle();
    // THE SCREEN AT ONCE: the call is on, connecting - and the group leads the drain.
    expect(get(service.callState)).toBe('incall');
    expect(fakeMls.leadGroup).toHaveBeenCalledWith('group-1');
    // MLS is up: the token is asked in parallel with the group wait - but no key, no notice, no room.
    expect(order[0]).toBe('api:/api/calls/room-token');
    expect(fakeMls.exportSecret).not.toHaveBeenCalled();
    expect(sentCallFrames().some((c) => c.answered)).toBe(false);
    expect(FakeSocket.instances).toHaveLength(0);

    applyCallGroupFrame(1);
    await settle();

    expect(fakeMls.exportSecret).toHaveBeenCalled();
    expect(sentCallFrames().some((c) => c.answered)).toBe(true);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(service.incomingCallerId).toBe('peer@example.org');
  });

  it('a session already caught up is no proof: the group below the server still waits', async () => {
    const service = new CallService(fakeMls);
    vi.mocked(fakeMls.sendMessage).mockClear();
    const gate = await answeredOnTheRing(service);
    gate.setSessionCaughtUp(true);
    await settle();
    gate.setSessionCaughtUp(false);
    gate.setSessionCaughtUp(true);
    await settle();

    expect(sentCallFrames().some((c) => c.answered)).toBe(false);
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it('a hang-up during the wait ends the call at once, and its notice waits for the group', async () => {
    const release = vi.fn();
    vi.mocked(fakeMls.leadGroup).mockReturnValueOnce(release);
    const service = new CallService(fakeMls);
    vi.mocked(fakeMls.sendMessage).mockClear();
    await answeredOnTheRing(service);
    await settle();

    service.endCall();
    await settle();
    // The screen and the record do not wait; the notice does.
    expect(get(service.callState)).not.toBe('incall');
    expect(sentCallFrames().some((c) => c.hangup)).toBe(false);
    expect(
      (await logLines()).some((l) => l.includes('held until its group is proven current'))
    ).toBe(true);
    // Priority in the drain served the live call only: released at the end, not at the proof.
    expect(release).toHaveBeenCalledTimes(1);

    applyCallGroupFrame(1);
    await settle();
    expect(sentCallFrames().filter((c) => c.hangup)).toHaveLength(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(0);
    expect(sentCallFrames().some((c) => c.answered)).toBe(false);
  });

  it('the end of the call from the other side drops the held notice: nothing repeated, the wait stopped', async () => {
    const service = new CallService(fakeMls);
    vi.mocked(fakeMls.sendMessage).mockClear();
    await answeredOnTheRing(service);
    await settle();
    service.endCall();
    await settle();

    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      { callId: 'room-1', hangup: true, deviceId: 'device-peer' },
      'me@example.org',
      'device-1'
    );
    applyCallGroupFrame(1);
    await settle();

    expect(sentCallFrames().some((c) => c.hangup)).toBe(false);
    const lines = await logLines();
    expect(lines.some((l) => l.includes('hangup notice of room-1 dropped'))).toBe(true);
    expect(lines.some((l) => l.includes('not sent - its group was never proven current'))).toBe(
      false
    );
  });

  it('a hangup of another call drops nothing', async () => {
    const service = new CallService(fakeMls);
    vi.mocked(fakeMls.sendMessage).mockClear();
    await answeredOnTheRing(service);
    await settle();
    service.endCall();
    await settle();

    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      { callId: 'room-other', hangup: true, deviceId: 'device-peer' },
      'me@example.org',
      'device-1'
    );
    applyCallGroupFrame(1);
    await settle();

    expect(sentCallFrames().filter((c) => c.hangup)).toHaveLength(1);
  });

  it('a hangup from someone other than the caller drops nothing: our notice still tells them', async () => {
    const service = new CallService(fakeMls);
    vi.mocked(fakeMls.sendMessage).mockClear();
    await answeredOnTheRing(service);
    await settle();
    service.endCall();
    await settle();

    await service.handleCallSignal(
      'carol@example.org',
      'group-1',
      { callId: 'room-1', hangup: true, deviceId: 'device-c' },
      'me@example.org',
      'device-1'
    );
    applyCallGroupFrame(1);
    await settle();

    expect(sentCallFrames().filter((c) => c.hangup)).toHaveLength(1);
    expect((await logLines()).some((l) => l.includes('ends nothing for everyone'))).toBe(true);
  });

  it('P1 - the invite of a call hung up during the wait never rings again (no ghost ring)', async () => {
    const service = new CallService(fakeMls);
    await answeredOnTheRing(service);
    await settle();
    service.endCall();
    await settle();

    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      { callId: 'room-1', offerSdp: 'START', ringTimeoutMs: 60_000, deviceId: 'device-peer' },
      'me@example.org',
      'device-1'
    );
    await settle();

    expect(get(service.callState)).not.toBe('incoming');
    expect(
      (await logLines()).some((l) => l.includes('not rung - this device already ended that call'))
    ).toBe(true);
  });

  it('a group proven STUCK fails the call visibly: a toast, the commit log tried first, nothing sent in it', async () => {
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    // Drained at 0 while the server holds 1, and the pull the wait asks for changes nothing.
    vi.mocked(fakeMls.groupDrainedNow).mockReturnValue(true);
    const service = new CallService(fakeMls);
    vi.mocked(fakeMls.sendMessage).mockClear();
    order.length = 0;
    await answeredOnTheRing(service);
    await settle();

    expect(fakeMls.pullForGroup).toHaveBeenCalledWith('group-1');
    expect(showToast).toHaveBeenCalledWith(m.call_group_not_current(), 'error');
    // Rung 1 first - the same non-destructive step a refused commit takes - and only its failure
    // is the answer; the call path itself marks nothing and repairs nothing.
    expect(fakeMls.catchUpFromCommitLog).toHaveBeenCalledWith('group-1');
    expect(sentCallFrames()).toHaveLength(0);
    expect(order).toContain('api:/api/calls/ring-end');
    expect(get(service.callState)).not.toBe('incall');
    expect(FakeSocket.instances).toHaveLength(0);
    expect(
      (await logLines()).some(
        (l) => l.includes('ERROR call=room-1 not joined (behind)') && l.includes('local=0 server=1')
      )
    ).toBe(true);
  });

  it('P3 - an answer at the PIN gate, then a retried login on a NEW client, joins on the live client', async () => {
    const { setMlsReady } = await import('$lib/composables/session/mlsReadiness');
    setMlsReady(false);
    // The client of the first, stopped login: its MLS never came up.
    const stale = { ...fakeMls, leadGroup: vi.fn(() => () => {}), getGroupServerStatus: vi.fn() };
    let current: typeof fakeMls = stale as unknown as typeof fakeMls;
    const service = new CallService(() => current);
    vi.mocked(fakeMls.sendMessage).mockClear();
    vi.mocked(fakeMls.leadGroup).mockClear();
    await answeredOnTheRing(service);
    await settle();
    // The screen at once, at the PIN gate.
    expect(get(service.callState)).toBe('incall');

    // The retry brings MLS up on a new client.
    current = fakeMls;
    setMlsReady(true, fakeMls);
    await settle();
    applyCallGroupFrame(1);
    await settle();

    expect(stale.leadGroup).not.toHaveBeenCalled();
    expect(stale.getGroupServerStatus).not.toHaveBeenCalled();
    expect(fakeMls.leadGroup).toHaveBeenCalledWith('group-1');
    expect(sentCallFrames().some((c) => c.answered)).toBe(true);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("the native ring is the leader tab's: a follower that holds an answer drops it and ends its ring", async () => {
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    const tabLeader = await import('$lib/mls-client/tabLeader');
    const leadership = vi.spyOn(tabLeader, 'getTabLeadership').mockReturnValue('follower');
    try {
      const service = new CallService(fakeMls);
      order.length = 0;
      const gate = await answeredOnTheRing(service);
      await settle();
      expect(get(service.callState)).toBe('idle');
      expect(gate.hasPendingCallAccept('room-1')).toBe(false);
      expect(order).toContain('api:/api/calls/ring-end');
      expect(showToast).toHaveBeenCalledWith(m.call_answer_not_joinable_here(), 'error');
      expect(
        (await logLines()).some(
          (l) => l.includes('ERROR system-surface answer') && l.includes('FOLLOWER')
        )
      ).toBe(true);
    } finally {
      leadership.mockRestore();
    }
  });

  it('a service RETIRED mid-call ends it locally and sends nothing as the next account', async () => {
    let account = 'alice';
    let current: typeof fakeMls = fakeMls;
    const { publishCallPresence } = await import('$lib/utils/callPresence');
    vi.mocked(publishCallPresence).mockClear();
    const service = new CallService(
      () => current,
      () => account
    );
    await answeredOnTheRing(service);
    await settle();
    expect(get(service.callState)).toBe('incall');
    // The claim is written after the join, which this fake call never reaches: write it directly.
    (service as unknown as { syncCallPresence(active: boolean): void }).syncCallPresence(true);
    const claim = vi.mocked(publishCallPresence).mock.calls.find(([p]) => p.active)?.[0];
    expect(claim).toBeDefined();

    // The account switch: the holder now serves bob's client, and the session retires the service.
    const bobs = {
      ...fakeMls,
      sendMessage: vi.fn(async () => ({})),
      getDeviceId: () => 'device-b',
    };
    account = 'bob';
    current = bobs as unknown as typeof fakeMls;
    order.length = 0;
    service.retire('account switch');
    service.endCall();
    await settle();

    expect(get(service.callState)).toBe('idle');
    expect(bobs.sendMessage).not.toHaveBeenCalled();
    expect(order).not.toContain('api:/api/calls/ring-end');
    expect((await logLines()).some((l) => l.includes('its service is retired'))).toBe(true);
    // The retired service still CLEARS the claim it made, for the device that made it.
    const clears = vi.mocked(publishCallPresence).mock.calls.filter(([p]) => !p.active);
    expect(clears.map(([p]) => p.deviceId)).toEqual([claim?.deviceId]);
  });

  it('the account changed under a service not yet retired: its hangup does not leave as the new account', async () => {
    let account = 'alice';
    let current: typeof fakeMls = fakeMls;
    const service = new CallService(
      () => current,
      () => account
    );
    await answeredOnTheRing(service);
    await settle();
    expect(get(service.callState)).toBe('incall');

    const bobs = {
      ...fakeMls,
      sendMessage: vi.fn(async () => ({})),
      getDeviceId: () => 'device-b',
    };
    account = 'bob';
    current = bobs as unknown as typeof fakeMls;
    service.endCall();
    await settle();

    expect(bobs.sendMessage).not.toHaveBeenCalled();
    expect(
      (await logLines()).some((l) =>
        l.includes('WARN hangup of room-1 not sent - the call service is retired')
      )
    ).toBe(true);
  });

  it('the session ending under the wait is no failure: no toast, nothing sent', async () => {
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    const service = new CallService(fakeMls);
    vi.mocked(fakeMls.sendMessage).mockClear();
    await answeredOnTheRing(service);
    await settle();

    const { GroupDrainAbandonedError } = await import('$lib/mls-client');
    callGroup.frame.reject(new GroupDrainAbandonedError('group-1'));
    await settle();

    expect(showToast).not.toHaveBeenCalled();
    expect(sentCallFrames()).toHaveLength(0);
    expect(get(service.callState)).toBe('idle');
    expect((await logLines()).some((l) => l.includes('set aside - the session ended'))).toBe(true);
  });

  it('joins nothing when the room token says the ring is over (410)', async () => {
    server.roomTokenStatus = 410;
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    const service = new CallService(fakeMls);
    vi.mocked(fakeMls.sendMessage).mockClear();
    await answeredOnTheRing(service);
    await settle();

    expect(showToast).toHaveBeenCalledWith(m.call_over(), 'error');
    expect(FakeSocket.instances).toHaveLength(0);
    expect(sentCallFrames().some((c) => c.answered)).toBe(false);
  });

  it('a second answer of the call being joined starts nothing and accuses nothing', async () => {
    const service = new CallService(fakeMls);
    const gate = await answeredOnTheRing(service);
    applyCallGroupFrame(1);
    await settle();
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();
    order.length = 0;

    gate.setPendingCallAccept({ ...RING_ANSWER, acceptedAt: Date.now() });
    await settle();

    expect(order).toHaveLength(0);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(vi.mocked(appendLog).mock.calls.some(([l]) => String(l).includes('WARN'))).toBe(false);
  });

  it('times the call screen once per shape it is shown in', async () => {
    const service = new CallService(fakeMls);
    await answeredOnTheRing(service);
    await settle();
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();

    service.noteCallScreenShown('banner');
    service.noteCallScreenShown('banner');
    service.noteCallScreenShown('full screen');

    const timed = (await logLines()).filter((l) => l.includes('timing: call screen shown as'));
    expect(timed).toHaveLength(2);
    expect(timed[0]).toContain('as banner');
    expect(timed[1]).toContain('as full screen');
  });
});

describe("the caller's ringback and the app's sound gate (2026-10-31)", () => {
  beforeEach(() => resetCallSoundGateForTest());

  /** Every value `ringingOut` took, the initial `false` included. */
  const ringbackOf = (service: CallService) => {
    const seen: boolean[] = [];
    service.ringingOut.subscribe((v) => seen.push(v));
    return seen;
  };
  const incoming = { callId: 'room-1', offerSdp: 'START', ringTimeoutMs: 60_000, deviceId: 'd-2' };

  it('starts once the invite has left, and stops when the callee answers', async () => {
    const service = new CallService(fakeMls);
    const seen = ringbackOf(service);
    const ws = await callerJoined(service);
    expect(seen).toEqual([false, true]);

    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();

    expect(seen).toEqual([false, true, false]);
    // Answered, still `calling` until the media connects: the ringback does not come back.
    expect(get(service.callState)).toBe('calling');
  });

  it('stops when the callee declines', async () => {
    const service = new CallService(fakeMls);
    const seen = ringbackOf(service);
    await callerJoined(service);

    await service.handleCallSignal(
      'callee@example.org',
      'group-1',
      { callId: 'room-1', hangup: true, endReason: canari.CallEndReason.CALL_END_REASON_DECLINED },
      'me@example.org',
      'device-1'
    );

    expect(seen).toEqual([false, true, false]);
  });

  it('stops when the callee is busy', async () => {
    const service = new CallService(fakeMls);
    const seen = ringbackOf(service);
    await callerJoined(service);

    await service.handleCallSignal(
      'callee@example.org',
      'group-1',
      { callId: 'room-1', busy: true, deviceId: 'device-9' },
      'me@example.org',
      'device-1'
    );

    expect(seen).toEqual([false, true, false]);
  });

  it('stops when the caller cancels, and names the outcome in the log', async () => {
    const service = new CallService(fakeMls);
    const seen = ringbackOf(service);
    await callerJoined(service);
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();

    service.endCall();

    expect(seen).toEqual([false, true, false]);
    expect(
      vi
        .mocked(appendLog)
        .mock.calls.some(([l]) =>
          String(l).includes('ringback stops - the call ends (outcome=cancelled)')
        )
    ).toBe(true);
  });

  it('stops when a setup step fails after the invite', async () => {
    const service = new CallService(fakeMls);
    const seen = ringbackOf(service);
    await callerJoined(service);

    (service as unknown as { failCall: (r: string) => void }).failCall('signalling closed');

    expect(seen).toEqual([false, true, false]);
  });

  it('stops when the ring window closes unanswered', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      server.ringTimeoutMs = 5;
      const service = new CallService(fakeMls);
      const seen = ringbackOf(service);
      await callerJoined(service);
      expect(seen).toEqual([false, true]);

      await vi.advanceTimersByTimeAsync(30);

      expect(seen).toEqual([false, true, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never plays for the callee, from the ring to the decline', async () => {
    const service = new CallService(fakeMls);
    const seen = ringbackOf(service);
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      incoming,
      'me@example.org',
      'device-1'
    );
    expect(get(service.callState)).toBe('incoming');

    service.endCall();

    expect(seen).toEqual([false]);
  });

  it("holds the app's sound from the outgoing ring to the end, and releases it at the summary", async () => {
    const service = new CallService(fakeMls);
    expect(callHoldsAppSound()).toBe(false);
    await callerJoined(service);
    expect(callHoldsAppSound()).toBe(true);

    service.endCall();

    expect(['ended', 'idle']).toContain(get(service.callState));
    expect(callHoldsAppSound()).toBe(false);
  });

  it("holds the app's sound while a call rings in, and a retired service lets go", async () => {
    const service = new CallService(fakeMls);
    await service.handleCallSignal(
      'peer@example.org',
      'group-1',
      incoming,
      'me@example.org',
      'device-1'
    );
    expect(callHoldsAppSound()).toBe(true);

    service.retireFromPageRing();

    expect(callHoldsAppSound()).toBe(false);
  });
});

/**
 * The client half of a GROUP call (WP-GC2): one leg per other participant, over the relay's
 * addressed mesh (`apps/call-service`, the server half). The fakes are the 1:1 call's; the room
 * tokens carry `max_seats`, which is what makes a call a group call on both ends.
 */
describe('a group call, client side (WP-GC2)', () => {
  const BOB = 'bob:seat-b';
  const CAROL = 'carol:seat-c';
  /** The CallMsg frames this device sent as a GROUP call's (`group_call`), since the last clear. */
  const sentGroupFrames = () =>
    vi
      .mocked(fakeMls.sendMessage)
      .mock.calls.map((c) => decodeAppMessage((c as unknown as [string, Uint8Array])[1]))
      .filter((msg) => !!msg?.groupCall);
  const answerSdp = JSON.stringify({ type: 'answer', sdp: 'v=0 answer' });

  it('refuses a token that signs the SFU relay, typed, before any socket opens (this build carries no such leg)', async () => {
    server.seats = 8;
    server.mode = 'sfu';
    const service = new CallService(fakeMls);
    await expect(service.startCall('group-1', false)).rejects.toBeInstanceOf(CallE2eSetupError);
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it.each([
    ['a relay mode signed into a call with no seat cap', null, 'cloudflare'],
    ['a room mode this build cannot read', 8, 'quic-relay'],
  ])('refuses %s, typed, before any socket opens', async (_name, seats, mode) => {
    server.seats = seats;
    server.mode = mode;
    const service = new CallService(fakeMls);
    await expect(service.startCall('group-1', false)).rejects.toBeInstanceOf(CallE2eSetupError);
    expect(FakeSocket.instances).toHaveLength(0);
  });

  /** The caller of a 4-seat audio group call, joined, nobody paired yet. */
  async function groupCaller(service: CallService) {
    server.seats = 4;
    return callerJoined(service);
  }

  /** The caller, with bob and carol paired (this side initiates both pairs) and connected. */
  async function groupCallWithTwo(service: CallService) {
    const ws = await groupCaller(service);
    ws.deliver({ type: 'PeerReady', initiator: true, peer: BOB });
    await settle();
    ws.deliver({ type: 'PeerReady', initiator: true, peer: CAROL });
    await settle();
    const [bob, carol] = FakePeerConnection.instances;
    for (const pc of [bob, carol]) {
      await pc.onnegotiationneeded!();
      pc.setIce('connected');
      pc.setConnection('connected');
    }
    await settle();
    return { ws, bob, carol };
  }

  it('reads its kind from the room token, keys one sender per member, rings as group_call and builds no peer connection before a pairing', async () => {
    const service = new CallService(fakeMls);
    const { apiFetch } = await import('$lib/utils/apiFetch');
    vi.mocked(apiFetch).mockClear();
    vi.mocked(fakeMls.sendMessage).mockClear();

    await groupCaller(service);

    expect(get(service.isGroupCall)).toBe(true);
    // This device is alice's leaf: its own key is the send key, the two others' are received.
    expect(workerAnswers.groupKeys?.peers).toEqual(['bob', 'carol']);
    expect(workerAnswers.keys).toBeNull();
    expect(FakePeerConnection.instances).toHaveLength(0);
    // The invite is a `group_call`: a build before group calls never rings for it.
    const invites = sentGroupFrames();
    expect(invites).toHaveLength(1);
    expect(invites[0]?.call).toBeFalsy();
    expect(invites[0]?.groupCall?.offerSdp).toBe('START');
    // The server is told this client carries group calls.
    const initiate = vi
      .mocked(apiFetch)
      .mock.calls.find(([url]) => String(url).includes('/api/calls/initiate'));
    expect(JSON.parse(String((initiate![1] as RequestInit).body))).toMatchObject({
      groupId: 'group-1',
      groupCallVersion: 2,
    });
  });

  it('opens one leg per PeerReady, addresses each leg its own frames, and gives each receiver its participant', async () => {
    const service = new CallService(fakeMls);
    const { ws, bob, carol } = await groupCallWithTwo(service);

    expect(FakePeerConnection.instances).toHaveLength(2);
    const offers = ws.framesOfType('Offer');
    expect(offers.map((f) => f.to)).toEqual([BOB, CAROL]);
    expect(ws.framesOfType('IceCandidate').every((f) => f.to === BOB || f.to === CAROL)).toBe(true);
    // The transforms of each leg were made in the task that created them, and say whose frames
    // each receiver opens; a sender names nobody.
    const receivers = FakeTransform.made.filter((o) => o.side === 'receiver');
    expect(receivers.map((o) => o.peer)).toEqual(['bob', 'carol']);
    expect(FakeTransform.made.filter((o) => o.side === 'sender').every((o) => !o.peer)).toBe(true);
    expect(bob.senders[0].late).toBeUndefined();
    expect(carol.senders[0].late).toBeUndefined();
    // Each leg has its own epoch, which the worker counts its frames under.
    expect(new Set(FakeTransform.made.map((o) => o.epoch)).size).toBe(2);

    // An answer stamped `from` bob applies to bob's leg only.
    ws.deliver({ type: 'Answer', sdp: answerSdp, from: BOB });
    await settle();
    expect(bob.remoteDescription?.type).toBe('answer');
    expect(carol.remoteDescription).toBeNull();
    // A frame from a seat this device holds no leg for is dropped, named.
    const { appendLog } = await import('$lib/utils/sessionLog');
    ws.deliver({ type: 'Answer', sdp: answerSdp, from: 'dave:seat-d' });
    await settle();
    expect(carol.remoteDescription).toBeNull();
    expect(
      vi.mocked(appendLog).mock.calls.some(([l]) => String(l).includes('holds no leg for'))
    ).toBe(true);
    expect(get(service.callState)).toBe('incall');
  });

  it('closes only the leg whose participant left, and ends the call when the last one leaves', async () => {
    const service = new CallService(fakeMls);
    const { ws, bob, carol } = await groupCallWithTwo(service);
    vi.mocked(fakeMls.sendMessage).mockClear();

    ws.deliver({ type: 'PeerLeft', peer: BOB });
    await settle();
    expect(bob.closed).toBe(true);
    expect(carol.closed).toBe(false);
    expect(get(service.callState)).toBe('incall');
    expect(get(service.groupTiles).map((t) => t.userId)).toEqual(['carol']);

    ws.deliver({ type: 'PeerLeft', peer: CAROL });
    await settle();
    expect(get(service.callState)).toBe('ended');
    // Its hangup is a group call's, and carries no unanswered outcome: it stops nobody's call.
    const hangups = sentGroupFrames().filter((m) => m?.groupCall?.hangup);
    expect(hangups).toHaveLength(1);
    expect(hangups[0]?.groupCall?.endReason ?? 0).toBe(0);
  });

  it("a participant's replaced device takes its old stream off the published map at once", async () => {
    const service = new CallService(fakeMls);
    const { ws, bob, carol } = await groupCallWithTwo(service);
    bob.remoteOfferAdds('audio');
    carol.remoteOfferAdds('audio');
    expect([...get(service.remoteStreams).keys()]).toContain('bob');

    // The relay's wire (WP-GC8): the SAME `peer`, a user id, and no `resumed`.
    ws.deliver({ type: 'PeerReady', initiator: true, peer: 'bob' });
    await settle();

    expect(bob.closed).toBe(true);
    expect([...get(service.remoteStreams).keys()]).not.toContain('bob');
    expect([...get(service.remoteStreams).keys()]).toContain('carol');
  });

  /**
   * One device per user (WP-GC8, decided 2026-11-13): bob's second device replaces his first. The
   * relay announces it to every present participant as ONE `PeerReady { peer: "bob" }` without
   * `resumed` - the same `peer` as before, a USER id, never a seat id - and no `PeerLeft`.
   */
  it("a participant's second device replaces the first on the relay's wire: that leg is rebuilt, the others and the call stay", async () => {
    const service = new CallService(fakeMls);
    const { ws, bob, carol } = await groupCallWithTwo(service);
    const heldBefore = FakePeerConnection.instances.length;

    // The relay's wire names a user id: the replaced and the new device share it.
    ws.deliver({ type: 'PeerReady', initiator: true, peer: 'bob' });
    await settle();

    // bob's leg to the OLD device is closed and a new one is built; carol's is untouched.
    expect(bob.closed).toBe(true);
    expect(carol.closed).toBe(false);
    expect(FakePeerConnection.instances).toHaveLength(heldBefore + 1);
    const fresh = FakePeerConnection.instances[FakePeerConnection.instances.length - 1];
    expect(fresh.closed).toBe(false);
    expect(get(service.callState)).toBe('incall');
    expect(
      get(service.groupTiles)
        .map((t) => t.userId)
        .sort()
    ).toEqual(['bob', 'carol']);
    // The role is read from THIS `PeerReady` (the pair's sides may flip), never kept from the old
    // leg: as the initiator the new leg offers, addressed to bob's user id (the first pairing's
    // offer went to the seat id this fixture paired under).
    await fresh.onnegotiationneeded?.();
    await settle();
    expect(ws.framesOfType('Offer').filter((f) => f.to === 'bob')).toHaveLength(1);

    // A frame the replaced device sent for the old leg and that reaches the NEW leg anyway must be
    // survived as a logged, ignored answer - never a failed leg or an ended call.
    ws.deliver({ type: 'Answer', sdp: answerSdp, from: 'bob' });
    await settle();
    expect(get(service.callState)).toBe('incall');
    expect(fresh.closed).toBe(false);

    // The call goes on with carol: bob's departure closes the new leg only, and the call stays.
    ws.deliver({ type: 'PeerLeft', peer: 'bob' });
    await settle();
    expect(fresh.closed).toBe(true);
    expect(carol.closed).toBe(false);
    expect(get(service.callState)).toBe('incall');
  });

  it('the replaced device itself is told with a PeerLeft naming nobody and ends its call', async () => {
    const service = new CallService(fakeMls);
    const { ws } = await groupCallWithTwo(service);

    ws.deliver({ type: 'PeerLeft' });
    await settle();

    expect(get(service.callState)).toBe('ended');
  });

  it('a PeerAway pauses only that leg', async () => {
    const service = new CallService(fakeMls);
    const { ws } = await groupCallWithTwo(service);

    ws.deliver({ type: 'PeerAway', peer: BOB });
    await settle();

    expect(get(service.reconnecting)).toBe(true);
    expect(get(service.callState)).toBe('incall');
    ws.deliver({ type: 'PeerReady', initiator: true, peer: BOB, resumed: true });
    await settle();
    expect(get(service.reconnecting)).toBe(false);
  });

  /**
   * A member's decline of a GROUP call, made the way the app makes it: a second device is rung by
   * a `group_call` invite and refuses it (`endCall()` while ringing), and the frame it SENT is
   * decoded and routed as the message pipeline routes it (`setupMessageHandler`: `group = !msg.call`)
   * - never a hangup built by hand and flagged a group call by the test.
   */
  async function realDecline(
    member: string
  ): Promise<{ callMsg: NonNullable<canari.IAppMessage['call']>; group: boolean }> {
    const decliner = new CallService(fakeMls);
    await decliner.handleCallSignal(
      'alice',
      'group-1',
      mkCallInvite('room-1', false, 'device-1', 60_000).call!,
      member,
      `device-${member}`,
      true
    );
    expect(get(decliner.callState)).toBe('incoming');
    const before = vi.mocked(fakeMls.sendMessage).mock.calls.length;
    decliner.endCall();
    await settle();
    const sent = vi
      .mocked(fakeMls.sendMessage)
      .mock.calls.slice(before)
      .map((c) => decodeAppMessage((c as unknown as [string, Uint8Array])[1]))
      .find((m) => m?.call?.hangup || m?.groupCall?.hangup);
    expect(sent).toBeTruthy();
    return { callMsg: (sent!.call ?? sent!.groupCall)!, group: !sent!.call };
  }

  it('a member declines a group invite as a group_call hangup, never a 1:1 call one', async () => {
    const service = new CallService(fakeMls);
    await service.handleCallSignal(
      'alice',
      'group-1',
      mkCallInvite('room-1', false, 'device-1', 60_000).call!,
      'bob',
      'device-b',
      true
    );
    expect(get(service.callState)).toBe('incoming');
    vi.mocked(fakeMls.sendMessage).mockClear();

    service.endCall();
    await settle();

    const hangups = vi
      .mocked(fakeMls.sendMessage)
      .mock.calls.map((c) => decodeAppMessage((c as unknown as [string, Uint8Array])[1]))
      .filter((m) => m?.call?.hangup || m?.groupCall?.hangup);
    expect(hangups).toHaveLength(1);
    expect(hangups[0]?.call).toBeFalsy();
    expect(hangups[0]?.groupCall?.hangup).toBe(true);
  });

  it('one decline does not end it: the caller keeps ringing the others', async () => {
    const service = new CallService(fakeMls);
    await groupCaller(service);
    const declined = await realDecline('bob');

    await service.handleCallSignal(
      'bob',
      'group-1',
      declined.callMsg,
      'alice',
      'device-1',
      declined.group
    );
    await service.handleCallSignal(
      'carol',
      'group-1',
      mkCallBusy('room-1', 'device-c').call!,
      'alice',
      'device-1',
      true
    );

    expect(get(service.callState)).toBe('calling');
    expect(get(service.ringingOut)).toBe(true);
  });

  it('the caller sends no ring-end while other participants are still in the call', async () => {
    const service = new CallService(fakeMls);
    await groupCallWithTwo(service);
    order.length = 0;

    service.endCall();
    await settle();

    expect(order).not.toContain('api:/api/calls/ring-end');
    expect(sentGroupFrames().some((m) => m?.groupCall?.hangup)).toBe(true);
  });

  it('keys a participant who joined the conversation after the call was keyed, before its leg makes a transform', async () => {
    const service = new CallService(fakeMls);
    const ws = await groupCaller(service);

    ws.deliver({ type: 'PeerReady', initiator: true, peer: 'dave:seat-d' });
    await settle();
    await settle();

    expect(workerAnswers.added).toEqual(['dave']);
    expect(FakePeerConnection.instances).toHaveLength(1);
    expect(FakeTransform.made.find((o) => o.side === 'receiver')?.peer).toBe('dave');
  });

  describe('the call key follows the group epoch (wiring)', () => {
    /** The commands of one type, in the order the service posted them. */
    const posted = (type: string) => workerAnswers.commands.filter((c) => c.type === type);
    const logLines = async () => {
      const { appendLog } = await import('$lib/utils/sessionLog');
      return vi.mocked(appendLog).mock.calls.map(([l]) => String(l));
    };
    const started: CallService[] = [];
    const newService = () => {
      const service = new CallService(fakeMls);
      started.push(service);
      return service;
    };
    beforeEach(() => {
      callGroup = { local: 0, server: 1, frame: Promise.withResolvers<void>() };
    });
    // Ends each call, which ends its watch: a watch left running would roll on the next test's moves.
    afterEach(() => {
      for (const service of started.splice(0)) service.endCall();
    });

    it('keys the worker with the key id of the epoch, and a late participant with the same id', async () => {
      applyCallGroupFrame(0x10009);
      const service = newService();
      const ws = await groupCaller(service);
      expect(posted('setGroupKeys')).toEqual([expect.objectContaining({ keyId: 9 })]);
      ws.deliver({ type: 'PeerReady', initiator: true, peer: 'dave:seat-d' });
      await settle();
      await settle();
      expect(posted('addReceiveKey')).toEqual([
        expect.objectContaining({ peer: 'dave', keyId: 9 }),
      ]);
    });

    it('an epoch move rolls the keys: one rollGroupKeys with the new key id and a roll id', async () => {
      const service = newService();
      await groupCaller(service);
      expect(posted('rollGroupKeys')).toHaveLength(0);
      applyCallGroupFrame(5);
      await settle();
      await settle();
      expect(posted('rollGroupKeys')).toEqual([
        expect.objectContaining({ keyId: 5, rollId: expect.any(Number) }),
      ]);
      // The proven move held sending until the roll command (which releases it): ONE hold, no failure.
      expect(posted('holdSend')).toHaveLength(1);
    });

    it('native state at E+1 with the epoch cache still at E at the wake: the roll still happens (a removal must not leave the old key sealing)', async () => {
      const service = newService();
      await groupCaller(service);
      // The cache (`getEpoch`, a JS mirror on Tauri) lags: it reads the held epoch although the
      // native group processed a removal commit. Only the export knows.
      vi.mocked(fakeMls.getEpoch).mockImplementation(() => 0);
      try {
        applyCallGroupFrame(5);
        await settle();
        await settle();
      } finally {
        vi.mocked(fakeMls.getEpoch).mockImplementation(() => callGroup.local);
      }
      expect(posted('rollGroupKeys')).toEqual([expect.objectContaining({ keyId: 5 })]);
    });

    it('a proven move withdraws the send key BEFORE the N+1 derivation, and the roll releases it', async () => {
      const service = newService();
      await groupCaller(service);
      const exports = vi.mocked(fakeMls.exportSecretAtEpoch);
      const seen: string[][] = [];
      const real = exports.getMockImplementation()!;
      exports.mockImplementation(async (...args: Parameters<typeof real>) => {
        seen.push(workerAnswers.commands.map((c) => c.type));
        return real(...args);
      });
      try {
        const from = workerAnswers.commands.length;
        applyCallGroupFrame(5);
        await settle();
        await settle();
        // The first export of the wake is the probe (no hold yet); every later one is the
        // derivation of the full set, which must find the hold already posted.
        const probeAt = seen.findIndex((cmds) => cmds.length === from);
        expect(probeAt).toBeGreaterThanOrEqual(0);
        const derivations = seen.slice(probeAt + 1);
        expect(derivations.length).toBeGreaterThan(0);
        for (const cmds of derivations) expect(cmds.slice(from)).toEqual(['holdSend']);
      } finally {
        exports.mockImplementation(real);
      }
      expect(posted('holdSend')).toHaveLength(1);
      expect(posted('rollGroupKeys')).toHaveLength(1);
      // The order of the commands is the proof: hold, then the roll that releases it.
      const tail = workerAnswers.commands.map((c) => c.type).slice(-2);
      expect(tail).toEqual(['holdSend', 'rollGroupKeys']);
      // An ordinary move is no failure: no ERROR, no "resumes" line, and the next move holds again.
      const lines = await logLines();
      expect(lines.some((l) => l.includes('ERROR the call keys could not follow'))).toBe(false);
      expect(lines).not.toContain('[Call] the call keys follow the group again - sending resumes');
      applyCallGroupFrame(6);
      await settle();
      await settle();
      expect(posted('holdSend')).toHaveLength(2);
    });

    it('a leg whose key the worker calls stale joins the roll waiters, is keyed after the roll, and never writes the stale key into the held set', async () => {
      const service = newService();
      const ws = await groupCaller(service);
      const keysBefore = (service as unknown as { groupKeys: { receive: Map<string, Uint8Array> } })
        .groupKeys;
      workerAnswers.staleAdds = 1;
      ws.deliver({ type: 'PeerReady', initiator: true, peer: 'dave:seat-d' });
      await settle();
      await settle();
      // Answered stale: the leg waits, nothing recorded, no failure logged for it.
      expect(workerAnswers.staleAnswered).toEqual(['dave']);
      expect(keysBefore.receive.has('dave')).toBe(false);
      expect(FakePeerConnection.instances).toHaveLength(0);
      expect(await logLines()).not.toEqual(
        expect.arrayContaining([expect.stringContaining('could not follow')])
      );
      // The roll lands: the leg derives again and the worker takes the key under the new id.
      applyCallGroupFrame(5);
      await settle();
      await settle();
      expect(posted('rollGroupKeys')).toHaveLength(1);
      expect(posted('addReceiveKey')).toEqual([
        expect.objectContaining({ peer: 'dave', keyId: 0 }),
        expect.objectContaining({ peer: 'dave', keyId: 5 }),
      ]);
      expect(keysBefore.receive.has('dave')).toBe(false);
      expect(FakePeerConnection.instances).toHaveLength(1);
    });

    it('a lagging epoch cache never rolls keys the worker already holds, nor holds sending', async () => {
      const service = newService();
      await groupCaller(service);
      // The cache (`getEpoch`, a JS mirror on Tauri) reads another epoch than the group is at:
      // the export reports the epoch the held keys already are at.
      vi.mocked(fakeMls.getEpoch).mockImplementation(() => 7);
      try {
        applyCallGroupFrame(0);
        await settle();
        await settle();
      } finally {
        vi.mocked(fakeMls.getEpoch).mockImplementation(() => callGroup.local);
      }
      expect(posted('rollGroupKeys')).toHaveLength(0);
      expect(posted('holdSend')).toHaveLength(0);
    });

    it('a lagging cache costs ONE export per wake, never one per member, and is said once per reading', async () => {
      const service = newService();
      await groupCaller(service);
      const exports = vi.mocked(fakeMls.exportSecretAtEpoch);
      vi.mocked(fakeMls.getEpoch).mockImplementation(() => 7);
      try {
        const before = exports.mock.calls.length;
        applyCallGroupFrame(0);
        await settle();
        await settle();
        // The probe is this device's own key alone: the keyed call has other members.
        expect(exports.mock.calls.length - before).toBe(1);
        applyCallGroupFrame(0);
        await settle();
        await settle();
        expect(exports.mock.calls.length - before).toBe(2);
      } finally {
        vi.mocked(fakeMls.getEpoch).mockImplementation(() => callGroup.local);
      }
      const said = (await logLines()).filter((l) => l.includes('the epoch cache reads 7'));
      expect(said).toHaveLength(1);
      expect(posted('rollGroupKeys')).toHaveLength(0);
    });

    it('a worker keyed again while sending is withdrawn gets holdSend IMMEDIATELY behind setGroupKeys', async () => {
      const service = newService();
      await groupCaller(service);
      const internals = service as unknown as {
        sendHeld: boolean;
        workerKeyReady: Promise<void> | null;
        ensureWorkerKeyReady: () => Promise<void>;
      };
      internals.sendHeld = true;
      internals.workerKeyReady = null;
      const from = workerAnswers.commands.length;
      const ready = internals.ensureWorkerKeyReady();
      // BEFORE the worker has answered `keyReady`: both commands are already posted, in this order.
      // (A hold posted from the `keyReady` handler leaves a window where frames are sealed under the
      // old keys; it would not be in the list yet here.)
      const types = workerAnswers.commands.slice(from).map((c) => c.type);
      expect(types).toEqual(['setGroupKeys', 'holdSend']);
      await ready;
    });

    describe('what the epoch cache is accused of, when one export proves the keys current', () => {
      const wake = async (reading: number) => {
        vi.mocked(fakeMls.getEpoch).mockImplementation(() => reading);
        try {
          applyCallGroupFrame(0x10009);
          await settle();
          await settle();
        } finally {
          vi.mocked(fakeMls.getEpoch).mockImplementation(() => callGroup.local);
        }
      };
      const warned = async () =>
        (await logLines()).filter((l) => l.includes('WARN the epoch cache reads'));

      it('a reading ABOVE the proven epoch is a defect: WARN', async () => {
        applyCallGroupFrame(0x10009);
        await groupCaller(newService());
        await wake(0x10010);
        expect(await warned()).toEqual([expect.stringContaining('reads 65552')]);
      });

      it('a group the cache has no entry for (reads 0) is a defect: WARN', async () => {
        applyCallGroupFrame(0x10009);
        await groupCaller(newService());
        await wake(0);
        expect(await warned()).toEqual([expect.stringContaining('reads 0')]);
      });

      it('a reading below the held epoch is a refresh in flight: debug, never WARN', async () => {
        applyCallGroupFrame(0x10009);
        await groupCaller(newService());
        const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
        try {
          await wake(4);
          expect(debug).toHaveBeenCalledWith(expect.stringContaining('the epoch cache reads 4'));
        } finally {
          debug.mockRestore();
        }
        expect(await warned()).toEqual([]);
        // Said in the exported call log too, at a debug prefix.
        expect(await logLines()).toEqual(
          expect.arrayContaining([expect.stringContaining('[Call] debug: the epoch cache reads 4')])
        );
        expect(posted('rollGroupKeys')).toHaveLength(0);
      });
    });

    it('an export refused because this device was REMOVED ends the call, typed from the membership fact', async () => {
      const service = newService();
      await groupCaller(service);
      // The Remove commit was applied and the state is still held: the exporter refuses, and the
      // membership read answers false (a dropped group would THROW there, see the next tests).
      vi.mocked(fakeMls.exportSecretAtEpoch).mockRejectedValueOnce(new Error('export refused'));
      vi.mocked(fakeMls.isGroupActive).mockResolvedValueOnce(false);
      applyCallGroupFrame(callGroup.local);
      await settle();
      await settle();
      expect(await logLines()).toEqual(
        expect.arrayContaining([expect.stringContaining('ERROR this device was removed')])
      );
      expect(['ended', 'idle']).toContain(get(service.callState));
      // It left: no hold for a retry, no roll.
      expect(posted('rollGroupKeys')).toHaveLength(0);
      expect(posted('holdSend')).toHaveLength(0);
    });

    /** What the removed device's chat notifier answers for the row: retired as removed or not. */
    const removedRow = { value: false };
    const chatWithRow = () => ({
      onCallStarted: vi.fn(),
      onCallEnded: vi.fn(),
      isConversationRemoved: vi.fn((_groupId: string) => removedRow.value),
    });
    /** The state a removal leaves: the exporter refuses and the membership read throws. */
    const dropGroupState = () => {
      vi.mocked(fakeMls.exportSecretAtEpoch).mockRejectedValue(new Error('Group not found'));
      vi.mocked(fakeMls.isGroupActive).mockRejectedValue(new Error('Group not found'));
    };
    const restoreGroupState = () => {
      vi.mocked(fakeMls.exportSecretAtEpoch).mockReset();
      vi.mocked(fakeMls.isGroupActive).mockReset();
      vi.mocked(fakeMls.isGroupActive).mockImplementation(async () => true);
      removedRow.value = false;
    };

    it('the usual removal: state DROPPED, then the row retired as removed ends the call, with no record in the thread it left', async () => {
      const chat = chatWithRow();
      const service = newService();
      service.setChatNotifier(chat);
      await groupCaller(service);
      const { showToast } = await import('$lib/stores/toast.svelte');
      vi.mocked(showToast).mockClear();
      dropGroupState();
      try {
        // A wake while the row is not retired yet (a repair in flight looks the same): held.
        applyCallGroupFrame(callGroup.local);
        await settle();
        await settle();
        expect(['incall', 'calling']).toContain(get(service.callState));
        expect(posted('holdSend').length).toBeGreaterThan(0);
        // The retirement is the wake, and the row it wrote is what the call reads.
        removedRow.value = true;
        announceConversationRetired('group-1', () => undefined);
        await settle();
      } finally {
        restoreGroupState();
      }
      expect(await logLines()).toEqual(
        expect.arrayContaining([expect.stringContaining('ERROR this device was removed')])
      );
      expect(['ended', 'idle']).toContain(get(service.callState));
      expect(vi.mocked(showToast)).toHaveBeenCalledWith(m.call_group_membership_lost(), 'error');
      expect(chat.onCallEnded).not.toHaveBeenCalled();
    });

    it('a removal with NO event (a permanent repair, discovery) ends the call when the next wake finds the row retired', async () => {
      const chat = chatWithRow();
      const service = newService();
      service.setChatNotifier(chat);
      await groupCaller(service);
      dropGroupState();
      removedRow.value = true;
      try {
        applyCallGroupFrame(callGroup.local);
        await settle();
        await settle();
      } finally {
        restoreGroupState();
      }
      expect(['ended', 'idle']).toContain(get(service.callState));
      expect(posted('holdSend')).toHaveLength(0);
    });

    it('a removal that landed DURING the key setup, before the watch listened, ends the call on the first roll', async () => {
      const chat = chatWithRow();
      const service = newService();
      service.setChatNotifier(chat);
      await groupCaller(service);
      // The state was dropped and the row retired while the keys were being handed to the worker:
      // the announcement went to nobody, and no group event follows. A watch started now (as the end
      // of the setup does) rolls at once, and that roll is typed from the row.
      dropGroupState();
      removedRow.value = true;
      try {
        (
          service as unknown as { startKeyEpochWatch(g: string, c: string): void }
        ).startKeyEpochWatch('group-1', 'call-1');
        await settle();
        await settle();
      } finally {
        restoreGroupState();
      }
      expect(await logLines()).toEqual(
        expect.arrayContaining([expect.stringContaining('the export refusal is a removal')])
      );
      expect(['ended', 'idle']).toContain(get(service.callState));
    });

    it('a retirement of ANOTHER group leaves the call alone, and one whose row does not say removed keeps it', async () => {
      const chat = chatWithRow();
      const service = newService();
      service.setChatNotifier(chat);
      await groupCaller(service);
      removedRow.value = true;
      announceConversationRetired('some-other-group', () => undefined);
      await settle();
      expect(['incall', 'calling']).toContain(get(service.callState));
      // A retirement whose row does not say removed (the row moved on): nothing to end.
      removedRow.value = false;
      announceConversationRetired('group-1', () => undefined);
      await settle();
      expect(['incall', 'calling']).toContain(get(service.callState));
      expect(await logLines()).toEqual(
        expect.arrayContaining([
          expect.stringContaining('its row does not say removed: the call stays'),
        ])
      );
    });

    it('a row retired as removed with the group state still HELD and active ends the call (a server refusal on a missed Remove)', async () => {
      const chat = chatWithRow();
      const service = newService();
      service.setChatNotifier(chat);
      await groupCaller(service);
      removedRow.value = true;
      try {
        announceConversationRetired('group-1', () => undefined);
        await settle();
        await settle();
      } finally {
        restoreGroupState();
      }
      expect(await logLines()).toEqual(
        expect.arrayContaining([
          expect.stringContaining('the conversation row is retired as removed'),
        ])
      );
      expect(['ended', 'idle']).toContain(get(service.callState));
    });

    it('a row retired during the setup with the state held ends the call at the watch start', async () => {
      const chat = chatWithRow();
      const service = newService();
      service.setChatNotifier(chat);
      await groupCaller(service);
      removedRow.value = true;
      try {
        const signal = (service as unknown as { groupRemovalWatch: AbortController | null })
          .groupRemovalWatch!.signal;
        const left = await (
          service as unknown as {
            leaveIfGroupGone(g: string, s: AbortSignal, t: string): Promise<boolean>;
          }
        ).leaveIfGroupGone('group-1', signal, 'checked at the watch start');
        expect(left).toBe(true);
      } finally {
        restoreGroupState();
      }
      expect(['ended', 'idle']).toContain(get(service.callState));
    });

    it('a row already retired as removed when the keys reach the worker ends the call at the watch start, with the state held', async () => {
      const chat = chatWithRow();
      const service = newService();
      service.setChatNotifier(chat);
      removedRow.value = true;
      try {
        server.seats = 4;
        // The keys are set up before the socket opens, so the call ends first: the start settles
        // however it settles, and the state is what is read.
        await service.startCall('group-1', false).catch(() => undefined);
        await settle();
        await settle();
      } finally {
        restoreGroupState();
      }
      expect(await logLines()).toEqual(
        expect.arrayContaining([expect.stringContaining('checked at the watch start')])
      );
      expect(['ended', 'idle']).toContain(get(service.callState));
    });

    it('the group deleted from this device (a purge: the row is gone, nothing is written) ends the call through the follower', async () => {
      const chat = chatWithRow();
      const service = newService();
      service.setChatNotifier(chat);
      await groupCaller(service);
      const { showToast } = await import('$lib/stores/toast.svelte');
      vi.mocked(showToast).mockClear();
      // No row to read, the state may still be held: the purge announces to its followers only.
      await announceGroupRemoved('group-1');
      await settle();
      expect(await logLines()).toEqual(
        expect.arrayContaining([
          expect.stringContaining('the conversation was deleted from this device'),
        ])
      );
      expect(['ended', 'idle']).toContain(get(service.callState));
      expect(vi.mocked(showToast)).toHaveBeenCalledWith(m.call_group_membership_lost(), 'error');
    });

    it('a group purged while the member list is still being read ends the call (the watch listens from the setup start)', async () => {
      const service = newService();
      let release!: (v: string[]) => void;
      vi.mocked(fakeMls.getGroupMemberIdentities).mockImplementationOnce(
        () => new Promise<string[]>((resolve) => (release = resolve))
      );
      server.seats = 4;
      const started = service.startCall('group-1', false).catch(() => undefined);
      await settle();
      // handleDeleteGroupLocally keeps the MLS state: the purge is the only signal there is.
      await announceGroupRemoved('group-1');
      await settle();
      expect(['ended', 'idle']).toContain(get(service.callState));
      release([]);
      await started;
      expect(await logLines()).toEqual(
        expect.arrayContaining([
          expect.stringContaining('the conversation was deleted from this device'),
        ])
      );
    });

    it('a purge of ANOTHER group leaves the call alone', async () => {
      const service = newService();
      await groupCaller(service);
      await announceGroupRemoved('some-other-group');
      await settle();
      expect(['incall', 'calling']).toContain(get(service.callState));
    });

    it('a retirement after the call ended toasts and logs nothing, and once the watch is over nothing listens', async () => {
      const chat = chatWithRow();
      const service = newService();
      service.setChatNotifier(chat);
      await groupCaller(service);
      const { showToast } = await import('$lib/stores/toast.svelte');
      service.endCall(false);
      await settle();
      vi.mocked(showToast).mockClear();
      dropGroupState();
      removedRow.value = true;
      try {
        // In the ended summary's window: the watch still lives, and says so quietly.
        announceConversationRetired('group-1', () => undefined);
        await settle();
        expect(vi.mocked(showToast)).not.toHaveBeenCalled();
        expect(await logLines()).not.toEqual(
          expect.arrayContaining([expect.stringContaining('ERROR this device was removed')])
        );
        // Past the summary the watch is aborted and its subscription gone: no read at all.
        await vi.advanceTimersByTimeAsync(5_000);
        const read = vi.spyOn(
          service as unknown as { whyLeftGroup(g: string): Promise<unknown> },
          'whyLeftGroup'
        );
        // The retire listener itself is gone (its guard on the aborted signal would hide a leak from
        // `whyLeftGroup`, so the entry point is the one watched).
        const entered = vi.spyOn(
          service as unknown as { leaveIfGroupGone(...a: unknown[]): Promise<boolean> },
          'leaveIfGroupGone'
        );
        announceConversationRetired('group-1', () => undefined);
        const leave = vi.spyOn(
          service as unknown as { leaveRemovedCall(...a: unknown[]): unknown },
          'leaveRemovedCall'
        );
        await announceGroupRemoved('group-1');
        await settle();
        expect(read).not.toHaveBeenCalled();
        expect(entered).not.toHaveBeenCalled();
        expect(leave).not.toHaveBeenCalled();
      } finally {
        restoreGroupState();
      }
      expect(vi.mocked(showToast)).not.toHaveBeenCalled();
    });

    it('a group state dropped for a REPAIR (fork recovery) is not an eviction: sending is held, the rejoin restores it', async () => {
      const service = newService();
      await groupCaller(service);
      vi.mocked(fakeMls.exportSecretAtEpoch).mockRejectedValueOnce(new Error('Group not found'));
      vi.mocked(fakeMls.isGroupActive).mockRejectedValueOnce(new Error('Group not found'));
      applyCallGroupFrame(callGroup.local);
      await settle();
      await settle();
      expect(['incall', 'calling']).toContain(get(service.callState));
      expect(posted('holdSend').length).toBeGreaterThan(0);
      // The rejoin applies a frame: the next wake restores sending.
      applyCallGroupFrame(callGroup.local);
      await settle();
      await settle();
      expect(posted('rollGroupKeys')).toHaveLength(1);
    });

    it('an export refused while still a member holds sending, names what clears it, and the next group event restores it', async () => {
      const service = newService();
      await groupCaller(service);
      vi.mocked(fakeMls.exportSecretAtEpoch).mockRejectedValueOnce(new Error('WC not initialized'));
      applyCallGroupFrame(callGroup.local);
      await settle();
      await settle();
      // Still in the call, fail-closed, and the ERROR line says which event clears it.
      expect(['ended', 'idle']).not.toContain(get(service.callState));
      expect(posted('holdSend')).toHaveLength(1);
      expect(await logLines()).toEqual(
        expect.arrayContaining([expect.stringContaining('cleared by the next group event')])
      );
      applyCallGroupFrame(callGroup.local);
      await settle();
      await settle();
      expect(posted('rollGroupKeys')).toHaveLength(1);
    });

    it('a hold set by a failed probe is retried by the next wake even once the cache reads the held epoch', async () => {
      const service = newService();
      await groupCaller(service);
      const exports = vi.mocked(fakeMls.exportSecretAtEpoch);
      // A wake while the cache lags; the probe export throws once, so sending is withdrawn.
      vi.mocked(fakeMls.getEpoch).mockImplementation(() => 7);
      exports.mockRejectedValueOnce(new Error('export unavailable'));
      try {
        applyCallGroupFrame(callGroup.local);
        await settle();
        await settle();
      } finally {
        // The cache catches up: it now reads the held epoch.
        vi.mocked(fakeMls.getEpoch).mockImplementation(() => callGroup.local);
      }
      expect(posted('holdSend')).toHaveLength(1);
      expect(posted('rollGroupKeys')).toHaveLength(0);
      applyCallGroupFrame(callGroup.local);
      await settle();
      await settle();
      expect(posted('rollGroupKeys')).toHaveLength(1);
      expect(await logLines()).toContain(
        '[Call] the call keys follow the group again - sending resumes'
      );
    });

    it('three wakes refused for the same reason say ERROR once, and the count when a roll lands', async () => {
      const service = newService();
      await groupCaller(service);
      workerAnswers.rollAnswer = 'refuse';
      for (const epoch of [5, 6, 7]) {
        applyCallGroupFrame(epoch);
        await settle();
        await settle();
      }
      // The worker refused three times, with one detail each time.
      expect(posted('rollGroupKeys')).toHaveLength(3);
      const errors = () =>
        logLines().then((ls) =>
          ls.filter((l) => l.includes('ERROR the call keys could not follow'))
        );
      expect(await errors()).toHaveLength(1);
      // Wake 1: the proven-move hold, then the refusal's; the next two wakes find sending already
      // withdrawn and hold once each, on the refusal.
      expect(posted('holdSend')).toHaveLength(4);
      workerAnswers.rollAnswer = 'ok';
      applyCallGroupFrame(8);
      await settle();
      await settle();
      expect(await logLines()).toEqual(
        expect.arrayContaining([
          expect.stringContaining('refused 2 more time(s) for the same reason'),
        ])
      );
    });

    it('a refused roll withdraws the send key, and the next wake retries', async () => {
      const service = newService();
      await groupCaller(service);
      workerAnswers.rollAnswer = 'refuse';
      applyCallGroupFrame(5);
      await settle();
      await settle();
      expect(posted('rollGroupKeys')).toHaveLength(1);
      // The proven move held sending before the derivation, and the refusal held it again.
      expect(posted('holdSend')).toHaveLength(2);
      expect(await logLines()).toEqual(
        expect.arrayContaining([expect.stringContaining('ERROR the call keys could not follow')])
      );
      // The watch lives: the next wake derives again, and a worker that takes it resumes sending.
      workerAnswers.rollAnswer = 'ok';
      applyCallGroupFrame(6);
      await settle();
      await settle();
      expect(posted('rollGroupKeys').map((c) => c.keyId)).toEqual([5, 6]);
      expect(await logLines()).toContain(
        '[Call] the call keys follow the group again - sending resumes'
      );
    });

    it('a leg whose key was exported at another epoch waits for the roll instead of handing a key of the wrong generation', async () => {
      const service = newService();
      const ws = await groupCaller(service);
      // The group moved: the export for the late participant reports epoch 5, the keys are at 0.
      callGroup.local = 5;
      ws.deliver({ type: 'PeerReady', initiator: true, peer: 'dave:seat-d' });
      await settle();
      await settle();
      // No frame was applied, so no roll ran: the leg waits and nothing was handed to the worker.
      expect(posted('addReceiveKey')).toHaveLength(0);
      // The commit's frame lands: the roll carries dave's key, and the leg resumes.
      applyCallGroupFrame(5);
      await settle();
      await settle();
      expect(posted('rollGroupKeys')).toHaveLength(1);
      // ... and the leg is keyed under the new generation once the roll lands (the wait resolved).
      expect(posted('addReceiveKey')).toEqual([
        expect.objectContaining({ peer: 'dave', keyId: 5 }),
      ]);
    });
  });

  it('a 1:1 call keeps its wire: no `to` on any frame, one `call` kind invite', async () => {
    const service = new CallService(fakeMls);
    vi.mocked(fakeMls.sendMessage).mockClear();
    const ws = await callerJoined(service);
    ws.deliver({ type: 'PeerReady', initiator: true });
    await settle();
    await FakePeerConnection.instances[0].onnegotiationneeded!();
    await settle();

    expect(get(service.isGroupCall)).toBe(false);
    expect(ws.sent.length).toBeGreaterThan(1);
    expect(ws.sent.every((f) => !('to' in f))).toBe(true);
    expect(sentGroupFrames()).toHaveLength(0);
    expect(sentCallFrames()).toHaveLength(1);
  });

  it('a callee rung for a group call that rings out writes its own missed record', async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    await service.handleCallSignal(
      'bob',
      'group-1',
      mkCallInvite('room-1', false, 'device-b', 60_000).call!,
      'alice',
      'device-1',
      true
    );
    expect(get(service.callState)).toBe('incoming');

    await vi.advanceTimersByTimeAsync(60_000);

    expect(get(service.callState)).toBe('idle');
    expect(chat.onCallEnded).toHaveBeenCalledWith(
      'group-1',
      'room-1',
      ENDED_AT,
      'not-answered',
      'bob'
    );
  });

  it("a ringing callee's ring stops on the caller's cancel, and not on another member's decline", async () => {
    const declined = await realDecline('carol');
    const service = new CallService(fakeMls);
    await service.handleCallSignal(
      'bob',
      'group-1',
      mkCallInvite('room-1', false, 'device-b', 60_000).call!,
      'alice',
      'device-1',
      true
    );
    await service.handleCallSignal(
      'carol',
      'group-1',
      declined.callMsg,
      'alice',
      'device-1',
      declined.group
    );
    expect(get(service.callState)).toBe('incoming');

    await service.handleCallSignal(
      'bob',
      'group-1',
      mkCallHangup('room-1', 'device-b', 'cancelled').call!,
      'alice',
      'device-1',
      true
    );
    expect(get(service.callState)).not.toBe('incoming');
  });

  it('a callee answers with the token that names the group call, and keys per sender', async () => {
    server.seats = 4;
    const service = new CallService(fakeMls);
    await service.handleCallSignal(
      'bob',
      'group-1',
      mkCallInvite('room-1', false, 'device-b', 60_000).call!,
      'alice',
      'device-1',
      true
    );
    const accepted = service.acceptCall('group-1', 'room-1');
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1' });
    await accepted;

    expect(get(service.isGroupCall)).toBe(true);
    expect(workerAnswers.groupKeys?.peers).toEqual(['bob', 'carol']);
    const { apiFetch } = await import('$lib/utils/apiFetch');
    const token = vi
      .mocked(apiFetch)
      .mock.calls.map(([url]) => String(url))
      .find((url) => url.includes('/api/calls/room-token'));
    expect(new URL(token!).searchParams.get('groupCallVersion')).toBe('2');
    // The callee's own answered notice travels as the group call's kind.
    expect(sentGroupFrames().some((m) => m?.groupCall?.answered)).toBe(true);
  });

  /**
   * A member rung by bob's group call, answering it. The relay's `Joined` carries `joined` - its
   * `others` count, or nothing (a relay older than the count).
   */
  async function answeredMember(service: CallService, joined: Record<string, unknown>) {
    server.seats = 4;
    await service.handleCallSignal(
      'bob',
      'group-1',
      mkCallInvite('room-1', false, 'device-b', 60_000).call!,
      'alice',
      'device-1',
      true
    );
    const before = FakeSocket.instances.length;
    const accepted = service.acceptCall('group-1', 'room-1');
    await settle();
    const ws = FakeSocket.instances[before];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1', ...joined });
    await accepted;
    await settle();
    return ws;
  }

  /** The group hangups this device sent since `from` (an index into the sent MLS messages). */
  const groupHangupsSince = (from: number) =>
    vi
      .mocked(fakeMls.sendMessage)
      .mock.calls.slice(from)
      .map((c) => decodeAppMessage((c as unknown as [string, Uint8Array])[1]))
      .filter((m) => m?.groupCall?.hangup)
      .map((m) => m!.groupCall!);

  it('an answer into a room every other participant already left ends the call, saying the room is empty, with no missed record', async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const service = new CallService(fakeMls);
    service.setChatNotifier(chat);
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();
    const sentBefore = vi.mocked(fakeMls.sendMessage).mock.calls.length;

    await answeredMember(service, { others: 0 });

    expect(get(service.callState)).toBe('ended');
    expect(showToast).toHaveBeenCalledWith(m.call_group_already_over(), 'info');
    const hangups = groupHangupsSince(sentBefore);
    expect(hangups).toHaveLength(1);
    expect(hangups[0].roomEmpty).toBe(true);
    expect(hangups[0].endReason ?? 0).toBe(0);
    // This device answered: its record is an answered call's (no outcome), never a missed one.
    expect(chat.onCallEnded).toHaveBeenCalledTimes(1);
    expect(chat.onCallEnded.mock.calls[0][3]).toBeUndefined();
  });

  it("an answer into an empty room the server still holds waits for its caller, and ends on the caller's own hangup", async () => {
    // A release handed the ringing caller to this replica: its seat is not here yet, so the room
    // reads empty while the call is alive. The server is the witness that tells the two apart.
    server.ongoing = { callId: 'room-1', callerId: 'bob', hasVideo: false };
    const service = new CallService(fakeMls);
    await answeredMember(service, { others: 0 });

    expect(get(service.callState)).toBe('incall');
    // The call screen says it waits alone, so the way out is plain.
    expect(get(service.waitingForCaller)).toBe(true);
    const { showToast } = await import('$lib/stores/toast.svelte');
    vi.mocked(showToast).mockClear();

    // The caller never returns and ends its own call: this device, alone, ends with it.
    await service.handleCallSignal(
      'bob',
      'group-1',
      { callId: 'room-1', hangup: true } as never,
      'alice',
      'device-1',
      true
    );
    expect(get(service.callState)).toBe('ended');
    expect(showToast).toHaveBeenCalledWith(m.call_group_already_over(), 'info');
  });

  it("the relay's room-empty statement ends a call waiting alone, never one with a participant", async () => {
    server.ongoing = { callId: 'room-1', callerId: 'bob', hasVideo: false };
    const alone = new CallService(fakeMls);
    await answeredMember(alone, { others: 0 });
    expect(get(alone.callState)).toBe('incall');
    alone.endRingFromServer('room-1', 'room-empty');
    expect(get(alone.callState)).toBe('ended');

    const withBob = new CallService(fakeMls);
    const ws = await answeredMember(withBob, { others: 0 });
    ws.deliver({ type: 'PeerReady', initiator: false, peer: 'bob' });
    await settle();
    withBob.endRingFromServer('room-1', 'room-empty');
    expect(get(withBob.callState)).toBe('incall');
  });

  it('the waiting-alone line is derived from the roster: gone on an arrival, back when the room empties again', async () => {
    server.ongoing = { callId: 'room-1', callerId: 'bob', hasVideo: false };
    const service = new CallService(fakeMls);
    const ws = await answeredMember(service, { others: 0 });
    expect(get(service.waitingForCaller)).toBe(true);

    // The caller arrives: nobody is waiting alone any more.
    ws.deliver({ type: 'PeerReady', initiator: false, peer: 'bob' });
    await settle();
    expect(get(service.waitingForCaller)).toBe(false);

    // It leaves again: the room is empty once more and the line is back.
    ws.deliver({ type: 'PeerLeft', peer: 'bob' });
    await settle();
    expect(get(service.waitingForCaller)).toBe(true);
  });

  it('an answer into an empty room the server no longer lists ends at once', async () => {
    server.ongoing = null;
    const service = new CallService(fakeMls);
    await answeredMember(service, { others: 0 });
    expect(get(service.callState)).toBe('ended');
  });

  it('an answer into a room others still hold waits for their pairings', async () => {
    const service = new CallService(fakeMls);

    await answeredMember(service, { others: 2 });

    expect(get(service.callState)).toBe('incall');
  });

  it('an answer through a relay older than the seat count waits for a pairing, as before, and says why', async () => {
    const service = new CallService(fakeMls);
    const { appendLog } = await import('$lib/utils/sessionLog');
    vi.mocked(appendLog).mockClear();

    await answeredMember(service, {});

    expect(get(service.callState)).toBe('incall');
    expect(
      vi.mocked(appendLog).mock.calls.some(([l]) => String(l).includes('states no seat count'))
    ).toBe(true);
  });

  it("the caller's own empty room ends nothing: it is empty by design until someone answers", async () => {
    const service = new CallService(fakeMls);
    server.seats = 4;
    const started = service.startCall('group-1', false);
    await settle();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.deliver({ type: 'Joined', room_id: 'room-1', others: 0 });
    await started;
    await settle();

    expect(get(service.callState)).toBe('calling');
  });

  it("a leg that failed is not a participant gone: its seat still holds the room, so the call's end sends no ring-end and claims no empty room", async () => {
    const service = new CallService(fakeMls);
    const ws = await groupCaller(service);
    // Bob is seated and paired, but no media path to him ever connects.
    ws.deliver({ type: 'PeerReady', initiator: true, peer: BOB });
    await settle();
    order.length = 0;
    const sentBefore = vi.mocked(fakeMls.sendMessage).mock.calls.length;

    FakePeerConnection.instances[0].setIce('failed');
    await settle();

    // The last leg closed, so the call ends here - but bob still holds his seat (no PeerLeft):
    // members still rung may join him, and nobody is told the room is empty.
    expect(get(service.callState)).toBe('ended');
    expect(order).not.toContain('api:/api/calls/ring-end');
    const hangups = groupHangupsSince(sentBefore);
    expect(hangups).toHaveLength(1);
    expect(hangups[0].roomEmpty ?? false).toBe(false);
  });

  it("a ringing member's ring stops on the LAST participant's hangup of an answered call, not on the first", async () => {
    // The first to leave: a member who answered, paired with bob (the caller), and hangs up while
    // bob is still in the room.
    const first = new CallService(fakeMls);
    const firstWs = await answeredMember(first, { others: 1 });
    firstWs.deliver({ type: 'PeerReady', initiator: false, peer: 'bob' });
    await settle();
    let sentBefore = vi.mocked(fakeMls.sendMessage).mock.calls.length;
    first.endCall();
    await settle();
    const [firstHangup] = groupHangupsSince(sentBefore);
    expect(firstHangup.roomEmpty ?? false).toBe(false);

    // The last to leave: another member, whose last other participant leaves the room.
    const last = new CallService(fakeMls);
    const lastWs = await answeredMember(last, { others: 1 });
    lastWs.deliver({ type: 'PeerReady', initiator: false, peer: 'bob' });
    await settle();
    const { apiFetch } = await import('$lib/utils/apiFetch');
    vi.mocked(apiFetch).mockClear();
    sentBefore = vi.mocked(fakeMls.sendMessage).mock.calls.length;
    lastWs.deliver({ type: 'PeerLeft', peer: 'bob' });
    await settle();
    const [lastHangup] = groupHangupsSince(sentBefore);
    expect(lastHangup.roomEmpty).toBe(true);
    // The server's ring-end names the fact that closed the ring (WP-GC7, the client line).
    const ringEnds = vi
      .mocked(apiFetch)
      .mock.calls.filter(([url]) => String(url).includes('/api/calls/ring-end'))
      .map(([, init]) => JSON.parse(String(init?.body)).reason);
    expect(ringEnds).toEqual(['room-empty']);

    // A third member, still rung by bob's call.
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const rung = new CallService(fakeMls);
    rung.setChatNotifier(chat);
    await rung.handleCallSignal(
      'bob',
      'group-1',
      mkCallInvite('room-1', false, 'device-b', 60_000).call!,
      'carol',
      'device-c',
      true
    );
    expect(get(rung.callState)).toBe('incoming');

    await rung.handleCallSignal('dave', 'group-1', firstHangup, 'carol', 'device-c', true);
    expect(get(rung.callState)).toBe('incoming');

    await rung.handleCallSignal('erin', 'group-1', lastHangup, 'carol', 'device-c', true);
    expect(get(rung.callState)).toBe('idle');
    // Nobody else writes this member's record of a call others answered: it writes its missed one.
    expect(chat.onCallEnded).toHaveBeenCalledWith(
      'group-1',
      'room-1',
      ENDED_AT,
      'not-answered',
      'bob'
    );
  });

  it("the relay's room-empty statement stops a ring no participant could stop, and only that ring", async () => {
    const chat = { onCallStarted: vi.fn(), onCallEnded: vi.fn() };
    const rung = new CallService(fakeMls);
    rung.setChatNotifier(chat);
    await rung.handleCallSignal(
      'bob',
      'group-1',
      mkCallInvite('room-1', false, 'device-b', 60_000).call!,
      'carol',
      'device-c',
      true
    );
    expect(get(rung.callState)).toBe('incoming');

    // Another call's end leaves this ring alone.
    rung.endRingFromServer('room-other', 'room-empty');
    expect(get(rung.callState)).toBe('incoming');
    expect(chat.onCallEnded).not.toHaveBeenCalled();

    // The last two participants left together: neither said roomEmpty, the relay does.
    rung.endRingFromServer('room-1', 'room-empty');
    expect(get(rung.callState)).toBe('idle');
    expect(chat.onCallEnded).toHaveBeenCalledWith(
      'group-1',
      'room-1',
      ENDED_AT,
      'not-answered',
      'bob'
    );
  });

  it("the relay's room-empty statement never touches a call this device answered", async () => {
    const service = new CallService(fakeMls);
    const ws = await answeredMember(service, { others: 1 });
    ws.deliver({ type: 'PeerReady', initiator: false, peer: 'bob' });
    await settle();
    const before = get(service.callState);

    service.endRingFromServer('room-1', 'room-empty');

    expect(get(service.callState)).toBe(before);
    expect(before).not.toBe('idle');
  });

  it('refuses an answer whose token says 1:1 for an invite that rang as a group call', async () => {
    const service = new CallService(fakeMls);
    await service.handleCallSignal(
      'bob',
      'group-1',
      mkCallInvite('room-1', false, 'device-b', 60_000).call!,
      'alice',
      'device-1',
      true
    );
    await service.acceptCall('group-1', 'room-1');
    await settle();

    expect(FakeSocket.instances).toHaveLength(0);
    expect(get(service.callState)).not.toBe('incall');
  });
});

describe('ringFromServer rings through the same gates as an in-app invite', () => {
  const ring = {
    groupId: 'group-1',
    callId: 'room-9',
    callerId: 'peer@example.org',
    hasVideo: false,
    ringTimeoutMs: 40_000,
  };

  it('rings the incoming call when every gate lets it through', async () => {
    const service = new CallService(fakeMls);

    await service.ringFromServer(ring, 'me@example.org', 'device-1');

    expect(get(service.callState)).toBe('incoming');
    expect(service.currentCallId).toBe('room-9');
    expect(service.incomingCallerId).toBe('peer@example.org');
    expect(get(service.isGroupCall)).toBe(true);
  });

  it('does not ring in a conversation whose call permission refuses it', async () => {
    const { notificationPreferences } = await import('$lib/stores/notificationPreferences.svelte');
    vi.mocked(notificationPreferences.callsAllowed).mockReturnValueOnce(false);
    const service = new CallService(fakeMls);

    await service.ringFromServer(ring, 'me@example.org', 'device-1');

    expect(notificationPreferences.callsAllowed).toHaveBeenCalledWith('group-1');
    expect(get(service.callState)).toBe('idle');
    expect(service.currentCallId).toBeNull();
  });

  it('does not ring while the server kill switch reads off', async () => {
    serverSwitch.mode = 'off';
    try {
      const service = new CallService(fakeMls);

      await service.ringFromServer(ring, 'me@example.org', 'device-1');

      expect(get(service.callState)).toBe('idle');
    } finally {
      serverSwitch.mode = 'audio';
    }
  });

  it('does not ring a caller this device has blocked', async () => {
    const { isBlockedWith } = await import('$lib/users/blocks');
    vi.mocked(isBlockedWith).mockResolvedValueOnce(true);
    const service = new CallService(fakeMls);

    await service.ringFromServer(ring, 'me@example.org', 'device-1');

    expect(get(service.callState)).toBe('idle');
  });

  it('a device already in another call does not ring and keeps its call (no busy in a group)', async () => {
    const service = new CallService(fakeMls);
    await callerJoined(service);
    const held = service.currentCallId;
    const state = get(service.callState);
    vi.mocked(fakeMls.sendMessage).mockClear();

    await service.ringFromServer({ ...ring, groupId: 'group-2' }, 'me@example.org', 'device-1');

    expect(service.currentCallId).toBe(held);
    expect(get(service.callState)).toBe(state);
    // A group call never answers busy (WP-C11): the device simply does not ring.
    expect(sentCallFrames()).toHaveLength(0);
  });
});
