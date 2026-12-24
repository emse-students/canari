import {
  Injectable,
  Logger,
  ForbiddenException,
  ServiceUnavailableException,
  Inject,
  BadRequestException,
  GoneException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { callsAllowedFor, GroupMember } from '../entities/group-member.entity';
import { type Group, isSelfConversation } from '../entities/group.entity';
import { devicePresenceKey } from './addressing';
import { cutUserId } from '../utils/log-repeat';
import { PushToken } from '../entities/push-token.entity';
import * as jwt from 'jsonwebtoken';
import * as crypto from 'crypto';
import Redis from 'ioredis';
import { getApps } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { ApnsVoipService } from './apns-voip.service';
import { isBlockedBetween } from '../utils/user-blocks';
import { blocksAmong } from '../utils/user-blocks-among';
import { ReviewCohortBoundaryException, sameSideOfReviewCohort } from '../review-cohort';
import { RefusalCode } from '../utils/refusal-codes';
import { readCallsMode } from '../utils/calls-mode';
import {
  GROUP_CALL_MESH_VERSION,
  GROUP_CALL_SFU_VERSION,
  MESH_SEATS_AUDIO,
  MESH_SEATS_VIDEO,
  parseGroupCallVersion,
  readGroupCallsMode,
} from '../utils/group-calls-mode';
import { readCallRelay, RELAY_SEATS, relayModeOf, type RelayMode } from '../utils/call-relay';
import { missingCloudflareSfuHalves, readCloudflareSfuApp } from '../utils/cloudflare-sfu-app';
import { describeFcmFailure, fcmErrorCode, isTerminalPushTokenError } from '../utils/fcm-errors';
import { countUsageActivity } from '../utils/usage-activity';
import { publishControlFrame } from '../utils/control-frame';
import {
  APNS_VOIP_GONE,
  APNS_VOIP_REFUSED,
  PushDeliveryTally,
  pushFailureCode,
  PUSH_DELIVERY_RECORDER,
} from '../utils/push-delivery-records';
import { ADMITTED_SEAT, callerSeatStanding, refuseAwaitingSeat } from '../utils/group-membership';
import { voipRingPayload } from './call-ring-payload';
import { incomingCallAlertBody, IOS_CALL_RING_SOUND } from './push-payload';
import {
  METER_TIMEOUT_MS,
  TurnMeterUnavailableError,
  TurnUsageMeter,
} from './turn-usage-meter.service';

/** The TURN budget when `CLOUDFLARE_TURN_MONTHLY_BUDGET_GB` is unset, in GB (Cloudflare's free tier is ~1000 GB). */
export const DEFAULT_TURN_BUDGET_GB = 950;

/**
 * The month's TURN budget as configured. `default`: the variable is unset or empty. `configured`:
 * a whole number of GB, `0` INCLUDED - the owner's decision of 2026-10-21: `0` means calls stay
 * open but are STUN only, never relayed. `invalid`: anything else, read as 0 (the closed direction:
 * a value nobody can read must not spend money) and logged at error wherever it is used.
 */
export type TurnBudget =
  | { gb: number; source: 'default' | 'configured' }
  | { gb: 0; source: 'invalid'; raw: string };

/** Reads `CLOUDFLARE_TURN_MONTHLY_BUDGET_GB`; see {@link TurnBudget}. */
export function readTurnBudget(raw: string | undefined): TurnBudget {
  const value = raw?.trim() ?? '';
  if (value === '') return { gb: DEFAULT_TURN_BUDGET_GB, source: 'default' };
  // Digits AND a safe integer: 400 digits pass the pattern and read as Infinity, a budget no
  // reading can reach.
  if (/^\d+$/.test(value) && Number.isSafeInteger(Number(value))) {
    return { gb: Number(value), source: 'configured' };
  }
  return { gb: 0, source: 'invalid', raw: value };
}

/** How often the TURN meter report runs while calls are open: hourly, like the service's others. */
const TURN_METER_REPORT_MS = 60 * 60 * 1000;

/** Delay of the first report after boot, so a redeploy (more often than hourly) still reports. */
const TURN_METER_FIRST_REPORT_MS = 60_000;

/** ICE server entry returned to WebRTC clients. */
export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/**
 * Why `ice-servers` withheld TURN. Typed, and carried in a 200: a direct call needs no relay, so
 * neither reason refuses the call - each only removes the relay leg.
 * - `TURN_BUDGET_REACHED`: the month's metered relay egress reached the budget.
 * - `TURN_METER_UNAVAILABLE`: the meter could not be read, so no budget stands behind a credential.
 */
/**
 * Why TURN was withheld. `TURN_DISABLED` is CONFIGURATION (a budget of 0, or a value read as 0),
 * never a passing state: the client must not word it as "unavailable right now".
 */
export type TurnUnavailableCode =
  | 'TURN_BUDGET_REACHED'
  | 'TURN_METER_UNAVAILABLE'
  | 'TURN_DISABLED';

/** Response shape for `GET /api/calls/ice-servers`. */
export interface IceServersResponse {
  iceServers: IceServerConfig[];
  /** Whether `iceServers` carries a relay; when not, the typed reason. */
  turn: { status: 'available' } | { status: 'unavailable'; code: TurnUnavailableCode };
}

/**
 * Cloudflare's public STUN server: free, no credential, nothing relayed. What `ice-servers` answers
 * when TURN is withheld, so a call between two reachable devices still finds its direct path.
 */
const STUN_ONLY: IceServerConfig[] = [{ urls: 'stun:stun.cloudflare.com:3478' }];

/** Response shape for `POST /api/calls/initiate`. */
export interface InitiateCallResponse {
  /** UUID identifying the WebRTC room in call-service. */
  roomId: string;
  /** Short-lived JWT (5 min) proving this user is allowed to join `roomId`. */
  roomToken: string;
  /**
   * How long the callee may still answer, in milliseconds. The caller stops ringing after it and
   * relays it in the MLS invite, so both ends ring for the window THIS server enforces.
   */
  ringTimeoutMs: number;
  /**
   * The relay of a GROUP call that goes through one (`platform_config.call_relay`): `sfu` -
   * call-service's (WP-GC4), joined with `Join { mode: "sfu" }`, call-service refusing any other
   * mode (the room token signs it); `cloudflare` - Cloudflare Realtime through this service's proxy
   * (WP-GC3, `calls/sfu/*`). Absent: a group call is the mesh, a 1:1 call peer to peer, as before.
   */
  mode?: RelayMode;
}

/** What `room-token` answers: the token, and the mode the room carries its call in (see `initiate`). */
export interface RoomTokenResponse {
  roomToken: string;
  /** The relay of a group call through one; absent otherwise (see {@link InitiateCallResponse.mode}). */
  mode?: RelayMode;
}

/** What the group-call gate decided at `initiate`: the seat cap, and the relay when one carries it. */
interface GroupCallPath {
  maxSeats: number;
  /** The relay that carries the call from the start (interim, until WP-GC5); absent on the mesh. */
  mode?: RelayMode;
}

/**
 * What `initiate` records about a room, read back by `room-token`. It is the only link between a
 * room id and the conversation it was opened in: without it, any member of ANY group could obtain
 * a valid token for a room id they had learnt, signed for their own group.
 */
export interface CallRoomBinding {
  groupId: string;
  /** The user who opened the room: the only one who may open its ring window. */
  callerId: string;
  /**
   * A GROUP call's seat cap (WP-GC2), signed into every room token as `max_seats` so call-service
   * refuses the user past it. Absent on a 1:1 call, whose tokens carry no claim (call-service reads
   * two), exactly as before group calls - so a 1:1 call is unchanged for every client.
   */
  maxSeats?: number;
  /**
   * The relay of a GROUP call through one (WP-GC4 `sfu`, WP-GC3 `cloudflare`), signed into every
   * room token as `mode`: call-service refuses a Join in another mode, and the Cloudflare proxy
   * seats only a token that says `cloudflare`. Absent on the mesh and on a 1:1 call.
   */
  mode?: RelayMode;
  /**
   * A GROUP call's kind, fixed at `initiate` with its seat cap (3 in video, 4 in audio): the ring
   * must announce the same kind, or a 4-seat audio room would ring as a video call and become a
   * 4-person video mesh past the video cap. Present exactly when `maxSeats` is.
   */
  video?: boolean;
}

/**
 * A room token's claims: `max_seats` only for a group call (see {@link CallRoomBinding.maxSeats}),
 * `mode` only for one through the relay (see {@link CallRoomBinding.mode}).
 */
function roomClaims(
  roomId: string,
  userId: string,
  groupId: string,
  binding: Pick<CallRoomBinding, 'maxSeats' | 'mode'>
): Record<string, unknown> {
  const claims: Record<string, unknown> = { room_id: roomId, sub: userId, group_id: groupId };
  if (binding.maxSeats !== undefined) claims.max_seats = binding.maxSeats;
  if (binding.mode !== undefined) claims.mode = binding.mode;
  return claims;
}

/*
 * The ring window lives in its OWN key, `call:room:<id>:answer_by`: epoch ms on THIS server's clock
 * after which no callee is issued a token. Absent until the caller's `POST /calls/ring`, so the
 * window starts when the ringing does, not when the caller began preparing (ICE servers, a first
 * microphone prompt, key derivation, the signalling join all come in between). A key of its own is
 * what makes "opens once" ATOMIC: one `SET NX`, no read-then-write a concurrent ring could race,
 * and the binding is never rewritten, so its TTL is never restarted.
 */

/** Stored in Redis while a user device is actively in a call. */
export interface UserCallPresence {
  deviceId: string;
  callId?: string;
  groupId?: string;
  updatedAt: number;
}

/** The socket frame a device's call-presence change sends its account's sessions (no payload but the device). */
export const SIBLING_CALL_CHANGED_EVENT = 'calls.sibling.changed';

/** Response shape for `GET /api/calls/sibling-status`. */
export interface SiblingCallStatusResponse {
  active: boolean;
  deviceId?: string;
  callId?: string;
  groupId?: string;
  /** When the claim was written (ms): the identity of a call that names no id. */
  since?: number;
}

/** The longest call a room binding outlives: past it the room id names nothing. */
const MAX_CALL_SEC = 4 * 60 * 60;

/**
 * The BACKSTOP lease of a presence claim, never its proof: a claim is believed only while its
 * device's gateway presence key exists (`getSiblingCallStatus`), so a killed app is disbelieved the
 * moment its socket is gone. The lease only bounds a device that stays online but never sent its
 * clear; it equals the longest call, past which the claim names nothing anyway, so it never cuts a
 * live call short and no longer decides correctness.
 */
export const USER_CALL_PRESENCE_BACKSTOP_SEC = MAX_CALL_SEC;

/**
 * THE ring window: how long a callee may answer. The single source - the caller's timer, the
 * callee's timer (via the MLS invite) and the `room-token` refusal all read this one value.
 */
export const CALL_RING_TIMEOUT_SEC = 60;

/**
 * How long a room's binding to its group lives: the ring window plus the longest call. Past it the
 * room id names nothing and `room-token` answers 410.
 */
const CALL_ROOM_BINDING_TTL_SEC = CALL_RING_TIMEOUT_SEC + MAX_CALL_SEC;

function userCallPresenceKey(userId: string): string {
  return `call:user_active:${userId}`;
}

/** The room's binding key; every key of a room (the Cloudflare relay's included) dies with it. */
export function callRoomKey(roomId: string): string {
  return `call:room:${roomId}`;
}

/**
 * The ONE live GROUP room of a conversation: `call:group:<groupId>:live` holds its room id, written
 * when the ring window opens and dying with it. The only way to answer "is a group call ringing
 * here" for a member who joins the group meanwhile ({@link CallsService.onMembersAdmitted}); a
 * second group call opened in the same conversation takes the key over.
 */
function callGroupLiveKey(groupId: string): string {
  return `call:group:${groupId}:live`;
}

/**
 * The users a room's push ring has already gone to, a set dying with the ring window. A member
 * admitted while the call rings is pushed only if this set did not hold them (`SADD` answering 1),
 * so the ring reaches each person once, however often an admission is replayed.
 */
function callRungKey(roomId: string): string {
  return `call:room:${roomId}:rung`;
}

/**
 * The `user:device` pairs told over the realtime path that a room rings for them, a set dying with
 * the ring window: the admission signal is sent once per device, and a replay sends nothing.
 */
function callToldKey(roomId: string): string {
  return `call:room:${roomId}:told`;
}

/**
 * How many early rings of a GROUP room hold its answer window open. A refused ring releases its
 * hold and only the LAST release closes the window, so a refusal can never take down a window a
 * concurrent retry of the same room is relying on.
 */
function callRingHoldsKey(roomId: string): string {
  return `call:room:${roomId}:holds`;
}

/**
 * Opens the window if absent, takes a hold on it, and writes the group's live key AFTER the window
 * (whoever finds the key finds the window), all in one atomic step: no failure can leave a hold
 * without its key, or the reverse.
 */
const HOLD_RING_WINDOW_SCRIPT = `redis.call('set', KEYS[1], ARGV[1], 'PX', ARGV[2], 'NX')
redis.call('incr', KEYS[2])
redis.call('pexpire', KEYS[2], ARGV[2])
redis.call('set', KEYS[3], ARGV[3], 'PX', ARGV[2])
return 1`;

/** Releases a hold; the last one deletes the window, and the live key only while it is still ours. */
const RELEASE_RING_WINDOW_SCRIPT = `local n = redis.call('decr', KEYS[2])
if n > 0 then return n end
redis.call('del', KEYS[1], KEYS[2])
if redis.call('get', KEYS[3]) == ARGV[1] then redis.call('del', KEYS[3]) end
return 0`;

function callAnswerByKey(roomId: string): string {
  return `call:room:${roomId}:answer_by`;
}

/**
 * How long after an answer ON THE NATIVE RING the answering user may still join, past the ring
 * window if need be (the late-answer fix of 2026-12-05). The person answered in time; what follows
 * is theirs to do - the phone's own unlock, opening the app - and the server holds the answer for
 * this bound, never longer: a tap never followed by a join leaves the call missed at the caller's
 * next read of it.
 */
export const CALL_ANSWER_JOIN_SEC = 90;

/**
 * The answers given on the native ring of a room: a hash `userId -> joinBy` (epoch ms), written by
 * `POST mls/push/call-answered` with `HSETNX` (the first tap of a user stands: a repeat never
 * extends it), and dying with the room's binding.
 */
function callAnsweredOnRingKey(roomId: string): string {
  return `call:room:${roomId}:answered_on_ring`;
}

/**
 * Written by `ring-end` for a room it names: the ring is over (answered, cancelled, ended). Read
 * before every APNs VoIP push, because Apple requires each one to raise a CallKit call - a push for
 * a call already over would flash a ring for nothing. Its TTL is the ring window: past it, the
 * answer deadline alone already refuses the push.
 */
function callRingEndedKey(roomId: string): string {
  return `call:room:${roomId}:ring_ended`;
}

/**
 * Why a ring ended, as `ring-end` carries it. `room-empty` (WP-GC7): the sender's hangup left the
 * room of an answered call with nobody in it, AS THE SENDER SEES IT. From the caller it ends every
 * member's ring, as any caller's ring-end does; from a participant it stops only their own devices
 * (see `endRing`): the OTHER members' app rings end with the app's own hangup handling, and their
 * native rings (a closed app) run to `answer_by`.
 */
export type RingEndReason = 'cancelled' | 'answered' | 'ended' | 'room-empty';

/** What `prepareRing` hands the background fan-out. */
interface RingPlan {
  callerId: string;
  groupId: string;
  callId: string;
  hasVideo: boolean;
  calleeIds: string[];
  /** A GROUP call (WP-GC2): its ring reaches only devices whose binary speaks the mesh. */
  group: boolean;
  /**
   * The group-call version a device must have declared to be rung: the mesh's, or the SFU leg's
   * for a call through the relay. 0 for a 1:1 call.
   */
  needsVersion: number;
}

@Injectable()
export class CallsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CallsService.name);
  private turnMeterReportInterval: ReturnType<typeof setInterval> | null = null;
  private turnMeterFirstReport: ReturnType<typeof setTimeout> | null = null;

  constructor(
    @InjectRepository(GroupMember)
    private readonly groupMemberRepo: Repository<GroupMember>,
    @InjectRepository(PushToken)
    private readonly pushTokenRepo: Repository<PushToken>,
    @Inject('REDIS_CLIENT') private readonly redis: Redis,
    private readonly apnsVoip: ApnsVoipService,
    private readonly turnMeter: TurnUsageMeter
  ) {}

  /**
   * THE TURN METER HAS A REPORT, not only per-call error lines. A missing, revoked or mis-scoped
   * analytics token withholds TURN from EVERY call, indefinitely, and the per-call lines appear
   * only when someone calls - so the state is said once an hour, by the same family of hourly
   * reports as the rest of this service (see AppController), and at ERROR when calls are open and
   * the relay is withheld. While calls are `off` it asks nothing and says nothing: the meter is
   * then nobody's concern, and an hourly error about it would be noise.
   *
   * The reading is also what STORES each closed day's total (`TurnUsageMeter`), so a day is kept
   * even when nobody needed a relay that day.
   */
  onModuleInit(): void {
    this.turnMeterFirstReport = setTimeout(() => {
      void this.reportTurnMeter().catch((e) =>
        this.logger.error('[CRON] reportTurnMeter failed', e)
      );
    }, TURN_METER_FIRST_REPORT_MS);
    this.turnMeterReportInterval = setInterval(() => {
      void this.reportTurnMeter().catch((e) =>
        this.logger.error('[CRON] reportTurnMeter failed', e)
      );
    }, TURN_METER_REPORT_MS);
  }

  onModuleDestroy(): void {
    if (this.turnMeterFirstReport) clearTimeout(this.turnMeterFirstReport);
    if (this.turnMeterReportInterval) clearInterval(this.turnMeterReportInterval);
  }

  /** One line on the TURN meter's state. Public so the spec can run one report. */
  async reportTurnMeter(now: Date = new Date()): Promise<void> {
    const mode = await readCallsMode(this.groupMemberRepo.manager, this.logger);
    if (mode === 'off') {
      this.logger.debug('[TURN-METER] calls are off - the meter is not read');
      return;
    }
    const budget = this.turnBudget();
    if (budget.source === 'invalid') {
      this.logger.error(
        `[TURN-METER] CLOUDFLARE_TURN_MONTHLY_BUDGET_GB="${budget.raw}" is not a whole number of GB - read as 0, TURN is withheld from every call`
      );
      return;
    }
    if (budget.gb === 0) {
      this.logger.log(
        `[TURN-METER] the budget is 0 GB (calls_mode=${mode}) - calls are STUN only by configuration, the meter is not read`
      );
      return;
    }
    const budgetGb = budget.gb;
    let usedBytes: number;
    try {
      usedBytes = await this.turnMeter.monthEgressBytes(now);
    } catch (e) {
      if (!(e instanceof TurnMeterUnavailableError)) throw e;
      this.logger.error(
        `[TURN-METER] calls are open (calls_mode=${mode}) and the meter is UNAVAILABLE: ${e.reason} - TURN is withheld from every call until it reads`
      );
      return;
    }
    const usedGb = usedBytes / 1e9;
    const line = `[TURN-METER] ${now.toISOString().slice(0, 7)} (UTC calendar month): ${usedGb.toFixed(2)}/${budgetGb} GB metered egress (${((usedGb / budgetGb) * 100).toFixed(1)}%)`;
    if (usedBytes >= budgetGb * 1e9) {
      this.logger.error(`${line} - BUDGET REACHED, TURN is withheld from every call`);
    } else {
      this.logger.log(`${line} - TURN available`);
    }
  }

  /**
   * THE SERVER'S KILL SWITCH, asked on every request that STARTS or JOINS a call (B12): `initiate`,
   * `ring`, `room-token` and `ice-servers`. Not on `ring-end` or `presence`, which stop or record a
   * call and must keep working while one winds down. Read from the database each time, so a staff
   * member closing calls at `/admin/platform` holds from the next request.
   *
   * What it cannot do: a call already connected is peer to peer, its media never touches this server,
   * so it runs to its end; the switch stops every NEW call, every callee still to answer, and every
   * new TURN credential. The answer is a coded 403 the client words itself (`CALLS_DISABLED`,
   * `CALLS_VIDEO_DISABLED`), never who or why.
   *
   * @param wantsVideo True only for a ring that asks for video - the one request that names it.
   */
  private async assertCallsOpen(scope: string, userId: string, wantsVideo = false): Promise<void> {
    const mode = await readCallsMode(this.groupMemberRepo.manager, this.logger);
    if (mode === 'off') {
      this.logger.log(`[call] ${scope} REFUSED user=${userId}: calls are closed (calls_mode=off)`);
      throw new ForbiddenException({
        code: RefusalCode.CALLS_DISABLED,
        message: 'Calls are not available on this server.',
      });
    }
    if (wantsVideo && mode !== 'audio_video') {
      this.logger.log(
        `[call] ${scope} REFUSED user=${userId}: video asked, calls_mode=${mode} allows audio only`
      );
      throw new ForbiddenException({
        code: RefusalCode.CALLS_VIDEO_DISABLED,
        message: 'Video calls are not available on this server.',
      });
    }
  }

  /**
   * Verifies group membership, generates a UUID room ID, and returns a signed
   * room access token (TTL 5 min). The token must be sent to call-service in the
   * `Join` message to prove the user is authorized for this room.
   *
   * The returned `roomId` is ALSO the `callId` the client uses for the ring fan-out and for
   * every `CallMsg` it sends. That identity is what lets this service's `[call] invite` line
   * and call-service's `[call] session ...` records be read as one story - nothing else joins
   * them, so it must not become two values.
   */
  async initiateCall(
    userId: string,
    groupId: string,
    video = false,
    groupCallVersion?: unknown
  ): Promise<InitiateCallResponse> {
    this.logger.debug(`[calls] initiateCall user=${userId} group=${groupId} video=${video}`);
    // The kind asked for is checked here, not only at the ring: an audio-only server refuses a
    // video call before any room is bound for it.
    await this.assertCallsOpen(`initiate group=${groupId}`, userId, video);

    await this.assertMembership(userId, groupId, 'calls');

    const others = await this.otherMemberIds(groupId, userId);
    // A conversation of more than two members is a GROUP call (WP-GC2): its own switch, a seat cap
    // signed into the token, and a block that drops a member rather than the call.
    const group = others.length >= 2;
    let path: GroupCallPath | undefined;
    if (group) {
      path = await this.assertGroupCallsOpen(
        userId,
        groupId,
        video,
        parseGroupCallVersion(groupCallVersion).version
      );
      this.assertSpeaksTheMesh(userId, groupCallVersion, `initiate group=${groupId}`);
      this.refuseAcrossReviewCohort(userId, others, `initiate group=${groupId}`);
    } else {
      await this.refuseIfBlocked(userId, others, `initiate group=${groupId}`);
    }

    const roomSecret = process.env.CALL_ROOM_SECRET?.trim();
    if (!roomSecret) {
      this.logger.error('[calls] CALL_ROOM_SECRET is not set - cannot issue room tokens');
      throw new ServiceUnavailableException('Call room tokens are not configured on this server');
    }

    const roomId = crypto.randomUUID();
    const maxSeats = path?.maxSeats;
    const mode = path?.mode;
    const roomToken = jwt.sign(
      roomClaims(roomId, userId, groupId, { maxSeats, mode }),
      roomSecret,
      {
        expiresIn: '5m',
        algorithm: 'HS256',
      }
    );

    // Written BEFORE the room id leaves this server, so no callee can ever ask about a room this
    // binding does not yet name.
    // The window is NOT opened here: see `callAnswerByKey` and `ringGroup`.
    await this.redis.set(
      callRoomKey(roomId),
      JSON.stringify(
        (group
          ? { groupId, callerId: userId, maxSeats, video, ...(mode ? { mode } : {}) }
          : { groupId, callerId: userId }) satisfies CallRoomBinding
      ),
      'EX',
      CALL_ROOM_BINDING_TTL_SEC
    );

    // At `log` rather than `debug`: this is the invite half of the call record, and a record
    // that survives only while debug logging is on is a record that is not there when needed.
    this.logger.log(
      `[call] invite room=${roomId} user=${userId} group=${groupId}${group ? ` kind=group seats=${maxSeats} video=${video} path=${mode ?? 'mesh'}` : ''}`
    );
    const response: InitiateCallResponse = {
      roomId,
      roomToken,
      ringTimeoutMs: CALL_RING_TIMEOUT_SEC * 1000,
    };
    if (mode !== undefined) response.mode = mode;
    // One room minted is one call started, for the usage dashboard's daily total
    // (docs/wiki/usage-dashboard.md). Not awaited: the ring never waits on it.
    void countUsageActivity(this.redis, 'calls', this.logger);
    return response;
  }

  /**
   * Issues a room access token for an existing room ID (used by call recipients).
   *
   * Three refusals, each an answer: not a member (403); a room `initiate` never bound to THIS
   * group (403 - knowing a room id must not buy a token signed for another conversation); and a
   * room whose ring window closed, whose ring `ring-end` recorded as over, or whose binding
   * expired (410 - the caller has stopped ringing, so there is nobody to answer).
   */
  async requestRoomToken(
    userId: string,
    groupId: string,
    roomId: string,
    groupCallVersion?: unknown
  ): Promise<RoomTokenResponse> {
    this.logger.debug(`[calls] requestRoomToken user=${userId} group=${groupId} room=${roomId}`);
    await this.assertCallsOpen(`join-token room=${roomId}`, userId);

    await this.assertMembership(userId, groupId, 'calls');

    const roomSecret = process.env.CALL_ROOM_SECRET?.trim();
    if (!roomSecret) {
      this.logger.error('[calls] CALL_ROOM_SECRET is not set - cannot issue room tokens');
      throw new ServiceUnavailableException('Call room tokens are not configured on this server');
    }

    const binding = await this.readRoomBinding(roomId);
    if (!binding) {
      this.logger.warn(`[call] join-token REFUSED room=${roomId} user=${userId}: no such room`);
      throw new GoneException('This call is over');
    }
    if (binding.groupId !== groupId) {
      this.logger.warn(
        `[call] join-token REFUSED room=${roomId} user=${userId}: asked for group=${groupId}, the room is bound to another`
      );
      throw new ForbiddenException('This call does not belong to this conversation');
    }
    await this.refuseJoinOf(
      userId,
      groupId,
      binding,
      groupCallVersion,
      `join-token room=${roomId}`
    );
    const answerByRaw = await this.redis.get(callAnswerByKey(roomId));
    const answerBy = answerByRaw === null ? null : Number(answerByRaw);
    if (answerBy === null || !Number.isFinite(answerBy)) {
      // The caller never reached `ring` (the client rings BEFORE its invite leaves, so no callee
      // can normally see this), or the value is not a number - a defect of this service.
      this.logger.warn(
        `[call] join-token REFUSED room=${roomId} user=${userId}: the ring window never opened (${answerByRaw ?? 'absent'})`
      );
      throw new GoneException('This call is over');
    }
    if (Date.now() > answerBy && binding.maxSeats !== undefined && binding.mode === undefined) {
      // A GROUP call is joined while it lasts, not only while it rings: the window is the ring's,
      // and the room outlives it. What ends the call is a FACT, never this clock: the caller's
      // ring-end, or the relay's statement that the room is empty ({@link onRoomEmptyStated}), both
      // of which mark the ring ended - refused just below. A room that emptied without either (the
      // relay unreachable) is entered ALONE, and the client ends it at once on the relay's own
      // `others: 0` (`endIfAnsweredIntoEmptyRoom`).
      this.logger.log(
        `[call] join-token past the ring window room=${roomId} user=${userId}: a group call, joinable while it lasts`
      );
    } else if (Date.now() > answerBy) {
      // An answer this user gave ON THE RING, in time, holds the call for them past the window
      // (`noteAnswerOnRing`): the tap was the answer, and the unlock that followed is not lateness.
      const joinBy = await this.answeredOnRingUntil(roomId, userId);
      if (joinBy === null || Date.now() > joinBy) {
        const lapsed = joinBy === null ? '' : ', and the answer given on the ring lapsed';
        this.logger.log(
          `[call] join-token REFUSED room=${roomId} user=${userId}: the ring window closed${lapsed}`
        );
        throw new GoneException('This call is over');
      }
      this.logger.log(
        `[call] join-token past the ring window room=${roomId} user=${userId}: answered on the ring, joinable ${joinBy - Date.now()} ms more`
      );
    }
    // The ring ENDED inside its window: the caller cancelled, a device answered, or the call ended
    // (a decline included). Nobody is left to answer, so the window no longer counts. The device
    // that answers asks for its token BEFORE it calls `ring-end answered`, so its own answer never
    // meets this; a sibling of it asking afterwards does, and that call is taken.
    const ringEnded = await this.redis.get(callRingEndedKey(roomId));
    if (ringEnded !== null) {
      this.logger.log(
        `[call] join-token REFUSED room=${roomId} user=${userId}: the ring ended (${ringEnded})`
      );
      throw new GoneException('This call is over');
    }

    const roomToken = jwt.sign(roomClaims(roomId, userId, groupId, binding), roomSecret, {
      expiresIn: '5m',
      algorithm: 'HS256',
    });

    // The answer half: a callee asking for a token is a callee about to join the SFU. Paired
    // with the SFU's own record it separates "never answered" from "answered and never arrived".
    this.logger.log(
      `[call] join-token room=${roomId} user=${userId} group=${groupId}${binding.mode ? ` path=${binding.mode}` : ''}`
    );
    return binding.mode === undefined ? { roomToken } : { roomToken, mode: binding.mode };
  }

  /**
   * THE GROUP CALL THIS MEMBER MAY JOIN RIGHT NOW in `groupId`, or `null`: the app's "join the
   * ongoing call" affordance asks it when a conversation opens. It is the conversation's one live
   * group room ({@link callGroupLiveKey}) whose ring has not ended - the same two facts
   * {@link requestRoomToken} checks - and which this member's join would not be refused
   * ({@link refuseJoinOf}), so the bar is never offered to a call the token would then refuse.
   *
   * It does NOT say who sits in the room: the seats live only in call-service's memory, and the
   * relay's `others` count at the join is the proof (a room that emptied unstated is entered alone
   * and ended at once). So the answer is "joinable", never "occupied".
   */
  async ongoingGroupCall(
    userId: string,
    groupId: string,
    groupCallVersion?: unknown
  ): Promise<{
    ongoing: { callId: string; callerId: string; hasVideo: boolean } | null;
  }> {
    this.logger.debug(`[calls] ongoingGroupCall user=${userId} group=${groupId}`);
    await this.assertMembership(userId, groupId, 'calls');
    const none = { ongoing: null };
    const roomId = await this.redis.get(callGroupLiveKey(groupId));
    if (!roomId) return none;
    const binding = await this.readRoomBinding(roomId);
    // Only the MESH is listed: a relayed room (`sfu`, `cloudflare`) never states its emptiness, so
    // nothing durable would end it and it stays an answer-window call.
    if (
      !binding ||
      binding.groupId !== groupId ||
      binding.maxSeats === undefined ||
      binding.mode !== undefined
    ) {
      return none;
    }
    const [answerBy, ringEnded] = await Promise.all([
      this.redis.get(callAnswerByKey(roomId)),
      this.redis.get(callRingEndedKey(roomId)),
    ]);
    if (answerBy === null || ringEnded !== null) return none;
    try {
      await this.assertCallsOpen(`ongoing call=${roomId}`, userId, binding.video === true);
      await this.refuseJoinOf(userId, groupId, binding, groupCallVersion, `ongoing call=${roomId}`);
    } catch (e) {
      this.logger.log(
        `[call] ongoing call=${roomId} not offered to ${cutUserId(userId)}: ${String(e)}`
      );
      return none;
    }
    return {
      ongoing: { callId: roomId, callerId: binding.callerId, hasVideo: binding.video === true },
    };
  }

  /**
   * THE REFUSALS A JOIN OF `binding` MEETS, in ONE place: `room-token` gives no token past them, and
   * `noteAnswerOnRing` holds no answer past them (a caller would otherwise wait for a join that can
   * only be refused). A GROUP call: the joiner's group-call protocol, the review cohort's boundary
   * with every participant, and the member a block drops; a 1:1 call: a block set while it rang.
   */
  private async refuseJoinOf(
    userId: string,
    groupId: string,
    binding: CallRoomBinding,
    groupCallVersion: unknown,
    scope: string
  ): Promise<void> {
    if (binding.maxSeats !== undefined) {
      this.assertSpeaksTheMesh(
        userId,
        groupCallVersion,
        scope,
        binding.mode !== undefined ? GROUP_CALL_SFU_VERSION : GROUP_CALL_MESH_VERSION
      );
      // The review cohort's boundary, as at `initiate` and `ring`: every participant the joiner
      // would be paired with, the caller included.
      this.refuseAcrossReviewCohort(
        userId,
        [binding.callerId, ...(await this.otherMemberIds(groupId, userId))],
        scope
      );
      // A GROUP call: a member in a block with any other member is DROPPED - never given a token,
      // so never paired with anyone in the mesh, whose legs expose each address (D4).
      await this.refuseDroppedMember(userId, groupId, binding.callerId, scope);
    } else {
      // A block set WHILE the call rang: `initiate` refused every block that already stood, so
      // this is the only one left, and it is answered before a token lets the two be connected.
      await this.refuseIfBlocked(userId, [binding.callerId], scope);
    }
  }

  /**
   * Records an answer given ON THE NATIVE RING of a phone (`POST mls/push/call-answered`, PushSecret:
   * the app may still be killed or locked). The answer reaches the server at the TAP, so a person who
   * answered in time keeps the call while they unlock the phone and the app opens: the room token is
   * then honoured past the ring window ({@link requestRoomToken}) and the caller's ring waits for the
   * join ({@link answeredOnRing}), both bounded by {@link CALL_ANSWER_JOIN_SEC}.
   *
   * Refused like `room-token` ({@link refuseJoinOf}, the same function): not a member (403), a room
   * of another conversation (403), a block, the review cohort, or - for a group call - a device whose
   * REGISTERED group-call protocol (`push_tokens.groupCallVersion`, written by the build at its push
   * registration) cannot join it; plus the caller itself (403), no such room, a closed window or an
   * ended ring (410) - a tap after the window is not an answer.
   *
   * @returns The instant (epoch ms) until which this user may join.
   */
  async noteAnswerOnRing(
    userId: string,
    deviceId: string,
    groupId: string,
    roomId: string
  ): Promise<{ joinBy: number }> {
    await this.assertMembership(userId, groupId, 'calls');
    const binding = await this.readRoomBinding(roomId);
    if (!binding) {
      this.logger.warn(`[call] ring answer REFUSED room=${roomId} user=${userId}: no such room`);
      throw new GoneException('This call is over');
    }
    if (binding.groupId !== groupId) {
      this.logger.warn(
        `[call] ring answer REFUSED room=${roomId} user=${userId}: asked for group=${groupId}, the room is bound to another`
      );
      throw new ForbiddenException('This call does not belong to this conversation');
    }
    if (binding.callerId === userId) {
      // The caller's own devices are rung too (a sibling); an answer there is not a callee's.
      this.logger.warn(
        `[call] ring answer REFUSED room=${roomId} user=${userId}: the caller cannot answer its own call`
      );
      throw new ForbiddenException('The caller cannot answer its own call');
    }
    // Answered as `room-token` answers them: an answer cannot hold a call the token would be refused
    // for. The device's protocol is the one its build registered with its push token - the native
    // ring carries no version of its own.
    const device = await this.pushTokenRepo.findOne({ where: { userId, deviceId } });
    await this.refuseJoinOf(
      userId,
      groupId,
      binding,
      device?.groupCallVersion,
      `ring answer room=${roomId}`
    );
    const answerByRaw = await this.redis.get(callAnswerByKey(roomId));
    const answerBy = answerByRaw === null ? null : Number(answerByRaw);
    if (answerBy === null || !Number.isFinite(answerBy) || Date.now() > answerBy) {
      this.logger.log(
        `[call] ring answer REFUSED room=${roomId} user=${userId}: the ring window is not open (${answerByRaw ?? 'absent'})`
      );
      throw new GoneException('This call is over');
    }
    const ringEnded = await this.redis.get(callRingEndedKey(roomId));
    if (ringEnded !== null) {
      this.logger.log(
        `[call] ring answer REFUSED room=${roomId} user=${userId}: the ring ended (${ringEnded})`
      );
      throw new GoneException('This call is over');
    }
    const remainingMs = await this.redis.pttl(callRoomKey(roomId));
    if (remainingMs <= 0) {
      this.logger.warn(
        `[call] ring answer REFUSED room=${roomId} user=${userId}: the room expired (pttl=${remainingMs})`
      );
      throw new GoneException('This call is over');
    }
    const key = callAnsweredOnRingKey(roomId);
    const joinBy = Date.now() + CALL_ANSWER_JOIN_SEC * 1000;
    // ONE transaction: the field and the expiry land together, so no hash can outlive the binding
    // (a crash between two commands would have left one with no expiry). The expiry is set on every
    // tap to the binding's remaining time, which only shortens: it never outlives the room.
    const replies = await this.redis
      .multi()
      .hsetnx(key, userId, String(joinBy))
      .pexpire(key, remainingMs)
      .exec();
    const written = replies?.[0]?.[1];
    if (replies === null || replies.some(([err]) => err !== null)) {
      this.logger.error(
        `[call] ring answer room=${roomId} user=${userId}: the answer could not be recorded (${replies === null ? 'transaction aborted' : 'a command failed'})`
      );
      throw new ServiceUnavailableException('The answer could not be recorded');
    }
    const standing = written === 1 ? joinBy : await this.answeredOnRingUntil(roomId, userId);
    const again = written === 1 ? '' : ' (again - the first tap stands)';
    this.logger.log(`[call] answered on the ring room=${roomId} user=${userId}${again}`);
    return { joinBy: standing ?? joinBy };
  }

  /** Until when `userId` may join `roomId` on an answer given on the ring, or `null` (none, or unreadable). */
  private async answeredOnRingUntil(roomId: string, userId: string): Promise<number | null> {
    const raw = await this.redis.hget(callAnsweredOnRingKey(roomId), userId);
    if (raw === null) return null;
    const joinBy = Number(raw);
    if (!Number.isFinite(joinBy)) {
      this.logger.error(
        `[call] answered-on-ring entry of room=${roomId} user=${userId} is not a number (${raw}) - read as none`
      );
      return null;
    }
    return joinBy;
  }

  /**
   * What the CALLER asks when its ring window closes with nobody in the room: is a callee still on
   * the way, having answered on the ring? Answers how long the latest such answer may still join
   * (`waitMs`), or `null` - then the call is missed, as before. Only the room's caller may ask.
   */
  async answeredOnRing(
    userId: string,
    groupId: string,
    roomId: string
  ): Promise<{ waitMs: number | null }> {
    await this.assertMembership(userId, groupId, 'calls');
    const binding = await this.readRoomBinding(roomId);
    if (!binding || binding.groupId !== groupId || binding.callerId !== userId) {
      this.logger.warn(
        `[call] answered-on-ring read REFUSED room=${roomId} user=${userId}: not this caller's room`
      );
      throw new ForbiddenException('This call does not belong to this caller');
    }
    const entries = await this.redis.hgetall(callAnsweredOnRingKey(roomId));
    const now = Date.now();
    let latest: number | null = null;
    for (const raw of Object.values(entries ?? {})) {
      const joinBy = Number(raw);
      if (Number.isFinite(joinBy) && joinBy > now && (latest === null || joinBy > latest)) {
        latest = joinBy;
      }
    }
    const waitMs = latest === null ? null : latest - now;
    const said =
      waitMs === null
        ? 'nobody is on the way'
        : `a callee answered on the ring, ${waitMs} ms left to join`;
    this.logger.log(`[call] answered-on-ring read room=${roomId}: ${said}`);
    return { waitMs };
  }

  /**
   * Opens the room's ring window - ONCE, from the room's caller. `SET NX` is the whole of "once":
   * two concurrent rings cannot both write, and a retry cannot extend the window. The window key
   * expires with the binding (its remaining PTTL), never later. Throws the same answers as
   * `room-token` for a room that is not this caller's to ring.
   */
  private async openRingWindow(
    callerId: string,
    groupId: string,
    roomId: string,
    hold = false
  ): Promise<void> {
    const binding = await this.readRoomBinding(roomId);
    if (!binding) {
      this.logger.warn(`[ring] REFUSED call=${roomId} caller=${callerId}: no such room`);
      throw new GoneException('This call is over');
    }
    if (binding.groupId !== groupId || binding.callerId !== callerId) {
      this.logger.warn(
        `[ring] REFUSED call=${roomId} caller=${callerId} group=${groupId}: not this caller's room`
      );
      throw new ForbiddenException('This call does not belong to this caller');
    }
    const remainingMs = await this.redis.pttl(callRoomKey(roomId));
    if (remainingMs <= 0) {
      // Expired between the read and now (or has no TTL, which `initiate` never writes).
      this.logger.warn(
        `[ring] REFUSED call=${roomId} caller=${callerId}: the room expired (pttl=${remainingMs})`
      );
      throw new GoneException('This call is over');
    }
    const deadline = String(Date.now() + CALL_RING_TIMEOUT_SEC * 1000);
    if (hold) {
      // The window and the hold on it are ONE step: a concurrent release either sees the hold
      // (and leaves the window) or ran first (and this opens a fresh one). Never neither.
      await this.redis.eval(
        HOLD_RING_WINDOW_SCRIPT,
        3,
        callAnswerByKey(roomId),
        callRingHoldsKey(roomId),
        callGroupLiveKey(groupId),
        deadline,
        remainingMs,
        roomId
      );
    } else {
      const opened = await this.redis.set(
        callAnswerByKey(roomId),
        deadline,
        'PX',
        remainingMs,
        'NX'
      );
      if (opened !== 'OK') {
        this.logger.warn(`[ring] call=${roomId} rung again - the first window stands`);
      }
    }
    if (!hold && binding.maxSeats !== undefined) {
      // A GROUP room is findable from its conversation while its window lasts: a member admitted
      // meanwhile is rung through it (`onMembersAdmitted`). Written AFTER the window, so whoever
      // finds the key finds the window too. Written for the group calls only.
      await this.redis.set(callGroupLiveKey(groupId), roomId, 'PX', remainingMs);
    }
  }

  /**
   * Opens a GROUP room's answer window, and with it the room's live key ({@link callGroupLiveKey}),
   * BEFORE the roster is read: an admission handled after this finds BOTH the key and the window
   * (`liveRingDeadline`) and rings the newcomer; one handled before it is in the roster read.
   * Only the room's own caller opens it; a 1:1 room and a room that is not this caller's are left
   * to the later `openRingWindow`, which refuses the latter.
   *
   * @returns true when this ring holds the window (a refusal after it must {@link closeGroupRing}).
   */
  private async openGroupRingEarly(
    callerId: string,
    groupId: string,
    roomId: string
  ): Promise<boolean> {
    const binding = await this.readRoomBinding(roomId);
    if (!binding || binding.groupId !== groupId || binding.callerId !== callerId) return false;
    if (binding.maxSeats === undefined) return false;
    this.logger.debug(`[ring] call=${roomId} group=${groupId} holds its window before the roster`);
    await this.openRingWindow(callerId, groupId, roomId, true);
    return true;
  }

  /**
   * Releases the hold of a ring refused after {@link openGroupRingEarly}: the last hold out closes
   * the window and the live key, so a refused call leaves nothing for an admission to ring, while a
   * window another ring of the room still holds stays. Best-effort and logged.
   */
  private async closeGroupRing(groupId: string, roomId: string): Promise<void> {
    try {
      this.logger.warn(
        `[ring] call=${roomId} group=${groupId} refused after its window was held - releasing`
      );
      await this.redis.eval(
        RELEASE_RING_WINDOW_SCRIPT,
        3,
        callAnswerByKey(roomId),
        callRingHoldsKey(roomId),
        callGroupLiveKey(groupId),
        roomId
      );
    } catch (e) {
      this.logger.error(`[ring] call=${roomId} refused ring's window NOT closed: ${String(e)}`);
    }
  }

  /**
   * The binding `initiate` wrote for `roomId`, or `null` when there is none (expired or never) or
   * it is not a binding this version can trust. Validated, never cast: a value is evidence only of
   * the shape it was written in.
   */
  private async readRoomBinding(roomId: string): Promise<CallRoomBinding | null> {
    const raw = await this.redis.get(callRoomKey(roomId));
    if (!raw) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      // Only `initiate` writes this key, so an unparseable value is a defect here, named as one.
      this.logger.error(`[call] room binding for ${roomId} is unreadable: ${String(e)}`);
      return null;
    }
    const value = parsed as Partial<CallRoomBinding> | null;
    if (typeof value?.groupId === 'string' && typeof value.callerId === 'string') {
      if (value.mode !== undefined && value.mode !== 'sfu' && value.mode !== 'cloudflare') {
        this.logger.error(`[call] room binding for ${roomId} names an unknown mode - refused`);
        return null;
      }
      if (value.maxSeats === undefined) return { groupId: value.groupId, callerId: value.callerId };
      if (
        typeof value.maxSeats === 'number' &&
        Number.isInteger(value.maxSeats) &&
        typeof value.video === 'boolean'
      ) {
        const binding: CallRoomBinding = {
          groupId: value.groupId,
          callerId: value.callerId,
          maxSeats: value.maxSeats,
          video: value.video,
        };
        if (value.mode !== undefined) binding.mode = value.mode;
        return binding;
      }
      this.logger.error(
        `[call] room binding for ${roomId} has an unusable seat cap or kind - refused`
      );
      return null;
    }
    if (typeof value?.groupId === 'string') {
      // The lot 1 shape (#1997, no `callerId`): a room opened by the build before this one. Nobody
      // may ring it, so it is refused like an expired room. The gap is ONE deploy wide and dev
      // only (calls are off in production), and closes on its own when those bindings expire.
      this.logger.warn(
        `[call] room binding for ${roomId} predates the ring window (no callerId) - refused`
      );
      return null;
    }
    this.logger.error(`[call] room binding for ${roomId} has no usable shape - refused`);
    return null;
  }

  /**
   * Returns ICE server configuration for an authenticated group member.
   * Requires a valid `callId` so credentials are scoped per call session. 503 when TURN is not
   * configured at all (a deployment defect); STUN only with a typed `turn.code` when the budget is
   * spent or its meter unreadable, so a call that needs no relay still connects.
   */
  async getIceServers(
    userId: string,
    groupId: string,
    callId: string
  ): Promise<IceServersResponse> {
    this.logger.debug(`[ICE] getIceServers user=${userId} group=${groupId} call=${callId}`);
    await this.assertCallsOpen(`ice-servers call=${callId}`, userId);

    await this.assertMembership(userId, groupId, 'ICE');

    // TURN OFF BY CONFIGURATION is decided BEFORE TURN's own configuration is checked: an estate set
    // to a budget of 0 needs no TURN secrets, and must answer STUN only rather than 503.
    const disabled = this.turnDisabled(callId);
    if (disabled) {
      return { iceServers: STUN_ONLY, turn: { status: 'unavailable', code: disabled } };
    }

    const cloudflareToken = process.env.CLOUDFLARE_CALLS_API_TOKEN?.trim();
    const turnKeyId = process.env.CLOUDFLARE_TURN_KEY_ID?.trim();

    if (!cloudflareToken || !turnKeyId) {
      this.logger.error(
        '[ICE] Cloudflare TURN is not configured (CLOUDFLARE_CALLS_API_TOKEN and CLOUDFLARE_TURN_KEY_ID required)'
      );
      throw new ServiceUnavailableException('WebRTC TURN is not configured on this server');
    }

    // No TURN credential is minted once the month's METERED relay egress reaches the budget, or
    // while the meter cannot be read: no relay without a budget behind it (`TurnUsageMeter`, B7).
    //
    // A TYPED DEGRADATION BY DESIGN, NOT A FALLBACK. Withholding TURN is the decision the budget
    // exists to make; refusing the whole request instead would also refuse every DIRECT call, which
    // costs nothing and was never what the budget protects. So the answer is STUN only plus the
    // typed reason (`turn.code`), logged at ERROR per call - the relay leg is gone and every call
    // that needed it will fail to connect, which someone must read.
    const withheld = await this.turnWithheld(callId);
    if (withheld) {
      return { iceServers: STUN_ONLY, turn: { status: 'unavailable', code: withheld } };
    }

    // One credential per request, never shared: a TURN credential is a member's for its TTL, and
    // handing one in flight to an unrelated member would put two people's relay on one username.
    const { iceServers } = await this.fetchCloudflareIceServers(turnKeyId, cloudflareToken);
    return { iceServers, turn: { status: 'available' } };
  }

  /** Why TURN must be withheld for this call, or null when a credential may be minted. */
  /**
   * `TURN_DISABLED` when the budget turns TURN off by configuration (0, or a value read as 0), else
   * null. The meter is not asked: nothing it could say would change the answer.
   */
  private turnDisabled(callId: string): 'TURN_DISABLED' | null {
    const budget = this.turnBudget();
    if (budget.source === 'invalid') {
      // A configuration nobody can read IS a fault: at error, every call, until someone fixes it.
      this.logger.error(
        `[ICE] call=${callId} TURN withheld (TURN_DISABLED): CLOUDFLARE_TURN_MONTHLY_BUDGET_GB="${budget.raw}" is not a whole number of GB - read as 0, STUN only`
      );
      return 'TURN_DISABLED';
    }
    if (budget.gb === 0) {
      // A DECISION, NOT A FAULT: the owner set the budget to 0 to keep calls STUN only. Said per call
      // at `log` (the call's own trail), never at error.
      this.logger.log(
        `[ICE] call=${callId} TURN withheld (TURN_DISABLED): the budget is 0 GB - STUN only by configuration`
      );
      return 'TURN_DISABLED';
    }
    return null;
  }

  private async turnWithheld(callId: string): Promise<TurnUnavailableCode | null> {
    const budget = this.turnBudget();
    let usedBytes: number;
    try {
      usedBytes = await this.turnMeter.monthEgressBytes();
    } catch (e) {
      if (!(e instanceof TurnMeterUnavailableError)) throw e;
      this.logger.error(
        `[ICE] call=${callId} TURN withheld (TURN_METER_UNAVAILABLE): ${e.reason} - STUN only, a call that needs a relay will not connect`
      );
      return 'TURN_METER_UNAVAILABLE';
    }
    if (usedBytes < budget.gb * 1e9) return null;
    this.logger.error(
      `[ICE] call=${callId} TURN withheld (TURN_BUDGET_REACHED): ${(usedBytes / 1e9).toFixed(1)}/${budget.gb} GB metered egress this month - STUN only`
    );
    return 'TURN_BUDGET_REACHED';
  }

  /**
   * Monthly TURN relay budget in decimal GB of metered egress (Cloudflare's free allowance is 1000 GB
   * per account; the default leaves a margin).
   */
  private turnBudget(): TurnBudget {
    return readTurnBudget(process.env.CLOUDFLARE_TURN_MONTHLY_BUDGET_GB);
  }

  /**
   * Records whether this device is currently in an active call (Redis, per user).
   * Used so sibling devices can warn the user on app open. The claim records its device id, which
   * is what `getSiblingCallStatus` checks against the gateway's presence key.
   */
  async reportCallPresence(
    userId: string,
    deviceId: string,
    body: { active: boolean; callId?: string; groupId?: string }
  ): Promise<{ ok: true }> {
    if (!deviceId?.trim()) {
      throw new BadRequestException('deviceId is required');
    }

    const key = userCallPresenceKey(userId);

    if (!body.active) {
      const raw = await this.redis.get(key);
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as UserCallPresence;
          if (parsed.deviceId === deviceId) {
            await this.redis.del(key);
            this.logger.debug(`[calls] cleared presence for user=${userId} device=${deviceId}`);
            await this.tellSiblingsCallChanged(userId, deviceId);
          }
        } catch {
          await this.redis.del(key);
          await this.tellSiblingsCallChanged(userId, deviceId);
        }
      }
      return { ok: true };
    }

    const payload: UserCallPresence = {
      deviceId,
      callId: body.callId,
      groupId: body.groupId,
      updatedAt: Date.now(),
    };
    await this.redis.set(key, JSON.stringify(payload), 'EX', USER_CALL_PRESENCE_BACKSTOP_SEC);
    this.logger.debug(
      `[calls] presence active user=${userId} device=${deviceId} call=${body.callId ?? '?'}`
    );
    await this.tellSiblingsCallChanged(userId, deviceId);
    return { ok: true };
  }

  /**
   * THE "ANOTHER DEVICE IS IN A CALL" NOTICE IS TOLD, NOT RE-ASKED ON EVERY FOCUS (owner web log
   * 1.8.3: 118 `sibling-status` asks in two days, none answering differently): when a device's call
   * presence is set or cleared, every session of the account gets ONE content-free
   * `calls.sibling.changed` frame (`chat:channel_events`, the gateway's account fan-out) naming the
   * reporting device, so its siblings ask `sibling-status` once and the reporter does not ask about
   * itself. Never throws: the presence write is done whatever this does, and a frame not sent is said
   * at WARN (a sibling then learns at its next session start or socket reopen).
   */
  private async tellSiblingsCallChanged(userId: string, deviceId: string): Promise<void> {
    try {
      await this.redis.publish(
        'chat:channel_events',
        JSON.stringify({
          type: SIBLING_CALL_CHANGED_EVENT,
          data: { deviceId },
          userIds: [userId],
          timestamp: new Date().toISOString(),
        })
      );
      this.logger.debug(`[calls] told the sessions of user=${userId}: device=${deviceId} changed`);
    } catch (e) {
      this.logger.warn(
        `[calls] sibling-call frame NOT sent for user=${userId}: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  /**
   * Returns whether another device of the same user is currently in a call.
   *
   * A presence is a CLAIM about a call, believed only while the call it names still has its room
   * binding (`callRoomKey`): a presence naming no call, or a call whose room is gone, is not a call
   * in progress, and its key is deleted here instead of waiting for its own lease. It is also
   * believed only while the CLAIMANT device is online (`user:online:<user>:<device>`, written and
   * removed by chat-gateway with the device's sockets): a killed app loses its socket, so its claim
   * is disbelieved deterministically, with no clock of ours.
   */
  async getSiblingCallStatus(userId: string, deviceId: string): Promise<SiblingCallStatusResponse> {
    if (!deviceId?.trim()) {
      throw new BadRequestException('deviceId is required');
    }

    const key = userCallPresenceKey(userId);
    const raw = await this.redis.get(key);
    if (!raw) return { active: false };

    try {
      const parsed = JSON.parse(raw) as UserCallPresence;
      if (!parsed.deviceId || parsed.deviceId === deviceId) {
        return { active: false };
      }
      const online = await this.redis.exists(devicePresenceKey(userId, parsed.deviceId));
      if (!online) {
        // The expected proof path (a killed app, or a chat socket gap), not a fault. The claim is
        // KEPT: the claimant may be back online (reconnect, background call) before its call ends,
        // and the backstop lease already bounds the key.
        this.logger.debug(
          `[calls] presence user=${userId} device=${parsed.deviceId} claims call=${parsed.callId ?? '?'} but the device is offline - not believed, claim kept`
        );
        return { active: false };
      }
      const bound = parsed.callId ? await this.readRoomBinding(parsed.callId) : null;
      if (!bound) {
        this.logger.warn(
          `[calls] presence user=${userId} device=${parsed.deviceId} names call=${parsed.callId ?? '?'} with no live room binding - stale, cleared`
        );
        await this.redis.del(key);
        return { active: false };
      }
      return {
        active: true,
        deviceId: parsed.deviceId,
        callId: parsed.callId,
        groupId: parsed.groupId,
        since: parsed.updatedAt,
      };
    } catch {
      return { active: false };
    }
  }

  /** Calls Cloudflare Realtime TURN API to generate short-lived credentials. */
  private async fetchCloudflareIceServers(
    turnKeyId: string,
    apiToken: string
  ): Promise<{ iceServers: IceServerConfig[] }> {
    const ttl = parseInt(process.env.CLOUDFLARE_TURN_TTL_SECONDS || '7200', 10);
    const url = `https://rtc.live.cloudflare.com/v1/turn/keys/${turnKeyId}/credentials/generate-ice-servers`;

    this.logger.debug(`[ICE] Requesting Cloudflare TURN credentials (ttl=${ttl})`);

    let data: { iceServers?: IceServerConfig[] };
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl }),
        // Bounded like the meter's: a Cloudflare that never answers must not hold every call
        // setup open. The signal covers the body read as well.
        signal: AbortSignal.timeout(METER_TIMEOUT_MS),
      });
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        this.logger.error(
          `[ICE] Cloudflare TURN API error status=${response.status} body=${body.slice(0, 200)}`
        );
        throw new ServiceUnavailableException('Failed to generate TURN credentials');
      }
      data = (await response.json()) as { iceServers?: IceServerConfig[] };
    } catch (e) {
      if (e instanceof ServiceUnavailableException) throw e;
      const timedOut = e instanceof Error && e.name === 'TimeoutError';
      this.logger.error(
        `[ICE] Cloudflare TURN API ${timedOut ? `gave no answer within ${METER_TIMEOUT_MS} ms` : `unreachable: ${String(e)}`}`
      );
      throw new ServiceUnavailableException('Failed to generate TURN credentials');
    }
    const iceServers = this.filterIceServers(data.iceServers ?? []);

    if (iceServers.length === 0) {
      this.logger.error('[ICE] Cloudflare returned no usable ICE servers');
      throw new ServiceUnavailableException('No ICE servers available');
    }

    this.logger.debug(`[ICE] Cloudflare returned ${iceServers.length} ICE server(s)`);
    return { iceServers };
  }

  // --- Incoming-call ring fan-out (WP-XP-5 priority notifications) ----------
  //
  // The server cannot read MLS ciphertexts, so it cannot tell a call invite from a
  // regular message. The CALLER's client therefore triggers the ring explicitly with a
  // minimal cleartext payload of IDS ONLY (callId/groupId/callerId/hasVideo - never a name,
  // decision 6: each phone names the caller from its own copy). The MLS
  // CallMsg protos themselves are sent silent; visible ringing on killed devices comes
  // exclusively from this fan-out.

  /**
   * Rings every OTHER member of the group about an incoming call:
   *  - Android tokens -> high-priority FCM data push `type=call_ring` (native CallStyle
   *    notification, instant - no MLS decrypt on the ring path).
   *  - iOS tokens WITH a voipToken -> direct APNs VoIP push (CallKit full-screen ring), ids only,
   *    and only while the ring is live (`liveRingDeadline`).
   *  - iOS tokens WITHOUT a voipToken (pre-WP-XP-5 builds) -> regular FCM alert push so
   *    the callee at least sees a banner.
   * Best-effort per device; failures never abort the fan-out.
   */
  async ringGroup(
    callerId: string,
    groupId: string,
    callId: string,
    hasVideo: boolean
  ): Promise<void> {
    const plan = await this.prepareRing(callerId, groupId, callId, hasVideo);
    if (!plan) return;
    // The caller is answered BEFORE the fan-out, and with a body that says nothing about it: how
    // long the pushes take, and how many went out, would otherwise tell the caller whether a callee
    // refused calls (the refused path skips every push). A failure is logged, never thrown at a
    // caller who has already been answered.
    void this.fanOutRing(plan).catch((e: unknown) =>
      this.logger.error(`[ring] call=${callId} group=${groupId} fan-out failed`, e as Error)
    );
  }

  /**
   * The part of a ring the caller must wait for: it may refuse (not a member, a block), and it
   * opens the answer window. Resolves null when there is nobody to ring.
   */
  private async prepareRing(
    callerId: string,
    groupId: string,
    callId: string,
    hasVideo: boolean
  ): Promise<RingPlan | null> {
    this.logger.debug(`[ring] ringGroup caller=${callerId} group=${groupId} call=${callId}`);
    await this.assertCallsOpen(`ring call=${callId}`, callerId, hasVideo);
    await this.assertMembership(callerId, groupId, 'ring');
    // A GROUP room opens its window and becomes findable BEFORE the roster is read, so no admission
    // falls between the read and the window; a refusal after that closes it again.
    const held = await this.openGroupRingEarly(callerId, groupId, callId);
    try {
      return await this.planRing(callerId, groupId, callId, hasVideo, held);
    } catch (e) {
      // Only this ring's own hold is released: a retry refused here leaves the window (and the
      // live key) standing while the first ring of the same room still holds it.
      if (held) await this.closeGroupRing(groupId, callId);
      throw e;
    }
  }

  /** The roster, block and kind checks of a ring, and its plan; see {@link prepareRing}. */
  private async planRing(
    callerId: string,
    groupId: string,
    callId: string,
    hasVideo: boolean,
    windowOpen: boolean
  ): Promise<RingPlan | null> {
    const others = await this.otherMemberIds(groupId, callerId);
    let calleeIds = others;
    // A GROUP call is what `initiate` bound as one (a seat cap), never a member count read again
    // here: the room's kind was decided once. A missing binding is refused by `openRingWindow`.
    const bound = await this.readRoomBinding(callId);
    const group = bound?.maxSeats !== undefined;
    if (group && bound?.video !== hasVideo) {
      // The seat cap was chosen from the kind at `initiate`: a different kind here would carry a
      // video call in an audio room's seats. Refused before any window opens or anyone is rung.
      this.logger.warn(
        `[ring] REFUSED call=${callId} caller=${callerId}: rung as ${hasVideo ? 'video' : 'audio'}, opened as ${bound?.video ? 'video' : 'audio'}`
      );
      throw new ForbiddenException('This call was opened as another kind of call');
    }
    if (group) {
      // A group call: one block drops that member - not rung - and never refuses the call (WP-C11's
      // decision, 2026-11-13, docs/wiki/frontend/modules/calls-group-mesh.md#the-server-half-switch-group_calls_mode).
      this.refuseAcrossReviewCohort(callerId, others, `ring call=${callId}`);
      const dropped = await this.membersDroppedByBlocks([callerId, ...others], callerId);
      calleeIds = others.filter((id) => !dropped.has(id));
      if (dropped.size > 0) {
        this.logger.log(
          `[ring] call=${callId} group=${groupId} not rung: ${dropped.size} member(s) in a block with another member`
        );
      }
    } else {
      // Re-checked here and not only at `initiate`: between the two the caller's client waits on
      // the first microphone prompt with no limit, so a block set meanwhile must still stop the
      // ring. A refused ring already ends the call on the client. Before the window opens, so a
      // refused call leaves no answer window behind.
      await this.refuseIfBlocked(callerId, calleeIds, `ring call=${callId}`);
    }
    // BEFORE the fan-out: the window must not depend on how long FCM and APNs take to answer.
    if (!windowOpen) await this.openRingWindow(callerId, groupId, callId);

    if (calleeIds.length === 0) {
      this.logger.warn(`[ring] call=${callId} group=${groupId} has no other member to ring`);
      return null;
    }
    const needsVersion = !group
      ? 0
      : bound?.mode !== undefined
        ? GROUP_CALL_SFU_VERSION
        : GROUP_CALL_MESH_VERSION;
    return { callerId, groupId, callId, hasVideo, calleeIds, group, needsVersion };
  }

  /** The push fan-out of a ring; resolves with how many devices were handed the ring. */
  private async fanOutRing(plan: RingPlan): Promise<{ rang: number }> {
    const { callerId, groupId, callId, hasVideo, calleeIds, group, needsVersion } = plan;
    const ringable = await this.membersWhoTakeCalls(groupId, callId, calleeIds);
    if (ringable.length === 0) {
      this.logger.log(`[ring] call=${callId} group=${groupId} rang=0 - nobody may be rung`);
      return { rang: 0 };
    }

    if (group) await this.recordRung(callId, ringable);
    const registered = await this.pushTokenRepo.find({ where: { userId: In(ringable) } });
    // A GROUP call rings only binaries that speak the mesh: an older one would ring, then join as
    // a 1:1 call and break the others' legs - never offered (WP-GC2). Its member is not told.
    const tokens = group
      ? registered.filter((pt) => (pt.groupCallVersion ?? 0) >= needsVersion)
      : registered;
    if (tokens.length < registered.length) {
      this.logger.log(
        `[ring] call=${callId} group=${groupId} kind=group skipped=${registered.length - tokens.length} device(s) whose build predates group calls (needs groupCallVersion>=${needsVersion})`
      );
    }
    // Checked once per fan-out rather than once per device: without Firebase every FCM ring is
    // skipped, and `rang=0/N` on its own reads as "nobody was reachable" when the truth is that
    // this server never asked anyone. iOS VoIP goes straight to APNs and is unaffected.
    const fcmReady = this.firebaseReady('ring');
    // A device holds a voipToken only when its binary carries the native ring (the TS bridge sends
    // one under CALLS_NATIVE_RING_COMPILED and clears it otherwise): that token IS the device's
    // statement that it reports every VoIP push to CallKit. Without the APNs key such a device is
    // not rung at all - an FCM alert in its place would be a second path hiding the missing key.
    const voipReady =
      tokens.some((pt) => pt.platform === 'ios' && pt.voipToken) && this.apnsVoipReady();

    // IDS ONLY, ON EVERY PLATFORM (decision 6; WP-C5 with the native ring, 2026-10-30): the payload
    // is cleartext to FCM and to APNs, and both rings name the caller from the PHONE'S own copy of
    // names. The names this used to carry are gone, not moved.
    const dataFields: Record<string, string> = {
      type: 'call_ring',
      groupId,
      callId,
      callerId,
      hasVideo: hasVideo ? 'true' : 'false',
    };

    let rang = 0;
    const delivery = new PushDeliveryTally('ring');
    try {
      for (const pt of tokens) {
        const delivered =
          pt.platform === 'ios' && pt.voipToken
            ? voipReady &&
              (await this.ringIosVoip(pt, { groupId, callId, callerId, hasVideo }, delivery))
            : fcmReady && (await this.ringViaFcm(pt, dataFields, delivery));
        if (delivered) rang++;
      }
    } finally {
      this.recordDeliveries(delivery, `ring-${callId.slice(0, 8)}`);
    }
    this.logger.log(`[ring] call=${callId} group=${groupId} rang=${rang}/${tokens.length} devices`);
    return { rang };
  }

  /**
   * Adds `members` to the set `key` and gives the set its expiry in ONE transaction, so no set can
   * outlive the room (a failure between two commands would leave one with no TTL).
   *
   * @returns The members that were NEW to the set, in order; throws when the transaction failed.
   */
  private async addToLedger(key: string, members: string[], ttlMs: number): Promise<string[]> {
    const tx = this.redis.multi();
    for (const m of members) tx.sadd(key, m);
    tx.pexpire(key, ttlMs);
    const replies = await tx.exec();
    if (replies === null || replies.some(([err]) => err !== null)) {
      throw new Error(replies === null ? 'transaction aborted' : 'a command failed');
    }
    return members.filter((_, i) => replies[i]?.[1] === 1);
  }

  /**
   * Records `userIds` as rung for `callId` ({@link callRungKey}), so a later admission does not push
   * them a second time. GROUP rooms only (the only ones an admission rings). Best-effort and
   * logged: a failed write costs at worst one repeated push, which the device's own call-id dedupe
   * absorbs.
   */
  private async recordRung(callId: string, userIds: string[]): Promise<void> {
    try {
      const ttl = await this.redis.pttl(callAnswerByKey(callId));
      if (ttl <= 0) {
        this.logger.warn(
          `[ring] call=${callId} rung ledger NOT written: no answer window (pttl=${ttl})`
        );
        return;
      }
      await this.addToLedger(callRungKey(callId), userIds, ttl);
    } catch (e) {
      this.logger.error(`[ring] call=${callId} rung ledger NOT written: ${String(e)}`);
    }
  }

  /**
   * A MEMBER ADMITTED WHILE A GROUP CALL RINGS LEARNS OF IT, from the admission itself. The
   * accepted commit that admitted `admitted` calls this (never a poll). The MLS `group_call` invite
   * a dialling member sealed at the epoch before the admission cannot be read by a device whose leaf
   * starts after it, so the server says what it knows: this call rings here, join it. The signal
   * names ids and flags only (no MLS content, no key), and is sent to a device at most once
   * ({@link callToldKey}); the push goes to a person at most once ({@link callRungKey}).
   *
   * Nothing happens when no group call rings in the group (no live room, ring ended, window closed),
   * when calls are closed, or for the caller, a member in a block with another member, and a member
   * who refused calls here. Never thrown at the commit: the caller logs a rejection.
   *
   * @param committer The member whose commit admitted them, never rung (they are in the call or not
   *   by their own doing).
   */
  async onMembersAdmitted(
    groupId: string,
    admitted: ReadonlyArray<{ userId: string; deviceId: string }>,
    committer: string
  ): Promise<void> {
    this.logger.debug(
      `[ring] admission group=${groupId} devices=${admitted.length} - is a group call ringing?`
    );
    const roomId = await this.redis.get(callGroupLiveKey(groupId));
    if (!roomId) {
      this.logger.debug(`[ring] admission group=${groupId}: no group call is live - nobody rung`);
      return;
    }
    const binding = await this.readRoomBinding(roomId);
    if (!binding || binding.groupId !== groupId || binding.maxSeats === undefined) {
      this.logger.warn(
        `[ring] admission group=${groupId}: live room ${roomId} is not a group room of it - nobody rung`
      );
      return;
    }
    const deadline = await this.liveRingDeadline(roomId);
    if (deadline === null) return;
    try {
      await this.assertCallsOpen(
        `admission ring call=${roomId}`,
        binding.callerId,
        binding.video === true
      );
    } catch (e) {
      this.logger.log(
        `[ring] admission call=${roomId}: calls are closed - nobody rung (${String(e)})`
      );
      return;
    }

    const callerId = binding.callerId;
    const newcomers = [...new Set(admitted.map((a) => a.userId))].filter(
      (id) => id !== callerId && id !== committer
    );
    const members = await this.admittedMemberIds(groupId);
    const dropped = await this.membersDroppedByBlocks(
      [callerId, ...members.filter((id) => id !== callerId)],
      callerId
    );
    const candidates = newcomers.filter(
      (id) => !dropped.has(id) && sameSideOfReviewCohort(callerId, id)
    );
    const ringable = await this.membersWhoTakeCalls(groupId, roomId, candidates);
    if (ringable.length === 0) {
      this.logger.log(`[ring] admission call=${roomId} group=${groupId}: nobody to ring`);
      return;
    }

    const ttl = Math.max(deadline - Date.now(), 1);
    const devices = admitted.filter((a) => ringable.includes(a.userId));
    let told = 0;
    for (const d of devices) {
      const who = `${d.userId}:${d.deviceId}`;
      let first: string[];
      try {
        first = await this.addToLedger(callToldKey(roomId), [who], ttl);
      } catch (e) {
        this.logger.error(
          `[ring] admission call=${roomId}: told ledger NOT written for ${cutUserId(d.userId)}, not signalled: ${String(e)}`
        );
        continue;
      }
      if (first.length === 0) {
        this.logger.log(
          `[ring] admission call=${roomId}: ${cutUserId(d.userId)} was already told - not again`
        );
        continue;
      }
      const receivers = await this.signalAdmittedDevice(roomId, groupId, binding, d, ttl);
      if (receivers > 0) {
        told++;
        continue;
      }
      // Nobody received it: the device is NOT told, so a replay of the admission may try again.
      await this.redis
        .srem(callToldKey(roomId), who)
        .catch((e: unknown) =>
          this.logger.error(`[ring] admission call=${roomId}: told mark NOT released: ${String(e)}`)
        );
    }

    let claimed: string[] = [];
    try {
      claimed = await this.addToLedger(callRungKey(roomId), ringable, ttl);
    } catch (e) {
      // Unknown whether any was claimed: push none from here (the signal above reached the
      // devices that are connected); the original ring's push is the other path.
      this.logger.error(
        `[ring] admission call=${roomId}: rung ledger NOT written, no push from the admission: ${String(e)}`
      );
    }
    if (claimed.length === 0) {
      this.logger.log(
        `[ring] admission call=${roomId} group=${groupId}: every admitted member was already pushed - signalled=${told}/${devices.length}`
      );
      return;
    }
    const { rang } = await this.fanOutRing({
      callerId,
      groupId,
      callId: roomId,
      hasVideo: binding.video === true,
      calleeIds: claimed,
      group: true,
      needsVersion: binding.mode !== undefined ? GROUP_CALL_SFU_VERSION : GROUP_CALL_MESH_VERSION,
    });
    this.logger.log(
      `[ring] admission call=${roomId} group=${groupId}: signalled=${told}/${devices.length} pushed=${rang} to ${claimed.length} member(s)`
    );
  }

  /**
   * Tells ONE admitted device, over the realtime control path, that the call rings for it. Ids and
   * flags only. A device with no live connection gets nothing here and a WARN: its push (when it
   * has one) is the other path, and there is no third.
   *
   * @returns How many gateway subscribers received the frame; 0 when the publish failed.
   */
  private async signalAdmittedDevice(
    callId: string,
    groupId: string,
    binding: CallRoomBinding,
    device: { userId: string; deviceId: string },
    ringTimeoutMs: number
  ): Promise<number> {
    try {
      const receivers = await publishControlFrame(this.redis, device.userId, device.deviceId, {
        type: 'call_ring',
        groupId,
        callId,
        callerId: binding.callerId,
        hasVideo: binding.video === true,
        ringTimeoutMs,
      });
      if (receivers === 0) {
        this.logger.warn(
          `[ring] admission call=${callId}: no gateway holds ${cutUserId(device.userId)} - the signal reached nobody`
        );
      }
      return receivers;
    } catch (e) {
      this.logger.error(
        `[ring] admission call=${callId}: signal to ${cutUserId(device.userId)} FAILED: ${String(e)}`
      );
      return 0;
    }
  }

  /**
   * Stops the ring on every member device (caller cancelled, someone answered, or the
   * call ended). Sent to ALL members including the sender's own user so sibling devices
   * stop ringing too; the device that is already in the call ignores its own callId.
   *
   * On a GROUP call only the caller's ring-end reaches everyone, `room-empty` (WP-GC7) included.
   * A participant's `room-empty` stops only their own devices and marks nothing: it is the
   * sender's view of a mesh, not a fact about the room (a member whose links all failed sees nobody
   * in a live call), and the app has no control to join an ongoing call, so a member whose ring it
   * stopped would miss that call. The others' rings end with the answer window (`answer_by`).
   */
  async endRing(
    userId: string,
    groupId: string,
    callId: string,
    reason: RingEndReason
  ): Promise<{ notified: number }> {
    this.logger.debug(
      `[ring] endRing user=${userId} group=${groupId} call=${callId} reason=${reason}`
    );
    await this.assertMembership(userId, groupId, 'ring-end');
    const binding = await this.readRoomBinding(callId);
    // A ring-end for a room this service cannot read as THIS conversation's (expired, never bound,
    // or another group's) tells it nothing about the other members: it stops only the sender's
    // devices, and says so - never everyone's on a guess.
    const unbound = binding === null || binding.groupId !== groupId;
    if (unbound) {
      this.logger.warn(
        `[ring] ring-end call=${callId} reason=${reason} user=${userId} names no room of group=${groupId} - their own devices only`
      );
    }
    // A GROUP call rings everyone at once: one member answering or declining stops THEIR devices
    // only, and the others go on ringing. Only the caller's ring-end is the ring's end for all.
    // `room-empty` (WP-GC7) included: this service holds no fact about who is in the room (the
    // seats live in call-service's memory), so a participant's word cannot end anyone else's ring.
    const ownOnly = unbound || (binding.maxSeats !== undefined && binding.callerId !== userId);
    if (!ownOnly) {
      // The mark spares a late VoIP push; the ring-end pushes below stop rings ALREADY showing, so
      // a Redis failure here is logged and never keeps them from leaving.
      await this.markRingEnded(groupId, callId, reason).catch((e: unknown) =>
        this.logger.error(`[ring-end] call=${callId} could not be marked ended`, e as Error)
      );
    } else if (!unbound) {
      this.logger.log(
        `[ring] ring-end call=${callId} reason=${reason} by a member of a group call - their own devices only`
      );
    }

    const members = ownOnly
      ? [{ userId }]
      : await this.groupMemberRepo.find({
          where: { groupId, ...ADMITTED_SEAT },
          select: { userId: true },
        });
    const memberIds = [...new Set(members.map((m) => m.userId))];
    if (memberIds.length === 0) return { notified: 0 };
    return this.pushRingEnd(memberIds, callId, reason, false);
  }

  /**
   * THE RELAY SAYS A GROUP ROOM IS EMPTY: call-service's last `Leave` (or the expiry of its last
   * away seat) is the one fact about who sits in a room, so it is the authority a participant's
   * word is not (see {@link endRing}). Ends the ring of EVERY admitted member - the push that
   * stops CallKit and the Android full-screen ring, and a realtime `call_ring_end` frame that stops
   * the in-app overlay of a device holding the socket - and marks the ring ended, so no later VoIP
   * push or room token reopens a call that is over. Two last participants hanging up together each
   * read the other as seated and neither says `roomEmpty`; this is what ends those rings.
   *
   * IDEMPOTENT, from durable state: the mark is written `NX`, so a caller's own ring-end that came
   * first (or a replay of this statement) finds it set and fans out nothing a second time. A room
   * that is no group call of this server (a 1:1, an expired or unknown binding) is left alone and
   * said so: only a group room binding is evidence of a ring to end.
   *
   * @returns `notified` devices pushed, or `null` when nothing was ended (and why is logged).
   */
  async onRoomEmptyStated(callId: string): Promise<{ notified: number | null }> {
    this.logger.debug(`[ring] relay states room=${callId} empty`);
    const binding = await this.readRoomBinding(callId);
    if (binding === null || binding.maxSeats === undefined) {
      this.logger.log(
        `[ring] room-empty stated for room=${callId}: ${binding === null ? 'no binding (expired or never bound)' : 'a 1:1 room'} - nothing to end`
      );
      return { notified: null };
    }
    const marked = await this.writeEndedMark(callId, 'room-empty', true);
    if (marked !== 'OK') {
      this.logger.log(
        `[ring] room-empty stated for room=${callId}: ${marked === 'no-binding' ? 'the binding is gone' : 'the ring had already ended'} - nothing more to end`
      );
      return { notified: null };
    }
    const memberIds = await this.admittedMemberIds(binding.groupId);
    if (memberIds.length === 0) return { notified: 0 };
    this.logger.log(
      `[ring] room-empty stated for room=${callId} group=${binding.groupId}: ending every member's ring`
    );
    return this.pushRingEnd(memberIds, callId, 'room-empty', true);
  }

  /**
   * Sends the `call_ring_end` data push to every device of `memberIds` and, when `realtime`, the
   * same fact over the realtime control path to each device that holds a token (the push alone
   * does not reach an in-app overlay). The two are independent: a failed publish is logged and never
   * keeps the push from leaving, and the reverse.
   */
  private async pushRingEnd(
    memberIds: string[],
    callId: string,
    reason: RingEndReason,
    realtime: boolean
  ): Promise<{ notified: number }> {
    // Before the loop, not inside it: the guard used to `break` mid-fan-out, which stopped the
    // remaining devices AND reported a count that looked like a partial delivery.
    if (!this.firebaseReady('ring-end')) return { notified: 0 };
    const tokens = await this.pushTokenRepo.find({ where: { userId: In(memberIds) } });

    // No `groupId` (content-free push WP-W6, owner decision N2 of 2026-11-04): Google and Apple
    // would read which conversation a call was in. Every receiver ever shipped finds the ring by
    // `callId` alone (Android `cancelIncomingCallNotification`, iOS `CanariEndCallKitCall` and the
    // `canariCallId` alert sweep), so nothing a device does changes.
    const dataFields: Record<string, string> = {
      type: 'call_ring_end',
      callId,
      reason,
    };

    let notified = 0;
    const delivery = new PushDeliveryTally('ring_end');
    try {
      for (const pt of tokens) {
        // Ring-end is a pure state signal: background/data push on both platforms. An iOS
        // device ringing via CallKit was just launched by the VoIP push, so its running
        // process receives this and reports the call ended; a missed delivery is covered
        // by the local 60s ring timeout on every platform.
        try {
          delivery.attempted(pt);
          await getMessaging().send({
            token: pt.token,
            data: dataFields,
            android: { priority: 'high', ttl: 60_000 },
            apns: {
              payload: { aps: { 'content-available': 1 }, ...dataFields },
              headers: { 'apns-push-type': 'background', 'apns-priority': '5' },
            },
          });
          delivery.accepted(pt);
          notified++;
        } catch (e) {
          await this.dropTokenIfGone(pt, e, 'ring-end', delivery);
        }
        if (realtime) await this.signalRingEnd(callId, reason, pt);
      }
    } finally {
      this.recordDeliveries(delivery, `ring-end-${callId.slice(0, 8)}`);
    }
    this.logger.log(`[ring] ring-end call=${callId} notified=${notified}/${tokens.length}`);
    return { notified };
  }

  /**
   * Tells ONE device, over the realtime control path, that the ring of `callId` is over (ids and a
   * reason only). A device with no live connection gets nothing here: its push is the other path.
   * Never throws - a failed publish is an error line naming the call.
   */
  private async signalRingEnd(
    callId: string,
    reason: RingEndReason,
    device: { userId: string; deviceId: string }
  ): Promise<void> {
    try {
      await publishControlFrame(this.redis, device.userId, device.deviceId, {
        type: 'call_ring_end',
        callId,
        reason,
      });
    } catch (e) {
      this.logger.error(
        `[ring] ring-end call=${callId}: realtime frame to ${cutUserId(device.userId)} FAILED: ${String(e)}`
      );
    }
  }

  /**
   * Hands a ring's record to the process's one writer, {@link PUSH_DELIVERY_RECORDER}, without waiting
   * for the database (migration 054): the rings it counts already left. Called from a `finally`, so a
   * token prune that throws does not lose the fan-out.
   */
  private recordDeliveries(tally: PushDeliveryTally, traceId: string): void {
    PUSH_DELIVERY_RECORDER.record(this.pushTokenRepo.manager, tally, traceId);
  }

  /**
   * Whether Firebase Admin is initialised, named when it is not. Every FCM ring depends on it,
   * so its absence is the single cause that reaches nobody at all - and it is invisible in the
   * `rang=N/M` summary, which counts devices rather than reasons.
   */
  private firebaseReady(scope: string): boolean {
    if (getApps().length > 0) return true;
    this.logger.error(`[${scope}] Firebase Admin is not initialised - no device can be reached`);
    return false;
  }

  /**
   * Every OTHER user holding an ADMITTED membership row in `groupId` (rows are per device, so
   * deduped): a seat awaiting a member's admission is rung by nobody ({@link ADMITTED_SEAT}).
   */
  private async otherMemberIds(groupId: string, userId: string): Promise<string[]> {
    return (await this.admittedMemberIds(groupId)).filter((id) => id !== userId);
  }

  /** Every user holding an ADMITTED membership row in `groupId`, once each (rows are per device). */
  private async admittedMemberIds(groupId: string): Promise<string[]> {
    const members = await this.groupMemberRepo.find({
      where: { groupId, ...ADMITTED_SEAT },
      select: { userId: true },
    });
    return [...new Set(members.map((m) => m.userId))];
  }

  /**
   * A CALL IS NEVER PLACED ACROSS A BLOCK, in either direction (WP-C7, the guideline 1.2 shot of the
   * App Review video: calling somebody who blocked you must not ring). A block leaves an existing
   * conversation readable (`docs/wiki/moderation-and-blocking.md`), but a ring is a new intrusion
   * on a person who asked for none, so it is refused here - where every call starts - rather than
   * filtered at the fan-out: refused at `initiate`, the caller never sends the MLS invite either,
   * so no device rings, in-app or native. The answer is the same `USER_BLOCKED` code the other
   * block refusals carry, and the same neutral sentence: never who blocked whom.
   *
   * A 1:1 call only: ANY block between the two refuses. A group call drops the member instead
   * ({@link membersDroppedByBlocks}).
   */
  private async refuseIfBlocked(userId: string, others: string[], scope: string): Promise<void> {
    for (const other of others) {
      // Never across the review cohort's boundary either (review-cohort.ts).
      if (!sameSideOfReviewCohort(userId, other)) {
        this.logger.log(
          `[call] ${scope} REFUSED user=${userId}: across the review cohort's boundary`
        );
        throw new ReviewCohortBoundaryException('This call cannot be placed.');
      }
      if (await isBlockedBetween(this.groupMemberRepo.manager, userId, other)) {
        this.logger.log(`[call] ${scope} REFUSED user=${userId}: a block stands between the two`);
        throw new ForbiddenException({
          code: RefusalCode.USER_BLOCKED,
          message: 'This call cannot be placed.',
        });
      }
    }
  }

  /**
   * The group-call gate (WP-GC2): `group_calls_mode` must be `mesh`, and the answer is the path the
   * room's tokens will carry. With `call_relay = none`, the mesh's seat cap by the call's kind (D-A:
   * 4 in audio, 3 in video), past which call-service refuses the user (`room-full`). With
   * `call_relay = call-service` (WP-GC4), the relay from the start - `mode: sfu` and the relay's own
   * cap - an INTERIM rule until WP-GC5 moves a mesh to the relay mid-call.
   */
  private async assertGroupCallsOpen(
    userId: string,
    groupId: string,
    video: boolean,
    callerVersion: number
  ): Promise<GroupCallPath> {
    const mode = await readGroupCallsMode(this.groupMemberRepo.manager, this.logger);
    if (mode === 'off') {
      this.logger.log(
        `[call] initiate group=${groupId} REFUSED user=${userId}: group calls are closed (group_calls_mode=off)`
      );
      throw new ForbiddenException({
        code: RefusalCode.GROUP_CALLS_DISABLED,
        message: 'Group calls are not available on this server.',
      });
    }
    const relay = await readCallRelay(this.groupMemberRepo.manager, this.logger);
    const relayMode = relayModeOf(relay);
    if (relayMode !== null && callerVersion < GROUP_CALL_SFU_VERSION) {
      // The relay is on, but this caller's build has no SFU leg: it would `Join` p2p and be
      // refused `mode-mismatch`. The call stays on the mesh, where it works, and says so.
      this.logger.log(
        `[call] initiate group=${groupId} user=${userId}: stays on the mesh although call_relay=${relay} - the caller's build has no SFU leg (groupCallVersion=${callerVersion})`
      );
    } else if (relayMode !== null) {
      if (relayMode === 'cloudflare') this.assertCloudflareConfigured(userId, groupId);
      this.logger.log(
        `[call] initiate group=${groupId} user=${userId}: through the ${relay} relay (call_relay=${relay}, seats=${RELAY_SEATS})`
      );
      return { maxSeats: RELAY_SEATS, mode: relayMode };
    }
    return { maxSeats: video ? MESH_SEATS_VIDEO : MESH_SEATS_AUDIO };
  }

  /**
   * A `cloudflare` relay on a server without the Realtime app's pair is a DEFECT of the estate, and
   * it is answered as one: a typed 503 the client words (`GROUP_CALL_RELAY_UNAVAILABLE`), an ERROR
   * naming the missing half - never the call carried on the mesh in silence, which would hide the
   * setting's failure behind a call that still connects for three people and breaks for five.
   */
  private assertCloudflareConfigured(userId: string, groupId: string): void {
    if (readCloudflareSfuApp() !== null) return;
    this.logger.error(
      `[call] initiate group=${groupId} REFUSED user=${userId}: call_relay=cloudflare but ${missingCloudflareSfuHalves()} is not set - the relay cannot carry this call`
    );
    throw new ServiceUnavailableException({
      code: RefusalCode.GROUP_CALL_RELAY_UNAVAILABLE,
      reason: 'unconfigured',
      message: 'The group call relay is not available on this server.',
    });
  }

  /**
   * THE GATE OF THE CLOUDFLARE PROXY'S FIRST STEP (`POST calls/sfu/session`): the room token
   * `initiate` or `room-token` issued is the proof that every call gate passed for this user and
   * this room - membership, the review cohort, a block dropping the member, the ring window - so a
   * seat is claimed with one, and only one that signs `mode: cloudflare` for THIS user and room.
   * Membership and the kill switch are read again, now: a token outlives neither.
   *
   * @returns The room's binding, whose `maxSeats` the proxy's seat claim enforces.
   */
  async admitToCloudflareRoom(
    userId: string,
    roomId: string,
    roomToken: string
  ): Promise<CallRoomBinding> {
    const scope = `sfu-session room=${roomId}`;
    const roomSecret = process.env.CALL_ROOM_SECRET?.trim();
    if (!roomSecret) {
      this.logger.error('[calls] CALL_ROOM_SECRET is not set - cannot verify room tokens');
      throw new ServiceUnavailableException('Call room tokens are not configured on this server');
    }
    let claims: { room_id?: unknown; sub?: unknown; mode?: unknown };
    try {
      claims = jwt.verify(roomToken, roomSecret, { algorithms: ['HS256'] }) as typeof claims;
    } catch (e) {
      this.logger.warn(
        `[call] ${scope} REFUSED user=${userId}: the room token does not verify (${e instanceof Error ? e.name : 'unknown'})`
      );
      throw new ForbiddenException('This room token is not valid');
    }
    if (claims.room_id !== roomId || claims.sub !== userId || claims.mode !== 'cloudflare') {
      this.logger.warn(
        `[call] ${scope} REFUSED user=${userId}: the token names another room, user or mode (mode=${String(claims.mode)})`
      );
      throw new ForbiddenException('This room token is not valid for this room');
    }
    return this.assertCloudflareParticipant(userId, roomId, scope);
  }

  /**
   * THE GATE OF EVERY LATER PROXY STEP: the room is still bound and carried by Cloudflare, calls are
   * still open, and the caller is still an admitted member of the room's conversation. The SEAT
   * (which session is this user's) is the proxy's own record; this answers whether the person may
   * still be in the call at all.
   */
  async assertCloudflareParticipant(
    userId: string,
    roomId: string,
    scope: string
  ): Promise<CallRoomBinding> {
    await this.assertCallsOpen(scope, userId);
    const binding = await this.readRoomBinding(roomId);
    if (!binding) {
      this.logger.warn(`[call] ${scope} REFUSED user=${userId}: no such room`);
      throw new GoneException('This call is over');
    }
    if (binding.mode !== 'cloudflare' || binding.maxSeats === undefined) {
      this.logger.warn(
        `[call] ${scope} REFUSED user=${userId}: the room is not carried by Cloudflare (mode=${binding.mode ?? 'none'})`
      );
      throw new ForbiddenException('This call does not go through this relay');
    }
    await this.assertMembership(userId, binding.groupId, 'calls');
    return binding;
  }

  /**
   * WHO MAY STILL HOLD A SEAT in a Cloudflare-relayed room: the users holding an ADMITTED membership
   * row in the room's conversation now. The proxy reads it to evict a member removed mid-call
   * (`CloudflareSfuService`'s seat pruning), from the same rows {@link assertMembership} reads.
   *
   * @returns `null` when the room is no longer bound or not carried by Cloudflare - the caller
   *   cannot tell members from non-members then, and prunes nobody on that ground.
   */
  async cloudflareRoomMembers(roomId: string): Promise<Set<string> | null> {
    const binding = await this.readRoomBinding(roomId);
    if (!binding || binding.mode !== 'cloudflare') {
      this.logger.debug(`[call] room=${roomId}: no Cloudflare binding - its members are not read`);
      return null;
    }
    return new Set(await this.admittedMemberIds(binding.groupId));
  }

  /**
   * A group call is joined only by a client that DECLARED it speaks the mesh (`groupCallVersion`,
   * {@link GROUP_CALL_MESH_VERSION}). An older build would join as a 1:1 call - one connection, the
   * 1:1 keys - and break every other leg; it is refused with a code of its own, before a token.
   */
  private assertSpeaksTheMesh(
    userId: string,
    declared: unknown,
    scope: string,
    needs: number = GROUP_CALL_MESH_VERSION
  ): void {
    const { version, malformed } = parseGroupCallVersion(declared);
    if (version >= needs) return;
    this.logger.log(
      `[call] ${scope} REFUSED user=${userId}: the client does not speak this group call (groupCallVersion=${malformed ? 'unreadable' : version}, needs ${needs})`
    );
    throw new ForbiddenException({
      code: RefusalCode.GROUP_CALL_CLIENT_TOO_OLD,
      message: 'Update the app to join this group call.',
    });
  }

  /** The review cohort's boundary holds for a group call as for a 1:1 one (`review-cohort.ts`). */
  private refuseAcrossReviewCohort(userId: string, others: string[], scope: string): void {
    for (const other of others) {
      if (!sameSideOfReviewCohort(userId, other)) {
        this.logger.log(
          `[call] ${scope} REFUSED user=${userId}: across the review cohort's boundary`
        );
        throw new ReviewCohortBoundaryException('This call cannot be placed.');
      }
    }
  }

  /**
   * The members a GROUP call leaves out: every admitted member, the caller excepted, who stands in a
   * block with ANOTHER admitted member, in either direction (one query, {@link blocksAmong}). ONE BLOCK DROPS THAT MEMBER, NEVER THE
   * CALL (WP-C11, decided 2026-11-13, reversible): a mesh pairs everyone with everyone and each leg
   * exposes its two addresses (D4), so two people who blocked each other are never put in one call,
   * and the caller - who chose to call - is the one kept. Read on every ring and token, never cached.
   *
   * @param members Every admitted member of the conversation, the caller included.
   */
  private async membersDroppedByBlocks(members: string[], callerId: string): Promise<Set<string>> {
    const dropped = new Set<string>();
    for (const [a, b] of await blocksAmong(this.groupMemberRepo.manager, members)) {
      if (a === b) continue;
      if (a !== callerId) dropped.add(a);
      if (b !== callerId) dropped.add(b);
    }
    return dropped;
  }

  /** Refuses a group call's token to a member {@link membersDroppedByBlocks} leaves out. */
  private async refuseDroppedMember(
    userId: string,
    groupId: string,
    callerId: string,
    scope: string
  ): Promise<void> {
    const others = await this.otherMemberIds(groupId, userId);
    const dropped = await this.membersDroppedByBlocks([userId, ...others], callerId);
    if (dropped.has(userId)) {
      this.logger.log(`[call] ${scope} REFUSED user=${userId}: in a block with another member`);
      throw new ForbiddenException({
        code: RefusalCode.USER_BLOCKED,
        message: 'This call cannot be placed.',
      });
    }
  }

  /**
   * The callees this conversation may RING - admitted members only ({@link ADMITTED_SEAT}) - and
   * among them each member's call permission (`callsAllowed`, resolved
   * against `notifLevel` by {@link callsAllowedFor}). A member who refused calls here is not pushed
   * at all - no CallStyle, no CallKit, whatever build the phone runs - and the caller is not told
   * why (the call simply goes unanswered, like any other). Read with the ring, never cached, so a
   * choice made a second ago already holds. A read that fails throws: the ring request fails and
   * the caller's call ends as `call_setup_failed`, rather than ringing somebody who may have said no.
   */
  private async membersWhoTakeCalls(
    groupId: string,
    callId: string,
    calleeIds: string[]
  ): Promise<string[]> {
    const rows = await this.groupMemberRepo.find({
      where: { groupId, userId: In(calleeIds), ...ADMITTED_SEAT },
      select: { userId: true, notifLevel: true, callsAllowed: true },
    });
    const withheld = new Set(
      rows.filter((r) => !callsAllowedFor(r.notifLevel, r.callsAllowed)).map((r) => r.userId)
    );
    if (withheld.size > 0) {
      this.logger.log(
        `[ring] call=${callId} group=${groupId} withheld from ${withheld.size} member(s) - calls not allowed in this conversation: ${[...withheld].map(cutUserId).join(',')}`
      );
    }
    // ONLY a callee whose ADMITTED seat was read: one with none - gone since the ring was planned,
    // or a seat still awaiting a member's admission - is rung by nobody, rather than passing for
    // want of a row to withhold it.
    const seated = new Set(rows.map((r) => r.userId));
    const unseated = calleeIds.filter((id) => !seated.has(id));
    if (unseated.length > 0) {
      this.logger.log(
        `[ring] call=${callId} group=${groupId} not rung: ${unseated.length} callee(s) hold no admitted seat: ${unseated.map(cutUserId).join(',')}`
      );
    }
    return calleeIds.filter((id) => seated.has(id) && !withheld.has(id));
  }

  /**
   * THE membership guard of every call route - initiate, the room token, the ICE servers and the
   * ring endpoints. A seat still awaiting a member's admission places, joins and rings nothing: it is
   * answered the 409 `awaiting_admission` ({@link callerSeatStanding}), never the 403 of no seat.
   */
  private async assertMembership(userId: string, groupId: string, scope: string): Promise<void> {
    const standing = await callerSeatStanding(this.groupMemberRepo, groupId, userId);
    if (standing === 'awaiting') {
      throw refuseAwaitingSeat(this.logger, scope, groupId, userId);
    }
    if (standing === null) {
      this.logger.warn(`[${scope}] user ${userId} is not a member of group ${groupId}`);
      throw new ForbiddenException('Not a member of this group');
    }
    // "MES NOTES" HAS NOBODY TO CALL (migration 056): its only member is the caller's own account.
    // Asked after the membership, so a stranger learns nothing about the group's kind.
    const [row] = (await this.groupMemberRepo.manager.query(
      `SELECT "kind" FROM dm_groups WHERE id = $1`,
      [groupId]
    )) as Array<{ kind: string }>;
    if (isSelfConversation(row as Pick<Group, 'kind'> | undefined)) {
      this.logger.warn(
        `[${scope}] REFUSED user ${cutUserId(userId)} group ${groupId} is a self conversation - no call is placed in it (403 SELF_CONVERSATION)`
      );
      throw new ForbiddenException({
        code: RefusalCode.SELF_CONVERSATION,
        message: 'A self conversation has nobody to call.',
      });
    }
  }

  /**
   * Whether the APNs VoIP key is configured, named when it is not. Asked once per fan-out, and only
   * when a callee device holds a voipToken: a server without the key cannot ring a phone whose
   * binary carries the native ring, and `rang=N/M` alone would not say why.
   */
  private apnsVoipReady(): boolean {
    if (this.apnsVoip.isConfigured()) return true;
    this.logger.error(
      '[ring] a callee device holds a VoIP token and APNS_VOIP_* is not configured - it is not rung'
    );
    return false;
  }

  /**
   * Records that the ring of `callId` is over, for the VoIP fan-out to read. Written only for a room
   * bound to `groupId`: `ring-end` is gated on membership of the GROUP it names, so a member of
   * another conversation must not be able to silence this call's ring.
   */
  private async markRingEnded(groupId: string, callId: string, reason: string): Promise<void> {
    const binding = await this.readRoomBinding(callId);
    if (!binding || binding.groupId !== groupId) {
      this.logger.debug(`[ring-end] call=${callId} names no room of group=${groupId} - not marked`);
      return;
    }
    await this.writeEndedMark(callId, reason, false);
  }

  /**
   * WRITES THE END OF A CALL AS A DURABLE FACT: the `ring_ended` mark lives exactly as long as the
   * room's binding (its remaining TTL, read here), never the 60 s ring window. A group room is
   * joinable past its window, so the mark is the only thing that keeps a finished call unlisted
   * (`ongoingGroupCall`) and refused (`requestRoomToken`) for as long as the binding could still name
   * it. ONE fact, keyed by the room's own uuid: a replay or a late statement can only repeat the end
   * of THAT room (`nx` keeps the first cause), and cannot touch another call. A binding already gone
   * needs no mark - every join answers 410 without it. Returns `OK`, `no-binding` when none is left to
   * outlive, or `already-marked` when nx found a mark.
   */
  private async writeEndedMark(
    callId: string,
    reason: string,
    nx: boolean
  ): Promise<'OK' | 'no-binding' | 'already-marked'> {
    const remainingMs = await this.redis.pttl(callRoomKey(callId));
    if (remainingMs <= 0) {
      this.logger.log(
        `[ring-end] call=${callId} has no binding left (pttl=${remainingMs}) - nothing to mark`
      );
      return 'no-binding';
    }
    const written = nx
      ? await this.redis.set(callRingEndedKey(callId), reason, 'PX', remainingMs, 'NX')
      : await this.redis.set(callRingEndedKey(callId), reason, 'PX', remainingMs);
    return written === 'OK' ? 'OK' : 'already-marked';
  }

  /**
   * The answer deadline (epoch ms) of a ring that is STILL LIVE, or null when a VoIP push must not
   * be sent: the ring ended (`ring-end` was called) or its answer window is closed. Apple requires
   * every VoIP push to raise a CallKit call, so a push for a call already over is a ring for
   * nothing. Read before each device, never once per fan-out: each APNs request can take seconds.
   */
  private async liveRingDeadline(callId: string): Promise<number | null> {
    const [answerByRaw, endedReason] = await Promise.all([
      this.redis.get(callAnswerByKey(callId)),
      this.redis.get(callRingEndedKey(callId)),
    ]);
    if (endedReason !== null) {
      this.logger.log(`[ring] call=${callId} VoIP push withheld - the ring ended (${endedReason})`);
      return null;
    }
    const answerBy = answerByRaw === null ? NaN : Number(answerByRaw);
    if (!Number.isFinite(answerBy)) {
      this.logger.warn(`[ring] call=${callId} VoIP push withheld - no answer window is open`);
      return null;
    }
    if (answerBy <= Date.now()) {
      this.logger.log(`[ring] call=${callId} VoIP push withheld - the answer window closed`);
      return null;
    }
    return answerBy;
  }

  /**
   * Direct APNs VoIP push -> CallKit ring, with a payload that names nobody (`voipRingPayload`).
   * Sent only while the ring is live; clears the voipToken on APNs 410.
   */
  private async ringIosVoip(
    pt: PushToken,
    ring: { groupId: string; callId: string; callerId: string; hasVideo: boolean },
    delivery: PushDeliveryTally
  ): Promise<boolean> {
    const ringUntilMs = await this.liveRingDeadline(ring.callId);
    if (ringUntilMs === null) return false;
    delivery.attempted(pt);
    const result = await this.apnsVoip.sendVoipPush(
      pt.voipToken as string,
      voipRingPayload({ ...ring, ringUntilMs }),
      Math.floor(ringUntilMs / 1000)
    );
    if (result === 'gone') {
      delivery.failed(pt, APNS_VOIP_GONE);
      await this.pushTokenRepo.update({ id: pt.id }, { voipToken: null });
      delivery.pruned(pt);
      this.logger.warn(`[ring] cleared expired voipToken user=${pt.userId} device=${pt.deviceId}`);
      return false;
    }
    if (result) delivery.accepted(pt);
    else delivery.failed(pt, APNS_VOIP_REFUSED);
    return result;
  }

  /**
   * FCM ring delivery: Android gets the data payload (native CallStyle notification);
   * an iPhone with no voipToken gets a visible alert banner built by FCM's APNs relay.
   *
   * **That alert is GENERIC** (owner, 2026-10-22, calls.md B2'): until a native ring exists it is
   * titled "Canari" and reads "Appel entrant" / "Incoming call" in the device's language, with no
   * caller and no conversation name - neither in the alert nor in the payload keys, since FCM
   * merges `data` into the APNs payload too. Since 2026-10-30 no ring payload carries a name on any
   * platform (`fanOutRing`). It rings with Canari's own tone (`IOS_CALL_RING_SOUND`), as CallKit does.
   */
  private async ringViaFcm(
    pt: PushToken,
    dataFields: Record<string, string>,
    delivery: PushDeliveryTally
  ): Promise<boolean> {
    const toIos = pt.platform === 'ios';
    try {
      delivery.attempted(pt);
      await getMessaging().send({
        token: pt.token,
        data: dataFields,
        android: { priority: 'high', ttl: 60_000 },
        apns: {
          payload: {
            aps: {
              alert: {
                title: 'Canari',
                body: incomingCallAlertBody(pt.locale),
              },
              sound: IOS_CALL_RING_SOUND,
              'mutable-content': 1,
            },
            ...dataFields,
          },
          headers: toIos
            ? {
                'apns-push-type': 'alert',
                'apns-priority': '10',
                // Bounds APNs store-and-forward like Android's 60 s ttl: a phone that was off must not
                // be handed a ring for a call long over. A DELIVERED banner is not touched by this -
                // call_ring_end and app activation remove it. The collapse id replaces a re-sent ring.
                'apns-expiration': String(Math.floor(Date.now() / 1000) + CALL_RING_TIMEOUT_SEC),
                // APNs refuses a collapse id over 64 bytes (a callId may be up to 128): none then.
                ...(Buffer.byteLength(dataFields.callId) <= 64
                  ? { 'apns-collapse-id': dataFields.callId }
                  : {}),
              }
            : { 'apns-push-type': 'alert', 'apns-priority': '10' },
        },
      });
      delivery.accepted(pt);
      return true;
    } catch (e) {
      await this.dropTokenIfGone(pt, e, 'ring', delivery);
      return false;
    }
  }

  /**
   * Deletes the push token row when FCM says the TOKEN is gone, decided on the error's structured
   * code ({@link isTerminalPushTokenError}, shared with the message pushes), never on its prose.
   */
  private async dropTokenIfGone(
    pt: PushToken,
    e: unknown,
    scope: string,
    delivery: PushDeliveryTally
  ): Promise<void> {
    const code = fcmErrorCode(e) ?? 'none';
    delivery.failed(pt, pushFailureCode(e));
    if (isTerminalPushTokenError(e)) {
      await this.pushTokenRepo.delete({ id: pt.id });
      delivery.pruned(pt);
      this.logger.log(
        `[${scope}] deleted invalid push token user=${pt.userId} device=${pt.deviceId} code=${code} (expected: the provider called the token gone)`
      );
    } else {
      const failure = describeFcmFailure(e);
      this.logger[failure.level](
        `[${scope}] FCM failed user=${pt.userId} device=${pt.deviceId} ${failure.text}`
      );
    }
  }

  /**
   * Filters out TURN URLs on port 53 (blocked by browsers per Cloudflare docs).
   */
  private filterIceServers(servers: IceServerConfig[]): IceServerConfig[] {
    return servers
      .map((server) => {
        const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
        const filtered = urls.filter((u) => !/:53(\?|$)/.test(u));
        if (filtered.length === 0) return null;
        return {
          ...server,
          urls: filtered.length === 1 ? filtered[0] : filtered,
        };
      })
      .filter((s): s is IceServerConfig => s !== null);
  }
}
