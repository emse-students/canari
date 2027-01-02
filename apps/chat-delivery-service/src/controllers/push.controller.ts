import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  BadRequestException,
  ConflictException,
  UseGuards,
  Header,
  Headers,
  Res,
  Logger,
  Inject,
  HttpException,
  HttpCode,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { IsString, MaxLength } from 'class-validator';
import Redis from 'ioredis';
import {
  AcquireAddLockPushBodyDto,
  BlindBannerBodyDto,
  ChannelReadPushBodyDto,
  CommitsPushBodyDto,
  KeyGroupBasePushBodyDto,
  KeyGroupJoinPushBodyDto,
  MailCheckBodyDto,
  MembershipActivePushBodyDto,
  PushUnavailableBodyDto,
  RefreshPushTokenBodyDto,
  RegisterPushTokenBodyDto,
  ReleaseAddLockPushBodyDto,
  SendMessagePushBodyDto,
  SendWelcomeAndCommitPushBodyDto,
} from './push-bodies.dto';
import { PushToken } from '../entities/push-token.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { GroupMember } from '../entities/group-member.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { Throttle } from '@nestjs/throttler';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import { PushSecretGuard, pushSecretRefusal, verifyPushSecret } from '../guards/push-secret.guard';
import { PushSecretThrottlerGuard } from '../guards/push-secret-throttler.guard';
import type { Response } from 'express';
import {
  sanitizeEpoch,
  sanitizeIdentityValue,
  sanitizeLogValue,
  sanitizeQueryValue,
} from '../utils/sanitize';
import { acquireAddLock, releaseAddLock } from '../utils/add-lock';
import { parseVoipTokenField } from '../utils/voip-token';
import { PAYLOAD_RELATION, materializeDeliveries } from '../utils/queued-payload';
import { parseSessionId } from '../utils/session-id';
import { QUEUED_FRAME_WOULD_STRAND_REASON, isPublicMlsFrame } from '../utils/mls-frame-epoch';
import { cutDeviceId, cutUserId } from '../utils/log-repeat';
import {
  STALE_REFUSAL_ADD_LUA,
  STALE_REFUSAL_MARKER_GC_SECONDS,
  STALE_REFUSAL_MAX_REQUESTERS,
  STALE_REFUSAL_TAKE_LUA,
  staleRefusalMarkerKey,
  type StaleRefusalMarker,
} from '../utils/stale-add-renotify';
import { MessagingService, activationRefusalException } from '../services/messaging.service';
import {
  buildEnvelopeAnswer,
  buildWakeFrameAnswer,
  type WakeAnswer,
} from '../services/push-payload';
import { parseWakeVersion } from '../utils/push-mode';
import { parseGroupCallVersion } from '../utils/group-call-version';
import { serveEnvelope, sweepDeviceEnvelopes } from '../utils/push-envelope';
import { parseWakeDeviceReport, WAKE_DEVICE_REPORT_HEADER } from '../utils/wake-device-report';
import { REPORT_KINDS, releaseAccusation } from '../utils/report-accusations';
import { coreUrl, mediaUrl, socialUrl } from '../internal/service-urls';
import { RouteParams } from '../common/route-params';
import {
  messageWakeCode,
  PUSH_DELIVERY_RECORDER,
  PushDeliveryTally,
  type WakeCode,
  type WakeDevice,
  type WakeFetchOutcome,
} from '../utils/push-delivery-records';

/**
 * Max size of an encrypted media blob the push proxy will relay for a notification thumbnail
 * (WP-XP-3). Matches the client-side send compression; larger blobs (e.g. video) fall back to a
 * text-only notification rather than being downloaded in a background handler.
 */
const PUSH_MEDIA_MAX_BYTES = 2 * 1024 * 1024;

/**
 * What `POST mls/push/send-welcome-and-commit` answers, typed so a native caller branches on a
 * TOKEN and never on prose.
 *
 * - `accepted` (HTTP 201): the commit passed the gate at `newEpoch - 1` and the members have it.
 *   Its Welcome was stored in the same transaction, so an acceptance always has its Welcome. The
 *   caller installs the state it staged, and only on this answer.
 * - `rejected` (HTTP 409): nothing was recorded, fanned out or sent. `reason` is the gate's token -
 *   `epoch_mismatch` (the caller's base is not the group's epoch, `currentEpoch` says which is),
 *   `concurrent_commit` (another commit held the lock), `not_a_member` (the target was removed),
 *   `awaiting_admission` (the target's seat is an invitation link's ask, answered only by a
 *   member's own Accept), `welcome_target_unknown` / `welcome_target_not_member` (the Welcome's target is refused),
 *   `admit_redundant` (the target's seat already holds this answer: it joined, or its Welcome is
 *   queued) - and the caller discards what it staged.
 */
export type BackgroundWelcomeAnswer =
  | { status: 'accepted'; newEpoch?: number }
  | { status: 'rejected'; reason: string; currentEpoch?: number };

/** A refusal of the background Welcome route: HTTP 409 carrying the typed body. */
function backgroundWelcomeRefusal(
  answer: Extract<BackgroundWelcomeAnswer, { status: 'rejected' }>
): ConflictException {
  return new ConflictException(answer);
}

/**
 * What a blind salon banner may say it lacked - the four terms of the phone's own test
 * (`postChannelNotification` on Android, `handleChannelMessage` in the iOS extension). Pinned by
 * `libs/contracts/blind-banner-terms.json` (`missing`), which the spec asserts.
 */
export const BLIND_BANNER_TERMS: ReadonlySet<string> = new Set([
  'seed',
  'ciphertext',
  'nonce',
  'messageIndex',
]);

/**
 * Why an open that DID run did not show the message - the `refused=` term (2026-11-04). The tokens
 * `open_graine_push` answers (`background.rs`), plus the three the Android service names itself:
 * `empty-text` (opened, nothing to draw), `exception`, and `unstated` (a refusal with no token).
 * Pinned by `libs/contracts/blind-banner-terms.json` (`refused`), which the spec asserts.
 */
export const BLIND_BANNER_REFUSALS: ReadonlySet<string> = new Set([
  'seed-not-mirrored',
  'mirror-unreadable',
  'below-floor',
  'push-field-malformed',
  'author-mismatch',
  'signature-missing',
  'signature-refused',
  'graine-open-failed',
  'plaintext-not-renderable',
  'empty-text',
  'exception',
  'unstated',
]);

/**
 * The body of `mls/push/admission-refused`: six short strings (six leaves), so the request-body
 * budget reads a bound from here. `refusal` is still checked against `PHONE_ADMISSION_REFUSALS` by
 * the handler (an allowlist, a 400 otherwise).
 */
export class AdmissionRefusedPushRequest {
  @IsString()
  @MaxLength(256)
  userId!: string;

  @IsString()
  @MaxLength(256)
  deviceId!: string;

  @IsString()
  @MaxLength(256)
  groupId!: string;

  @IsString()
  @MaxLength(256)
  requesterUserId!: string;

  @IsString()
  @MaxLength(256)
  requesterDeviceId!: string;

  @IsString()
  @MaxLength(64)
  refusal!: string;
}

/**
 * The refusals `mls/push/admission-refused` accepts, all saying "this phone is behind its group and
 * cannot answer": the phone's own prepare refusals (`background.rs`, hyphenated) and the gate's two
 * commit-time 409s on `send-welcome-and-commit` (underscored), which the phone reports after its own
 * add-lock release. Pinned on the Kotlin side by `BackgroundWelcomeAnswer.REPORTED_REFUSALS`.
 */
export const PHONE_ADMISSION_REFUSALS: ReadonlySet<string> = new Set([
  'catch-up-too-far',
  'queued-frame-would-strand',
  'epoch_mismatch',
  QUEUED_FRAME_WOULD_STRAND_REASON,
]);

/**
 * Key-group requests one user may make per minute on EACH of `mls/push/key-group-base` and
 * `mls/push/key-group-join` (separate buckets: the throttler keys on the route).
 *
 * Sized on the client's own bound, not on an average: a push service attempts each key group once
 * per app start (the native ledger), and that ledger holds at most 64 groups - so 64 a minute is
 * every group a device can legitimately try at once, and anything past it is a stream nobody's
 * phone produces. Each request asks social-service for the entitlement, which is the cost bounded.
 * A refusal is the throttler's `429`, before the PushSecret's work is spent on the service; the
 * phone settles it `deferred` on that base, never `lost`.
 */
export const KEY_GROUP_PUSH_LIMIT_PER_MINUTE = 64;

/**
 * Wake-up fetches one USER may make per minute on `mls/push/wake`, PER REPLICA (one per wake push a
 * device received; docs/wiki/backlog.d/push-payloads-content-free-push.md).
 *
 * What the number is, and is not: the throttler keys on the user (`PushSecretThrottlerGuard`), so
 * every device of that user shares it, and its storage is the replica's own memory, so N replicas
 * admit up to N times it. It is therefore a bound on abuse, not a per-phone budget. Sized from one
 * phone upward: Android posts at most 5 notifications a second per app
 * (`NotificationManagerService.MAX_PACKAGE_ENQUEUE_RATE`), so 300 a minute is every VISIBLE frame
 * one phone can show; 600 leaves the same again for silent frames or a second device. A user whose
 * devices together exceed it on one replica gets a `429`, which each device treats as a failed
 * fetch (logged, accused) - the frame stays queued for the next open.
 */
export const WAKE_FETCH_LIMIT_PER_MINUTE = 600;

/**
 * Admission-refusal reports one USER may make per minute on `mls/push/admission-refused`.
 *
 * A stranded newcomer wakes a phone once per group it waits in, and the phone reports each group it
 * refuses: 42 in the measured sitting, within minutes. The module default of 10 answered `429` to
 * most of them, and a lost report is not retried, so no current device was woken for those groups.
 * The figure matches the key-group routes' (a phone's groups, at most 64) and is a bound on abuse,
 * not the dedup: the server wakes once per group, requester and epoch whatever arrives.
 */
export const ADMISSION_REFUSED_LIMIT_PER_MINUTE = 64;

/** A queued row's id (`QueuedMessage.id`) and an envelope's (`PushEnvelope.id`) are uuids: anything else is refused before Postgres sees it. */
const QUEUED_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Outcome vocabulary of the `[PUSH_AVATAR]` line. */
type AvatarPushOutcome = 'served' | 'absent' | 'unavailable' | 'unreachable' | 'rejected';

/** The refresh's own row vanished between its authentication and its lock - see `claimDestination`. */
class RefreshOwnRowGone extends Error {
  constructor(
    readonly userId: string,
    readonly deviceId: string
  ) {
    super('the refreshing device row is gone');
  }
}

/**
 * ONE DESTINATION, ONE OWNER: runs `write` (the caller's own row: an upsert or an update) and removes
 * every OTHER row naming the FCM/APNs `token` or the PushKit `voipToken` that `userId`'s device now
 * holds (they name one install): other accounts' rows, and this account's rows under ANOTHER
 * `deviceId` (a reinstall or a device-key reset mints a new one and leaves the old row naming the
 * token its device no longer owns). The allowlist is the token itself: a row of this account naming
 * a different token (its other devices) is never reached. Runs in the caller's transaction.
 * Answers the (userId, deviceId) of each removed row. Served by migration 059's indexes.
 *
 * NO DEADLOCK BETWEEN TWO OF THEM: a register and a refresh-token on the same install, for two
 * accounts, each wrote its own row and then removed the other's - each holding the lock the other
 * wanted. So EVERY row the transaction is about to touch (its own, and every row it may evict) is
 * locked FIRST, in `id` order, in one statement; two such transactions then queue behind one another
 * instead of crossing. A row inserted after that statement is the caller's own, which only the
 * unique (userId, deviceId) index can contest, and that contest is the same row, not a cycle.
 *
 * `requireOwnRow` (the refresh-token door, which only UPDATES a row it authenticated BEFORE this
 * transaction): when the caller's own row is not among the rows just locked - a concurrent
 * registration of another account evicted it and committed in between - NOTHING is written or
 * evicted and the caller is refused as `verifyPushSecret` refuses a missing row. Evicting anyway
 * would delete the new owner's row and leave the install with none. A registration needs no such
 * guard: its upsert creates the row.
 *
 * KNOWN LIMITS, accepted: (1) THREE OR MORE claims on one install at the same instant can still
 * deadlock under READ COMMITTED (each locks a different subset before the others' rows exist);
 * PostgreSQL aborts one, which surfaces as a 500 the device retries. (2) Two accounts inserting
 * brand-new rows on one token at the same instant both survive, as neither lock set contained the
 * other's row; unrealistic, since one install holds one account, and the next registration of
 * either evicts the other.
 */
async function claimDestination(
  manager: EntityManager,
  userId: string,
  deviceId: string,
  held: { token?: string; voipToken?: string | null },
  write: () => Promise<unknown>,
  requireOwnRow = false
): Promise<Array<{ userId: string; deviceId: string }>> {
  const token = held.token;
  const voipToken = typeof held.voipToken === 'string' ? held.voipToken : undefined;
  const others: string[] = [];
  const params: unknown[] = [userId, deviceId];
  if (token) {
    params.push(token);
    others.push(`token = $${params.length}`);
  }
  if (voipToken) {
    params.push(voipToken);
    others.push(`"voipToken" = $${params.length}`);
  }
  const locked = (await manager.query(
    `SELECT id, "userId", "deviceId" FROM push_token
      WHERE ("userId" = $1 AND "deviceId" = $2)${
        others.length
          ? ` OR (NOT ("userId" = $1 AND "deviceId" = $2) AND (${others.join(' OR ')}))`
          : ''
      }
      ORDER BY id FOR UPDATE`,
    params
  )) as Array<{ userId: string; deviceId: string }> | undefined;
  if (requireOwnRow && !locked?.some((r) => r.userId === userId && r.deviceId === deviceId)) {
    throw new RefreshOwnRowGone(userId, deviceId);
  }
  await write();
  if (!others.length) return [];
  const qb = manager
    .getRepository(PushToken)
    .createQueryBuilder()
    .delete()
    .from(PushToken)
    .where('NOT ("userId" = :userId AND "deviceId" = :deviceId)', { userId, deviceId });
  if (token && voipToken) {
    qb.andWhere('(token = :token OR "voipToken" = :voipToken)', { token, voipToken });
  } else if (token) {
    qb.andWhere('token = :token', { token });
  } else {
    qb.andWhere('"voipToken" = :voipToken', { voipToken });
  }
  const res = await qb.returning(['userId', 'deviceId']).execute();
  return (res.raw ?? []) as Array<{ userId: string; deviceId: string }>;
}

/** Push notification token management and Firebase Cloud Messaging dispatch. */
@RouteParams({ targetUserId: 'opaque', mediaId: 'opaque' })
@Controller()
export class PushController {
  private readonly logger = new Logger(PushController.name);

  constructor(
    @InjectRepository(PushToken)
    private pushTokenRepo: Repository<PushToken>,
    @InjectRepository(QueuedMessage)
    private queuedMessageRepo: Repository<QueuedMessage>,
    @InjectRepository(KeyPackage)
    private keyPackageRepo: Repository<KeyPackage>,
    @InjectRepository(GroupMember)
    private groupMemberRepo: Repository<GroupMember>,
    @Inject('REDIS_CLIENT') private readonly redis: Redis,
    private readonly messagingService: MessagingService
  ) {}

  /**
   * Verifies the PushSecret auth header against the stored secret for the given device.
   * Throws ForbiddenException on failure. Used by all background-service endpoints; the check
   * itself is `verifyPushSecret`, shared with `PushSecretGuard`.
   */
  private async verifyPushSecretAuth(
    authHeader: string,
    userId: string,
    deviceId: string
  ): Promise<void> {
    await verifyPushSecret(this.pushTokenRepo, this.logger, authHeader, userId, deviceId);
  }

  /**
   * Hands the process's one writer ({@link PUSH_DELIVERY_RECORDER}, migration 054) that this device's
   * native handler fetched what a push pointed at, and returns at once: the answer never waits on the
   * registration row, which an envelope store, a send's stamp or an erasure may hold - the handler
   * runs on a background budget the OS counts. The write folds every fetch since the last one into ONE
   * statement; a failed one logs at WARN there.
   */
  private stampFetched(userId: string, deviceId: string, route: string): void {
    PUSH_DELIVERY_RECORDER.fetched(this.pushTokenRepo.manager, userId, deviceId, route);
  }

  /**
   * Counts one answer of `GET /mls/push/wake` in `push_delivery_daily` (kind `wake_fetch`), beside
   * the `woken` sends it answers - so the share of wakes no device acted on is one query per day and
   * survives a deploy, which the `[PUSH_WAKE]` lines do not (content-free-push, reading 4). Handed
   * to the process's one writer; never awaited, never in the way of the answer.
   *
   * @param platform - The fetching registration's platform; `undefined` (no row any more) is counted
   *   as `unknown`.
   */
  private countWakeFetch(
    platform: string | undefined,
    outcome: WakeFetchOutcome,
    code: WakeCode,
    device: WakeDevice
  ): void {
    const tally = new PushDeliveryTally('wake_fetch');
    // The device is the key `push_wake_daily` reads its app version band and notification state by,
    // the same lookup the `woken` send side uses (migration 065).
    tally.wakeFetched(platform ?? 'unknown', outcome, code, device);
    PUSH_DELIVERY_RECORDER.record(this.pushTokenRepo.manager, tally, 'wake');
  }

  /**
   * Counts what the device reported about its visible wakes (header {@link WAKE_DEVICE_REPORT_HEADER},
   * kind `wake_device`), so an unfetched wake reads as never delivered, received with the app in
   * front, or received and lost in transit (G6). Counts only. Handed to the writer; never awaited,
   * never in the way of the answer. A pair that is not a count is dropped and said once.
   */
  private countDeviceReport(raw: string | undefined, userId: string, deviceId: string): void {
    if (raw === undefined) return;
    const report = parseWakeDeviceReport(raw);
    if (report.dropped > 0) {
      this.logger.warn(
        `[PUSH_WAKE] device=${cutDeviceId(deviceId)} sent a wake report with ${report.dropped} unreadable pair(s) - dropped`
      );
    }
    if (report.counts.length === 0) return;
    void this.registrationPlatform(userId, deviceId)
      .then((platform) => {
        const tally = new PushDeliveryTally('wake_device');
        for (const { outcome, n } of report.counts) {
          tally.deviceReported(platform ?? 'unknown', outcome, 'message/visible', n);
        }
        PUSH_DELIVERY_RECORDER.record(this.pushTokenRepo.manager, tally, 'wake');
        this.logger.log(
          `[PUSH_WAKE] device report device=${cutDeviceId(deviceId)} ` +
            report.counts.map((c) => `${c.outcome}=${c.n}`).join(' ')
        );
      })
      .catch((e: unknown) => {
        this.logger.warn(
          `[PUSH_WAKE] device report NOT counted device=${cutDeviceId(deviceId)}: ${e instanceof Error ? e.message : String(e)}`
        );
      });
  }

  /** The platform of this device's registration, `undefined` when it has none. */
  private async registrationPlatform(
    userId: string,
    deviceId: string
  ): Promise<string | undefined> {
    const row = await this.pushTokenRepo.findOne({
      where: { userId, deviceId },
      select: { platform: true },
    });
    return row?.platform;
  }

  /**
   * A device stating that it CANNOT obtain a push token, after exhausting its own retries.
   *
   * THIS EXISTS BECAUSE THE ABSENCE OF A ROW IS NOT A REPORT. A client that fails to obtain an FCM
   * token warns to its own console and stops; the row simply never appears, which reads exactly like
   * a device that was never opened. Measured 2026-08-27: `push_token` held 49 Android rows and had
   * never held ONE iOS row in the platform's whole life, and nothing anywhere had said so - so the
   * healthy platform's 49 rows stood in for both.
   *
   * It deliberately stores NOTHING. The question it answers is "does this platform's push chain
   * work", which a warn line plus a date answers, and a table would invite a cleanup policy, a
   * retention question and a second source of truth for a fact `push_token` already owns. WARN and
   * not DEBUG because a device that reached here has given up: every notification for that device is
   * silently lost until it registers, which is a defect somewhere and should read like one.
   */
  @UseGuards(HeaderAuthGuard, UserThrottlerGuard)
  @Post('mls/push/unavailable')
  reportPushUnavailable(
    @Body() body: PushUnavailableBodyDto,
    @Headers('x-user-id') userIdRaw: string
  ): { recorded: true } {
    const userId = sanitizeQueryValue(userIdRaw, 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId, 'deviceId');
    // Same normalisation as registration, so the two lines are comparable by platform: anything
    // that is not explicitly `ios` is the FCM-native platform.
    const platform: 'android' | 'ios' = body.platform === 'ios' ? 'ios' : 'android';
    // Bounded and free-form on purpose: the client classifies (`no-token`, `rejected`), and a value
    // this endpoint does not recognise must still be printed rather than replaced by a guess.
    const reason = (typeof body.reason === 'string' ? body.reason : 'unstated')
      .trim()
      .slice(0, 120);
    this.logger.warn(
      `[PUSH_UNAVAILABLE] user=${userId} device=${deviceId} platform=${platform} ` +
        `reason=${reason || 'unstated'}`
    );
    return { recorded: true };
  }

  /**
   * Records that `refuser` was refused a stale or stranding Add for `requester`, to be acted on by
   * its add-lock release (see `sendWelcomeAndCommitPush`). Never throws: a lost marker leaves the
   * request to the phone's app (or to its own report), and says so.
   */
  private async recordStaleRefusal(
    groupId: string,
    refuser: { userId: string; deviceId: string },
    requester: { userId: string; deviceId: string },
    epoch: number | undefined,
    traceId: string
  ): Promise<void> {
    this.logger.debug(
      `[BG_WELCOME][${traceId}] recording the stale refusal of ${cutUserId(refuser.userId)}:${cutDeviceId(refuser.deviceId)} group=${groupId} epoch=${epoch}`
    );
    // No epoch gate: the marker stores none (the service re-reads the group's epoch at the wake), so
    // a refusal that carried none loses nothing; `epoch` is for the log line only.
    try {
      // ONE SET PER REFUSING DEVICE, one member per requester: a second refusal for another
      // requester ADDS its own entry (the same requester is the same member), nothing is overwritten.
      const marker: StaleRefusalMarker = {
        requesterUserId: requester.userId,
        requesterDeviceId: requester.deviceId,
      };
      const key = staleRefusalMarkerKey(groupId, refuser.userId, refuser.deviceId);
      // ONE ATOMIC STEP (SADD + EXPIRE in a Lua script), bounded at STALE_REFUSAL_MAX_REQUESTERS.
      // Each add resets the key's 24 h TTL: garbage collection only, never the mechanism.
      const size = Number(
        await this.redis.eval(
          STALE_REFUSAL_ADD_LUA,
          1,
          key,
          JSON.stringify(marker),
          String(STALE_REFUSAL_MAX_REQUESTERS),
          String(STALE_REFUSAL_MARKER_GC_SECONDS)
        )
      );
      if (size < 0) {
        this.logger.warn(
          `[BG_WELCOME][${traceId}] stale-refusal marker FULL (${STALE_REFUSAL_MAX_REQUESTERS} requesters) group=${groupId} - this requester is dropped, it waits for the phone's app`
        );
        return;
      }
      this.logger.debug(
        `[BG_WELCOME][${traceId}] stale-refusal marker holds ${size} requester(s) epoch=${epoch ?? 'none'}`
      );
    } catch (e) {
      this.logger.warn(
        `[BG_WELCOME][${traceId}] stale-refusal marker NOT recorded, the release will not re-notify: ${String(e)}`
      );
    }
  }

  /**
   * Takes the marker of `holder` (atomically, once) after a SUCCESSFUL add-lock release and wakes the
   * group's current devices for the refused request. Not awaited by the caller, never rejects.
   */
  private async renotifyAfterRelease(
    groupId: string,
    holder: { userId: string; deviceId: string },
    traceId: string
  ): Promise<void> {
    try {
      const raw = await this.redis.eval(
        STALE_REFUSAL_TAKE_LUA,
        1,
        staleRefusalMarkerKey(groupId, holder.userId, holder.deviceId)
      );
      const members = Array.isArray(raw)
        ? (raw as unknown[]).filter((m) => typeof m === 'string')
        : [];
      if (members.length === 0) {
        this.logger.debug(
          `[BG_WELCOME][${traceId}] release without a stale-refusal marker - nobody re-notified`
        );
        return;
      }
      this.logger.log(
        `[BG_WELCOME][${traceId}] add-lock released after ${members.length} stale refusal(s) group=${groupId} - re-notifying the current devices`
      );
      if (members.length > STALE_REFUSAL_MAX_REQUESTERS) {
        this.logger.warn(
          `[BG_WELCOME][${traceId}] ${members.length - STALE_REFUSAL_MAX_REQUESTERS} stale-refusal requester(s) over the cap are NOT re-notified`
        );
      }
      for (const m of (members as string[]).slice(0, STALE_REFUSAL_MAX_REQUESTERS)) {
        const marker = JSON.parse(m) as StaleRefusalMarker;
        await this.messagingService.renotifyAfterPhoneRefusal(
          groupId,
          holder,
          { userId: marker.requesterUserId, deviceId: marker.requesterDeviceId },
          traceId
        );
      }
    } catch (e) {
      this.logger.warn(
        `[BG_WELCOME][${traceId}] re-notification after the release failed: ${String(e)}`
      );
    }
  }

  /**
   * A SHUT PHONE REFUSING A WELCOME REQUEST ON ITS OWN, BEFORE ANY COMMIT IS SENT, tells the server
   * (2026-12-25). The native prepare refuses `catch-up-too-far` (the stale base cannot be caught up
   * without stranding a queued frame) or `queued-frame-would-strand`; the server saw nothing, so
   * the request waited for that phone's app, which may stay shut for days (charter principle 2).
   * The report wakes the group's other CURRENT devices (`renotifyCurrentMembersOfStaleAdd`: only
   * while the ask is open, once per server epoch). The phone sends it AFTER its own token release of
   * the add-lock succeeded (a woken device would otherwise find it held and drop the request); a
   * failed release reports nothing. The other waker is `release-add-lock` itself, for a build that
   * does not report (it takes the marker the 409 recorded); the claim dedups the two. A wake that reached nobody
   * releases its claim, so a later report at the same epoch may wake again; that is bounded by the
   * route's throttler ({@link ADMISSION_REFUSED_LIMIT_PER_MINUTE}).
   *
   * `refusal` is an ALLOWLIST (anything else is a 400: a client cannot name the line it likes), and
   * the caller must be an admitted member of the group. Not awaited, never rejecting: the phone
   * has nothing to do with the answer beyond logging it.
   *
   * Auth: PushSecret (no JWT).
   */
  @UseGuards(PushSecretGuard, PushSecretThrottlerGuard)
  @Throttle({ default: { limit: ADMISSION_REFUSED_LIMIT_PER_MINUTE, ttl: 60_000 } })
  @Post('mls/push/admission-refused')
  async reportAdmissionRefusedPush(
    @Headers('authorization') authHeader: string,
    @Body() body: AdmissionRefusedPushRequest
  ) {
    const userId = sanitizeQueryValue(body.userId ?? '', 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId ?? '', 'deviceId');
    const groupId = sanitizeQueryValue(body.groupId ?? '', 'groupId');
    const requesterUserId = sanitizeQueryValue(body.requesterUserId ?? '', 'requesterUserId');
    const requesterDeviceId = sanitizeQueryValue(body.requesterDeviceId ?? '', 'requesterDeviceId');
    await this.verifyPushSecretAuth(authHeader, userId, deviceId);
    const traceId = `bg-ref-${crypto.randomUUID().slice(0, 8)}`;
    if (typeof body.refusal !== 'string' || !PHONE_ADMISSION_REFUSALS.has(body.refusal)) {
      this.logger.warn(
        `[BG_WELCOME][${traceId}] admission-refused report with an unknown refusal from ${userId}:${deviceId} - 400`
      );
      throw new BadRequestException('unknown refusal');
    }
    await this.messagingService.assertCallerActsOnGroup('ADMISSION_REFUSED_PUSH', groupId, userId);
    this.logger.log(
      `[BG_WELCOME][${traceId}] phone refused ${body.refusal} group=${groupId} refuser=${cutUserId(userId)}:${cutDeviceId(deviceId)} requester=${cutUserId(requesterUserId)}:${cutDeviceId(requesterDeviceId)}`
    );
    // Answered at once and woken in the background (as the commit path does): a slow push provider
    // must not make the phone log a false "no answer". The service never rejects; the catch is the
    // last line against an unhandled rejection.
    void this.messagingService
      .renotifyAfterPhoneRefusal(
        groupId,
        { userId, deviceId },
        { userId: requesterUserId, deviceId: requesterDeviceId },
        traceId
      )
      .catch((e: unknown) =>
        this.logger.warn(
          `[BG_WELCOME][${traceId}] phone-refusal re-notification failed: ${String(e)}`
        )
      );
    return { status: 'reported' };
  }

  /**
   * A shut phone stating that it put up a BLIND salon banner - the generic "new message in #salon"
   * where the plaintext should be - and which of the four things it needed was missing.
   *
   * THE COUNT THE FLEET NEVER HAD. A blind banner was a log line on the phone and nothing else, so
   * the user found the defect behind it (production, 2026-09-20) and no gate did. `missing=seed`
   * with a ciphertext is a seed not mirrored YET (`held=true`: the frame waits for its key material
   * and may be redrawn); `missing=ciphertext` is a frame the server declined to inline for the FCM
   * budget, generic for ever. Opposite causes, opposite fixes - which is why the line names the
   * terms rather than a verdict. It stores nothing, for the reason `mls/push/unavailable` gives.
   *
   * PushSecret, like every route a killed app calls: there is no session to send. `missing` is an
   * ALLOWLIST - an unknown term prints as `invalid`, so a client cannot write the line it likes.
   *
   * `refused` (2026-11-04) is the other half: the phone HELD the seed and its open did not show the
   * message (a v2 refusal, a floor, an unreadable mirror, a row with nothing to draw). Until then
   * those banners were never reported at all, so the count could not see a whole class of blind
   * banner. Same allowlist rule; absent - every build before it, and every banner whose open never
   * ran - prints `none`. A report naming a refusal and no missing term prints `missing=none`,
   * because nothing was missing: the open ran.
   */
  @UseGuards(PushSecretGuard, PushSecretThrottlerGuard)
  @Post('mls/push/blind-banner')
  reportBlindBanner(@Body() body: BlindBannerBodyDto): { recorded: true } {
    // The PushSecret of `userId:deviceId` is proven by `PushSecretGuard`, first on this route.
    const userId = sanitizeQueryValue(body.userId ?? '', 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId ?? '', 'deviceId');
    const terms = Array.isArray(body.missing) ? body.missing : [];
    const refused =
      body.refused === undefined || body.refused === null
        ? 'none'
        : BLIND_BANNER_REFUSALS.has(body.refused as string)
          ? (body.refused as string)
          : 'invalid';
    const missing = terms.length
      ? terms
          .map((t) => (BLIND_BANNER_TERMS.has(t as string) ? (t as string) : 'invalid'))
          .join(',')
      : refused === 'none'
        ? 'unstated'
        : 'none';
    const platform = body.platform === 'ios' ? 'ios' : 'android';
    this.logger.warn(
      `[PUSH_BLIND] user=${userId} device=${deviceId} platform=${platform} ` +
        `channel=${sanitizeLogValue(body.channelId)} missing=${missing} held=${body.held === true} ` +
        `refused=${refused}`
    );
    return { recorded: true };
  }

  /**
   * "Mark as read" on a SALON notification, answered by a shut phone (Android quick action).
   *
   * A DM's read state is an MLS watermark frame the phone sends itself; a salon's is a row held by
   * social-service, which only a signed-in caller can reach, and a shut app has no session. This is
   * the bridge, in the shape of {@link getMediaForPush}: PushSecret proves the caller is a device of
   * `userId`, then the shared internal secret carries the call to social-service, which still checks
   * the user can read the salon. `at` is the notification's own message instant, never the phone's
   * clock (see `sendReadWatermark` on the phone).
   *
   * Every refusal is an ANSWER the phone logs, and none is retried: the banner has already been
   * cleared locally, and the next time the app opens the salon the receipt rises anyway.
   */
  @UseGuards(PushSecretGuard, PushSecretThrottlerGuard)
  @Post('mls/push/channel-read')
  async markChannelReadForPush(
    @Body() body: ChannelReadPushBodyDto
  ): Promise<{ at: number | null }> {
    // The PushSecret of `userId:deviceId` is proven by `PushSecretGuard`, first on this route.
    const userId = sanitizeQueryValue(body.userId ?? '', 'userId');
    const channelId = sanitizeQueryValue(String(body.channelId ?? ''), 'channelId');
    const at = body.at;
    if (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0) {
      throw new BadRequestException('at must be a positive integer (epoch ms)');
    }
    const internalSecret = process.env.INTERNAL_SECRET ?? '';
    if (!internalSecret) {
      this.logger.warn('[CHANNEL_READ_PUSH] INTERNAL_SECRET unset - refusing');
      throw new HttpException('internal secret unset', 503);
    }
    let upstream: globalThis.Response;
    try {
      upstream = await fetch(socialUrl(`internal/channels/${encodeURIComponent(channelId)}/read`), {
        method: 'POST',
        headers: { 'x-internal-secret': internalSecret, 'content-type': 'application/json' },
        body: JSON.stringify({ userId, at }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch (e) {
      this.logger.warn(
        `[CHANNEL_READ_PUSH] social-service unreachable user=${userId} channel=${channelId.slice(0, 8)}: ${
          e instanceof Error ? `${e.name} ${e.message}` : String(e)
        }`
      );
      throw new HttpException('social-service unreachable', 503);
    }
    if (!upstream.ok) {
      this.logger.warn(
        `[CHANNEL_READ_PUSH] refused status=${upstream.status} user=${userId} channel=${channelId.slice(0, 8)}`
      );
      throw new HttpException('channel read refused', upstream.status === 403 ? 403 : 502);
    }
    const answer = (await upstream.json()) as { at?: number | null };
    return { at: answer.at ?? null };
  }

  /**
   * Register or refresh a push token for a device.
   * Upserts on (userId, deviceId) - one token per device per user.
   *
   * The row is BOUND TO THE SESSION that registered it: `X-Session-Id` is the `sid` claim of the
   * caller's access token, set by nginx from core-service's verify (never by the client - nginx
   * overwrites it on every authenticated location). Ending that session deletes this row and no
   * other, so a re-sign-in on the same device, which rewrites the row with its own session, is never
   * undone by the old session's end. A registration naming no session is refused, typed
   * `SESSION_UNNAMED` (a 400, never a 401/403): verify answers a token without the claim as anonymous
   * since 2026-11-17, so no authenticated caller arrives without one. Rows written with a null session
   * before that stay at rest, and `endSessionPushRegistration`'s `ifBoundTo=none` still reaches them.
   */
  @UseGuards(HeaderAuthGuard, UserThrottlerGuard)
  @Post('mls/push/register')
  async registerPushToken(
    @Body() body: RegisterPushTokenBodyDto,
    @Headers('x-user-id') userIdRaw: string,
    @Headers('x-session-id') sessionIdRaw?: string
  ) {
    const userId = sanitizeQueryValue(userIdRaw, 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId, 'deviceId');
    const sessionId = parseSessionId(sessionIdRaw, 'X-Session-Id');
    if (!sessionId) {
      this.logger.error(
        `[PUSH_REGISTER] user=${userId} device=${deviceId} REFUSED: the request names no session (SESSION_UNNAMED)`
      );
      throw new BadRequestException({
        code: 'SESSION_UNNAMED',
        message: 'A push registration must come from a named session.',
      });
    }

    if (typeof body.token !== 'string' || !body.token.trim()) {
      throw new BadRequestException('token is required');
    }
    const token = body.token.trim().slice(0, 500);
    const platform: 'android' | 'ios' = body.platform === 'ios' ? 'ios' : 'android';
    // PushKit VoIP token (iOS, WP-C6): a token, an explicit null from a binary without the native
    // ring (clears the column), or nothing (left alone) - see `parseVoipTokenField`. A ring build
    // whose registry has not fired yet attaches it later via POST /mls/push/refresh-token.
    const voipToken = platform === 'ios' ? parseVoipTokenField(body.voipToken) : undefined;

    // The language this device reads, for the ONE sentence this server still composes
    // (`APNS_FALLBACK_BODY`). Stored raw and bounded rather than validated against a list: a value
    // no fallback table knows falls back to the base locale at read time, and refusing a
    // registration over it would cost the device every notification to spare it one word.
    // Undefined - not null - when absent, so the upsert leaves an existing value alone rather than
    // erasing it with a client that has not learned to send this yet.
    const locale =
      typeof body.locale === 'string' && body.locale.trim()
        ? body.locale.trim().slice(0, 5)
        : undefined;

    // WHICH WAKE THIS BINARY UNDERSTANDS, written on every registration and 0 unless said: unlike
    // the locale, an absent field is a statement - the build predates the wake handler (or is a
    // downgrade), and a wake sent to it would be dropped. See `PushToken.wakeVersion`, the only column
    // (the old boolean `wakeCapable` is no longer written, WP-W3c step 2).
    const declared = parseWakeVersion(body);
    if (declared.malformed) {
      this.logger.warn(
        `[PUSH_REGISTER] user=${userId} device=${deviceId} declared an unreadable wakeVersion=` +
          `${sanitizeLogValue(typeof body.wakeVersion === 'number' ? String(body.wakeVersion) : body.wakeVersion)} ` +
          `- stored 0, the device gets the full push`
      );
    }
    if (!declared.malformed && body.wakeVersion === undefined && body.wake === true) {
      // A FALLBACK, SO A SIGNAL: a build below the 1.12.0 floor (it sends only the step-1 boolean) is
      // stored at version 0, like an iOS version-0 row, so the table can no longer tell them apart -
      // this line is the count of that population (WP-W7 reading, docs/wiki/legacy-compatibility.md).
      this.logger.warn(
        `[PUSH_REGISTER] [LEGACY] user=${userId} device=${deviceId} platform=${platform} sent only ` +
          `wake=true (no wakeVersion, a build below the floor) - stored 0, the device gets the full push`
      );
    }
    const wakeVersion = declared.version;

    // WHICH GROUP CALL THIS BINARY SPEAKS (migration 050), written on every registration and 0
    // unless said, like the wake: an old build is never rung for a group call it would break.
    const groupCall = parseGroupCallVersion(body.groupCallVersion);
    if (groupCall.malformed) {
      this.logger.warn(
        `[PUSH_REGISTER] user=${userId} device=${deviceId} declared an unreadable groupCallVersion=` +
          `${sanitizeLogValue(String(body.groupCallVersion))} - stored 0, never rung for a group call`
      );
    }
    const groupCallVersion = groupCall.version;

    // Generate a per-device push secret, hash it for storage so a plaintext DB
    // leak doesn't expose usable push secrets directly.
    const rawSecret = crypto.randomUUID().replace(/-/g, '');
    const pushSecret = crypto.createHash('sha256').update(rawSecret).digest('hex');

    // Atomic upsert - avoids a race condition where two concurrent requests
    // (e.g. app restart) both find no row then both try to INSERT, with the
    // second hitting the unique(userId, deviceId) constraint.
    //
    // ONE DESTINATION, ONE OWNER, IN THE SAME TRANSACTION: a token (and a PushKit VoIP token) names ONE
    // install, so once THIS account registers it, any OTHER account's row naming it is stale - an
    // account that signed out offline on a shared phone, so the server never ended its session nor
    // its row. Left, the next call for that account rang on THIS account's screen (the ids alone say
    // who is being called: principle 1). The same user's row under a rotated deviceId and naming the
    // same token goes too; this user's other devices (other tokens) are never reached.
    const evicted = await this.pushTokenRepo.manager.transaction((manager) =>
      claimDestination(manager, userId, deviceId, { token, voipToken }, () =>
        manager.getRepository(PushToken).upsert(
          {
            userId,
            deviceId,
            token,
            platform,
            pushSecret,
            sessionId,
            wakeVersion,
            groupCallVersion,
            ...(voipToken !== undefined ? { voipToken } : {}),
            ...(locale ? { locale } : {}),
          },
          { conflictPaths: ['userId', 'deviceId'] }
        )
      )
    );
    await this.afterEviction(userId, deviceId, evicted);
    this.logger.log(
      `[PUSH_REGISTER] user=${userId} device=${deviceId} platform=${platform} ` +
        `locale=${locale ?? 'unstated'} voip=${voipToken === undefined ? 'unstated' : voipToken === null ? 'none' : 'set'} ` +
        `session=${sessionId.slice(0, 8)} wake=${wakeVersion} groupCall=${groupCallVersion}`
    );
    // A fresh registration ends the episode of a refusal for want of a row: the next one is named again.
    try {
      await releaseAccusation(
        this.pushTokenRepo.manager,
        REPORT_KINDS.pushSecretRefused,
        `${userId}/${deviceId}`
      );
    } catch (e) {
      this.logger.warn(
        `[PUSH_REGISTER] the refusal ledger of ${userId}:${cutDeviceId(deviceId)} was not released: ${String(e)}`
      );
    }
    // THE APP IS OPEN, so the envelopes this device was woken for are on screen over HTTP - the second
    // of an envelope's three deaths (`utils/push-envelope.ts`). A failure here costs storage, never
    // the registration: the device must still receive its secret.
    try {
      const swept = await sweepDeviceEnvelopes(this.pushTokenRepo.manager, userId, deviceId);
      if (swept > 0) {
        this.logger.log(
          `[PUSH_ENVELOPE] register swept=${swept} user=${userId} device=${cutDeviceId(deviceId)}`
        );
      }
    } catch (e) {
      this.logger.error(
        `[PUSH_ENVELOPE] register sweep FAILED user=${userId} device=${cutDeviceId(deviceId)} - ` +
          `its envelopes wait for the next registration or the cap: ${String(e)}`
      );
    }
    // WHAT THE ROW HOLDS FOR THE iPHONE'S MAIL CHECK (lot 4c): a NEW row starts unsubscribed, a kept
    // one keeps its subscription, and only the row can say which. Answered here, so a launch - a cold
    // one woken by the mail-check push included - learns it from the registration it makes anyway,
    // and states its want only when the row does not hold it (`mailCheckSubscription.ts`).
    const held = await this.pushTokenRepo.findOne({
      where: { userId, deviceId },
      select: { id: true, mailCheck: true },
    });
    // rawSecret returned ONCE - the client must persist it.
    return { status: 'registered', pushSecret: rawSecret, mailCheck: held?.mailCheck === true };
  }

  /**
   * Endpoint for the Android FCM background service (app killed).
   * Auth: Authorization: PushSecret {secret} - no JWT (token expired).
   * Returns the encrypted MLS proto when it was too large to include inline
   * in the FCM payload (> 3.5 KB).
   */
  @Get('mls/push/fetch-proto')
  async fetchProtoForPush(
    @Headers('authorization') authHeader: string,
    @Query('messageId') messageIdRaw: string,
    @Query('userId') userIdRaw: string,
    @Query('deviceId') deviceIdRaw: string
  ) {
    const userId = sanitizeQueryValue(userIdRaw ?? '', 'userId');
    const deviceId = sanitizeQueryValue(deviceIdRaw ?? '', 'deviceId');
    const messageId = sanitizeQueryValue(messageIdRaw ?? '', 'messageId');

    await this.verifyPushSecretAuth(authHeader, userId, deviceId);
    this.stampFetched(userId, deviceId, 'fetch-proto');

    const found = await this.queuedMessageRepo.findOne({
      where: { id: messageId, recipientId: userId, deviceId },
      relations: PAYLOAD_RELATION,
    });
    // A key-group record stores its ciphertext once, in `queued_payload`: put it back on the row. A
    // record whose payload is missing is withheld (accused at error there) and answered as absent,
    // never as a frame - the phone hands an empty answer nothing to decrypt and nothing to ACK.
    const [queued] = found ? materializeDeliveries([found], this.logger, 'fetch-proto') : [];
    if (!queued) {
      // Already ACKed or non-existent - return empty (no error to avoid retry loops).
      return { proto: '', ratchetTree: '' };
    }
    // ratchetTree is only set on Welcome rows; the background receiver needs it to
    // join the group (it is never included in the FCM data payload, only here).
    return {
      proto: queued.proto ?? '',
      ratchetTree: queued.ratchetTree ?? '',
    };
  }

  /**
   * What a CONTENT-FREE WAKE-UP push left on this server: the data map the full push would have
   * carried, for the device that was woken (owner, 2026-11-02;
   * docs/wiki/backlog.d/push-payloads-content-free-push.md).
   *
   * Auth: `Authorization: PushSecret {secret}` with the device's own `userId` and `deviceId` in the
   * QUERY - the Android service and the iOS extension and app already hold that secret and have no
   * JWT. Proven ONCE by `PushSecretGuard` (which reads a GET's ids from its query), then counted per
   * user by `PushSecretThrottlerGuard` ({@link WAKE_FETCH_LIMIT_PER_MINUTE}). The row is found by
   * (id, recipient, device), so a secret opens only its own queue; a `messageId` that is not a uuid
   * is a `400`, never a query Postgres refuses with a `500`.
   *
   * `silent` is the bit the wake push carried (`buildWakeDataFields`): the sender's "draw nothing"
   * is decided at send time and is not on the row, so it travels with the device. Everything else is
   * decided HERE by `describeQueuedFrame`, the same function the full push calls.
   *
   * Answers `{status: 'frame', fields, presentation}` or `{status: 'gone'}` (`WakeAnswer`); one line
   * per fetch, so `[PUSH_SEND] mode=wake` minus `[PUSH_WAKE] served|gone` is the wakes no device
   * acted on.
   *
   * AN ENVELOPE WAKE (`envelopeId` instead of `messageId` and `silent`; content-free push WP-W3) is
   * answered by {@link fetchEnvelope}: `{status: 'push', fields, presentation}` or `gone`. Exactly one
   * of the two keys, or a `400`.
   *
   * `Cache-Control: no-store`: a per-device answer about a queue that changes under it, so no
   * client, proxy or OS cache may replay it - a stale `frame` would draw a message already read.
   */
  @UseGuards(PushSecretGuard, PushSecretThrottlerGuard)
  @Throttle({ default: { limit: WAKE_FETCH_LIMIT_PER_MINUTE, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @Get('mls/push/wake')
  async fetchWakeFrame(
    @Query('messageId') messageIdRaw: string | undefined,
    @Query('userId') userIdRaw: string,
    @Query('deviceId') deviceIdRaw: string,
    @Query('silent') silentRaw?: string,
    @Query('envelopeId') envelopeIdRaw?: string,
    @Headers(WAKE_DEVICE_REPORT_HEADER) deviceReportRaw?: string
  ): Promise<WakeAnswer> {
    const userId = sanitizeQueryValue(userIdRaw ?? '', 'userId');
    const deviceId = sanitizeQueryValue(deviceIdRaw ?? '', 'deviceId');
    // The PushSecret is proven by the guard: whatever this answers, the push reached the handler.
    this.stampFetched(userId, deviceId, 'wake');
    if (envelopeIdRaw !== undefined) {
      if (messageIdRaw !== undefined) {
        throw new BadRequestException('name messageId or envelopeId, not both');
      }
      return this.fetchEnvelope(envelopeIdRaw, userId, deviceId, deviceReportRaw);
    }
    const messageId = sanitizeQueryValue(messageIdRaw ?? '', 'messageId');
    if (silentRaw !== 'true' && silentRaw !== 'false') {
      throw new BadRequestException('silent must be "true" or "false"');
    }
    const silent = silentRaw === 'true';
    if (!QUEUED_ID_RE.test(messageId)) {
      throw new BadRequestException('messageId must be a queued message id');
    }
    // Counted only once the request is well formed: a 400 reports nothing.
    this.countDeviceReport(deviceReportRaw, userId, deviceId);
    // The PushSecret of `userId:deviceId` is proven by `PushSecretGuard`, first on this route.

    // The device's language decides the presentation's fallback body; its platform, the counter.
    const token = await this.pushTokenRepo.findOne({
      where: { userId, deviceId },
      select: { locale: true, platform: true },
    });
    const found = await this.queuedMessageRepo.findOne({
      where: { id: messageId, recipientId: userId, deviceId },
      relations: PAYLOAD_RELATION,
    });
    const [queued] = found ? materializeDeliveries([found], this.logger, 'wake') : [];
    if (!queued) {
      this.logger.log(
        `[PUSH_WAKE] gone queued=${messageId} device=${cutDeviceId(deviceId)} - drained or acknowledged since the push`
      );
      this.countWakeFetch(token?.platform, 'gone', messageWakeCode(silent), { userId, deviceId });
      return { status: 'gone' };
    }
    const groupId = queued.groupId ?? '';
    const senderId = queued.senderId ?? '';
    if (!groupId || !senderId) {
      // Every row the MLS send path writes names both; one that does not was written by something
      // else, and the description below would name nobody. Served anyway - the device then draws
      // what it can - and accused, because the writer is the defect.
      this.logger.warn(
        `[PUSH_WAKE] queued=${messageId} carries groupId=${groupId ? 'set' : 'absent'} senderId=${senderId ? 'set' : 'absent'} - served as it is`
      );
    }
    // Its decisions were logged when the push left; the fetch repeats none of them.
    const input = await this.messagingService.describeQueuedFrame(
      queued,
      groupId,
      senderId,
      silent,
      `wake-${messageId.slice(0, 8)}`,
      'fetch'
    );
    const answer = buildWakeFrameAnswer(input, queued.proto ?? '', token?.locale);
    this.logger.log(
      `[PUSH_WAKE] served queued=${messageId} device=${cutDeviceId(deviceId)} silent=${input.silent} welcome=${input.isWelcome}`
    );
    // Counted under the bit the WAKE carried, the same the send counted it under.
    this.countWakeFetch(token?.platform, 'served', messageWakeCode(silent), { userId, deviceId });
    return answer;
  }

  /**
   * The envelope half of `GET /mls/push/wake`: what a `sendPushToUser` push would have handed this
   * device, kept in its envelope (`utils/push-envelope.ts`). The PushSecret of `userId:deviceId` was
   * proven by the route's guard; the envelope is found by `(id, userId, deviceId)`, so a secret opens
   * only its own.
   *
   * Serving does not delete: a repeat fetch is served the same map again (`served again`, with the
   * count), and the device deduplicates by the envelope id - a response lost on the way is never
   * turned into a `gone` counted as a success. An id that exists under another device or account is
   * logged `foreign` and answered `gone`, so the device learns nothing about it.
   *
   * @param envelopeIdRaw - The wake's `envelopeId`; anything but a uuid is a `400`.
   * @param userId - The fetching account, already sanitized.
   * @param deviceId - The fetching device, already sanitized.
   */
  private async fetchEnvelope(
    envelopeIdRaw: string,
    userId: string,
    deviceId: string,
    deviceReportRaw?: string
  ): Promise<WakeAnswer> {
    const envelopeId = sanitizeQueryValue(envelopeIdRaw, 'envelopeId');
    if (!QUEUED_ID_RE.test(envelopeId)) {
      throw new BadRequestException('envelopeId must be an envelope id');
    }
    // Counted only once the request is well formed: a 400 reports nothing.
    this.countDeviceReport(deviceReportRaw, userId, deviceId);
    const found = await serveEnvelope(this.pushTokenRepo.manager, envelopeId, userId, deviceId);
    const short = envelopeId.slice(0, 8);
    if (found.kind === 'foreign') {
      this.logger.log(
        `[PUSH_WAKE] foreign envelope=${short} device=${cutDeviceId(deviceId)} - it belongs to another ` +
          `registration (a wake for an account this device no longer runs); answered gone`
      );
      this.countWakeFetch(await this.registrationPlatform(userId, deviceId), 'gone', 'envelope', {
        userId,
        deviceId,
      });
      return { status: 'gone' };
    }
    if (found.kind === 'gone') {
      this.logger.log(
        `[PUSH_WAKE] gone envelope=${short} device=${cutDeviceId(deviceId)} - the app opened, the ` +
          `registration went or the cap evicted it since the push`
      );
      this.countWakeFetch(await this.registrationPlatform(userId, deviceId), 'gone', 'envelope', {
        userId,
        deviceId,
      });
      return { status: 'gone' };
    }
    this.logger.log(
      `[PUSH_WAKE] ${found.times > 1 ? `served again times=${found.times}` : 'served'} envelope=${short} ` +
        `device=${cutDeviceId(deviceId)} platform=${found.platform} kind=${found.content.data?.type ?? 'none'}`
    );
    this.countWakeFetch(found.platform, found.times > 1 ? 'served_again' : 'served', 'envelope', {
      userId,
      deviceId,
    });
    return buildEnvelopeAnswer(found.content, found.platform, found.locale);
  }

  /**
   * Avatar proxy for the Android background service (PushSecret auth, no JWT).
   * Called by CanariFirebaseMessagingService.fetchAvatar() to display the sender's
   * photo in the notification large icon.
   * Auth: Authorization: PushSecret {secret} + ?requesterId=&deviceId= (ownership check)
   */
  @Get('mls/push/avatar/:targetUserId')
  async getAvatarForPush(
    @Headers('authorization') authHeader: string,
    @Query('requesterId') requesterIdRaw: string,
    @Query('deviceId') deviceIdRaw: string,
    @Param('targetUserId') targetUserIdRaw: string,
    @Res() res: Response
  ) {
    // ONE LINE PER REQUEST, whatever the outcome: before this a 502/503/timeout/403 left no trace
    // in either service, so a notification that drew initials once could not be explained.
    const startedAt = Date.now();
    const hasDevice = Boolean(deviceIdRaw);
    const logOutcome = (outcome: AvatarPushOutcome, status: number, detail?: string) =>
      this.logAvatarOutcome(outcome, status, startedAt, hasDevice, targetUserIdRaw, detail);

    let targetUserId: string;
    try {
      const requesterId = sanitizeQueryValue(requesterIdRaw ?? '', 'requesterId');
      const deviceId = sanitizeQueryValue(deviceIdRaw ?? '', 'deviceId');
      targetUserId = sanitizeQueryValue(targetUserIdRaw, 'targetUserId');
      await this.verifyPushSecretAuth(authHeader, requesterId, deviceId);
    } catch (e) {
      logOutcome('rejected', e instanceof HttpException ? e.getStatus() : 500);
      throw e;
    }

    try {
      // THE SERVICE CREDENTIAL, because no viewer session exists here to sign an avatar token for:
      // core exempts a caller proving `INTERNAL_SECRET` from the token (`avatar-access.ts` in
      // core-service). Unset, the request goes unsigned and core counts it as
      // `[AVATAR] ... access=unsigned via=direct` - the line that names this estate's missing secret.
      const internalSecret = process.env.INTERNAL_SECRET ?? '';
      const upstream = await fetch(coreUrl(`users/${encodeURIComponent(targetUserId)}/avatar`), {
        headers: internalSecret ? { 'x-internal-secret': internalSecret } : {},
        signal: AbortSignal.timeout(4_000),
      });
      if (!upstream.ok) {
        logOutcome(upstream.status === 404 ? 'absent' : 'unavailable', upstream.status);
        // Core answers 404 for "this user has no photo" and 502 for "the gallery could not be
        // reached"; both are forwarded as they are, because the caller's fallback (Android draws
        // initials) is the same either way and the DISTINCTION is already made in core's log.
        // Only the status travels - never a body, which no native reader parses.
        res.status(upstream.status).send();
        return;
      }
      const buffer = Buffer.from(await upstream.arrayBuffer());
      logOutcome('served', 200);
      res
        .set({
          'Content-Type': upstream.headers.get('content-type') ?? 'image/jpeg',
          'Content-Length': String(buffer.length),
          'Cache-Control': 'public, max-age=3600',
        })
        .send(buffer);
    } catch (e) {
      // A SWALLOWED BRANCH LOGS. This one used to answer 503 in silence, so a notification showing
      // initials on every phone could not be told apart from a user who simply has no photo - and
      // core-service is on the other side of an internal hop, which is a failure this service is
      // the only one placed to see.
      logOutcome('unreachable', 503, e instanceof Error ? `${e.name} ${e.message}` : String(e));
      res.status(503).send();
    }
  }

  /**
   * The single `[PUSH_AVATAR]` line of an avatar request: outcome, status, duration, whether the
   * requester named a device, and the target id TRUNCATED to 8 characters (never the full id, the
   * push secret or the image). `served`/`absent` log at info, every failure at warn, so
   * `grep PUSH_AVATAR | grep -v outcome=served` finds a failed fetch.
   */
  private logAvatarOutcome(
    outcome: AvatarPushOutcome,
    status: number,
    startedAt: number,
    hasDevice: boolean,
    targetUserIdRaw: string | undefined,
    detail?: string
  ): void {
    const line =
      `[PUSH_AVATAR] outcome=${outcome} status=${status} ms=${Date.now() - startedAt} ` +
      `device=${hasDevice} target=${String(targetUserIdRaw ?? '').slice(0, 8)}` +
      (detail ? ` detail=${detail}` : '');
    if (outcome === 'served' || outcome === 'absent') this.logger.log(line);
    else this.logger.warn(line);
  }

  /**
   * Encrypted-media proxy for the background notification services (PushSecret auth, no JWT).
   * Called by the native push handlers (Android `fetchAndDecryptMedia`, iOS NSE / canari_push.mm)
   * to fetch the opaque ciphertext of an image/GIF message by `mediaId` so they can AES-256-GCM
   * decrypt it with the CEK from the MLS message and show a thumbnail (WP-XP-3). The recipient's app
   * may be killed, so no user token is available; this route bridges to media-service's internal
   * ciphertext route with the shared X-Internal-Secret.
   *
   * A 2 MB cap (matching the client-side send compression) protects the notification handler and the
   * device battery: blobs above it are refused so the native side falls back to a text-only alert.
   * Auth: Authorization: PushSecret {secret} + ?requesterId=&deviceId= (ownership check).
   */
  @Get('mls/push/media/:mediaId')
  async getMediaForPush(
    @Headers('authorization') authHeader: string,
    @Query('requesterId') requesterIdRaw: string,
    @Query('deviceId') deviceIdRaw: string,
    @Param('mediaId') mediaIdRaw: string,
    @Res() res: Response
  ) {
    const requesterId = sanitizeQueryValue(requesterIdRaw ?? '', 'requesterId');
    const deviceId = sanitizeQueryValue(deviceIdRaw ?? '', 'deviceId');
    const mediaId = sanitizeQueryValue(mediaIdRaw, 'mediaId');

    await this.verifyPushSecretAuth(authHeader, requesterId, deviceId);

    const internalSecret = process.env.INTERNAL_SECRET ?? '';
    if (!internalSecret) {
      this.logger.warn('getMediaForPush: INTERNAL_SECRET unset - refusing');
      res.status(503).send();
      return;
    }
    try {
      const upstream = await fetch(mediaUrl(`media/internal/${encodeURIComponent(mediaId)}`), {
        headers: { 'x-internal-secret': internalSecret },
        signal: AbortSignal.timeout(5_000),
      });
      if (!upstream.ok) {
        // 404 and 410 are the object's own answer (absent, purged); anything else accuses.
        const line = `getMediaForPush: ${mediaId.slice(0, 8)} media-service answered ${upstream.status}`;
        if (upstream.status === 404 || upstream.status === 410) this.logger.log(line);
        else this.logger.warn(line);
        await this.cancelBody(upstream);
        res.status(upstream.status).send();
        return;
      }
      // Reject oversized blobs (e.g. an uncompressed video) before buffering them into memory.
      const declared = Number(upstream.headers.get('content-length') ?? '0');
      if (declared > PUSH_MEDIA_MAX_BYTES) {
        this.logger.debug(
          `getMediaForPush: ${mediaId.slice(0, 8)} is ${declared}B > cap - text fallback`
        );
        await this.cancelBody(upstream);
        res.status(413).send();
        return;
      }
      const buffer = Buffer.from(await upstream.arrayBuffer());
      if (buffer.length > PUSH_MEDIA_MAX_BYTES) {
        res.status(413).send();
        return;
      }
      res
        .set({
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(buffer.length),
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        })
        .send(buffer);
    } catch (e) {
      // A transport failure, the 5 s timeout, or a store failure while the body streamed.
      const reason = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      this.logger.warn(`getMediaForPush: ${mediaId.slice(0, 8)} failed - ${reason}`);
      res.status(503).send();
    }
  }

  /** Releases a body nobody will read: media-service streams, and an abandoned one holds its socket. */
  private async cancelBody(upstream: globalThis.Response): Promise<void> {
    await upstream.body
      ?.cancel()
      .catch((e) => this.logger.warn(`getMediaForPush: cancel failed: ${String(e)}`));
  }

  /**
   * What follows an eviction (`claimDestination`): one WARN per row, naming it, and the evicted
   * device's push envelopes swept - a row deleted without its envelopes would leave woken-for
   * messages that no registration will ever collect (`utils/push-envelope.ts`). A sweep failure costs
   * storage, never the registration that evicted.
   */
  private async afterEviction(
    userId: string,
    deviceId: string,
    evicted: ReadonlyArray<{ userId: string; deviceId: string }>
  ): Promise<void> {
    for (const row of evicted) {
      this.logger.warn(
        row.userId === userId
          ? `[PUSH_REGISTER] user=${userId} device=${deviceId} took over a destination still listed for ` +
              `the same user under device=${cutDeviceId(row.deviceId)} - that row is deleted (a reinstall ` +
              `or a device-key reset minted a new deviceId without ending the old registration)`
          : `[PUSH_REGISTER] user=${userId} device=${deviceId} took over a destination still listed for ` +
              `user=${row.userId} device=${cutDeviceId(row.deviceId)} - that row is deleted (the account left ` +
              `this install without its registration ending)`
      );
      try {
        await sweepDeviceEnvelopes(this.pushTokenRepo.manager, row.userId, row.deviceId);
      } catch (e) {
        this.logger.error(
          `[PUSH_ENVELOPE] eviction sweep FAILED user=${row.userId} device=${cutDeviceId(row.deviceId)} - ` +
            `its envelopes wait for the cap: ${String(e)}`
        );
      }
    }
  }

  /**
   * An iPhone stating whether it wants the periodic SILENT mail-check push (owner, 2026-11-29;
   * `MailCheckPushService`, docs/wiki/mail-client-transport.md "As built - lot 4c").
   *
   * The device's OWN switch ("Notifications de nouveaux mails", with the facts that make a check
   * possible): it sends `subscribed` whenever that want changes and again after each registration it
   * wrote, so this column follows the device's durable fact. Idempotent - the same statement twice
   * stores the same boolean. Nothing else is stored: no address, no mail data.
   *
   * ONE statement, scoped to the caller's own iOS row. No such row answers 404 typed
   * `MAIL_CHECK_NOT_REGISTERED` (never a 401/403): the device has no iOS push registration yet, and
   * states its want again once it has registered. A body without a boolean is a 400.
   */
  @UseGuards(HeaderAuthGuard, UserThrottlerGuard)
  @Post('mls/push/mail-check')
  @HttpCode(200)
  async setMailCheck(
    @Body() body: MailCheckBodyDto,
    @Headers('x-user-id') userIdRaw: string
  ): Promise<{ subscribed: boolean }> {
    const userId = sanitizeQueryValue(userIdRaw, 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId, 'deviceId');
    if (typeof body.subscribed !== 'boolean') {
      throw new BadRequestException({
        code: 'MAIL_CHECK_UNREADABLE',
        message: '`subscribed` must be a boolean.',
      });
    }
    const subscribed = body.subscribed;
    const res = await this.pushTokenRepo.update(
      { userId, deviceId, platform: 'ios' },
      { mailCheck: subscribed }
    );
    if ((res.affected ?? 0) === 0) {
      this.logger.log(
        `[MAIL_CHECK] user=${userId} device=${cutDeviceId(deviceId)} subscribed=${subscribed} ` +
          `- no iOS push registration yet (MAIL_CHECK_NOT_REGISTERED); the device states it again after registering`
      );
      throw new NotFoundException({
        code: 'MAIL_CHECK_NOT_REGISTERED',
        message: 'This device holds no iOS push registration.',
      });
    }
    this.logger.log(
      `[MAIL_CHECK] user=${userId} device=${cutDeviceId(deviceId)} subscribed=${subscribed}`
    );
    return { subscribed };
  }

  // ── Background-service (PushSecret) endpoints ─────────────────────────────

  /**
   * Refreshes ONLY the FCM token for a device, authenticated by its existing PushSecret
   * (no JWT - called from `onNewToken` when the app may be killed). The pushSecret is preserved
   * (NEVER regenerated here, unlike `/register`) so the device keeps using the secret stored in
   * its Keystore. Fixes FCM2: a token rotated while the app is killed otherwise stays stale on
   * the server until the next foreground launch, sending pushes to a dead token in the meantime.
   * Auth: PushSecret (no JWT).
   */
  @Post('mls/push/refresh-token')
  async refreshPushTokenViaSecret(
    @Headers('authorization') authHeader: string,
    @Body() body: RefreshPushTokenBodyDto
  ) {
    const userId = sanitizeQueryValue(body.userId ?? '', 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId ?? '', 'deviceId');
    await this.verifyPushSecretAuth(authHeader, userId, deviceId);

    // Either token may be refreshed independently: the FCM token by the rotation
    // callbacks, the PushKit VoIP token (iOS, WP-XP-5) by the PKPushRegistry callback.
    const update: { token?: string; voipToken?: string } = {};
    if (typeof body.token === 'string' && body.token.trim()) {
      update.token = body.token.trim().slice(0, 500);
    }
    if (typeof body.voipToken === 'string' && body.voipToken.trim()) {
      update.voipToken = body.voipToken.trim().slice(0, 255);
    }
    if (!update.token && !update.voipToken) {
      throw new BadRequestException('token or voipToken is required');
    }
    // THE SAME ONE-OWNER RULE as a registration: the rotated token (or the VoIP token the native
    // registry just delivered) is this install's now, whoever else's row still names it.
    let evicted: Array<{ userId: string; deviceId: string }>;
    try {
      evicted = await this.pushTokenRepo.manager.transaction((manager) =>
        claimDestination(
          manager,
          userId,
          deviceId,
          update,
          () => manager.getRepository(PushToken).update({ userId, deviceId }, update),
          true
        )
      );
    } catch (e) {
      if (!(e instanceof RefreshOwnRowGone)) throw e;
      // The row this PushSecret named was evicted by another account's registration of the same
      // install while this request ran: nothing was written, and the refusal is the one a missing
      // row earns at the guard (`no_stored_secret`), typed, so the device registers afresh.
      this.logger.warn(
        `[PUSH_SECRET] rejected user=${userId} device=${deviceId} reason=row_evicted_during_refresh`
      );
      throw pushSecretRefusal('Invalid push secret');
    }
    await this.afterEviction(userId, deviceId, evicted);
    this.logger.log(
      `[PUSH_REFRESH] user=${userId} device=${deviceId} fcm=${!!update.token} voip=${!!update.voipToken}`
    );
    return { status: 'refreshed' };
  }

  /**
   * Promotes the calling device's group membership to `active` after it joined a group via a
   * background FCM Welcome. The background JNI path cannot call the JWT-guarded
   * `invitations/status` endpoint, so without this the device stays `pending` and the recipient
   * resolution (`status='active'`) excludes it - it never receives realtime/push messages (FCM1).
   * Auth: PushSecret (no JWT).
   *
   * IT ANSWERED `{ status: 'active' }` WHATEVER THE WRITER SAID. The one writer refuses a revoked
   * or key-package-less device (WP-GHOST-1) and returns the reason; this door dropped the outcome
   * on the floor and reported success, so a device the server had just refused to route to was told
   * it was a member - and the caller, which logs only the HTTP code, saw a 200. Its sibling door
   * (`invitations/status`) has thrown on the same refusal since the fusion; this is the same
   * statement to the same kind of caller, so it makes it the same way.
   */
  @Post('mls/push/membership-active')
  async markMembershipActivePush(
    @Headers('authorization') authHeader: string,
    @Body() body: MembershipActivePushBodyDto
  ) {
    // `sanitizeIdentityValue` for the two that get STORED: this door creates an `active`
    // membership from nothing, which is the shape of the 2026-08-27 placeholder defect, and it
    // sanitized shape only.
    const userId = sanitizeIdentityValue(body.userId ?? '', 'userId');
    const deviceId = sanitizeIdentityValue(body.deviceId ?? '', 'deviceId');
    const groupId = sanitizeQueryValue(body.groupId ?? '', 'groupId');
    await this.verifyPushSecretAuth(authHeader, userId, deviceId);

    const outcome = await this.messagingService.activateDeviceMembership(
      userId,
      deviceId,
      groupId,
      // A report: it promotes the seat this device's Welcome came with, and never creates one.
      { tag: 'MEMBERSHIP_ACTIVE_PUSH', authority: 'report' }
    );
    if (!outcome.ok) throw activationRefusalException(outcome.reason);
    // THE GROUP'S PICTURE, to the device that has just proven its seat: a group first seen by the
    // background engine draws its notifications with the picture, not the initials, from its first
    // banner on (the page's own statement comes only when the app opens). Null when it has none.
    const imageMediaId = await this.messagingService.groupImageMediaId(groupId);
    return { status: 'active', imageMediaId };
  }

  /**
   * Acquires the distributed add-lock for a group.
   * Called by the Android background service before creating a Welcome package
   * to prevent concurrent epoch forks when multiple devices race to add the same requester.
   * Auth: PushSecret (no JWT - app may be killed), and the user must be an admitted member of the
   * group, as on the JWT door.
   */
  @Post('mls/push/acquire-add-lock')
  async acquireAddLockPush(
    @Headers('authorization') authHeader: string,
    @Body() body: AcquireAddLockPushBodyDto
  ) {
    const userId = sanitizeQueryValue(body.userId ?? '', 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId ?? '', 'deviceId');
    const groupId = sanitizeQueryValue(body.groupId ?? '', 'groupId');
    await this.verifyPushSecretAuth(authHeader, userId, deviceId);
    // The PushSecret binds the call to this user and device; membership is the group's own question.
    await this.messagingService.assertCallerActsOnGroup('ADD_LOCK_PUSH', groupId, userId);

    return acquireAddLock(this.redis, this.logger, { groupId, userId, deviceId }, 'push');
  }

  /**
   * Releases the distributed add-lock for a group, if this device still holds it.
   * Auth: PushSecret (no JWT).
   */
  @Delete('mls/push/release-add-lock')
  async releaseAddLockPush(
    @Headers('authorization') authHeader: string,
    @Body() body: ReleaseAddLockPushBodyDto
  ) {
    const userId = sanitizeQueryValue(body.userId ?? '', 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId ?? '', 'deviceId');
    const groupId = sanitizeQueryValue(body.groupId ?? '', 'groupId');
    const token = sanitizeQueryValue(typeof body.token === 'string' ? body.token : '', 'token');
    await this.verifyPushSecretAuth(authHeader, userId, deviceId);

    // The token is required (a 400 above): `owed` is logged only, as on the JWT door.
    const released = await releaseAddLock(
      this.redis,
      this.logger,
      { groupId, userId, deviceId },
      'push',
      token,
      body.owed
    );
    // A STALE REFUSAL AWAITS THIS RELEASE (recorded at the 409): now that the lock is really free, the
    // group's current devices are asked. Only on a release that took effect; answered at once.
    if (released) {
      void this.renotifyAfterRelease(
        groupId,
        { userId, deviceId },
        `bg-rel-${crypto.randomUUID().slice(0, 8)}`
      );
    }
    return { released };
  }

  /**
   * Returns the stored MLS KeyPackage (base64) for a target device.
   * Called by the background service to fetch the requester's key package
   * before creating the Welcome package via Rust JNI.
   * Auth: PushSecret (no JWT).
   */
  @Get('mls/push/key-package')
  async getKeyPackagePush(
    @Headers('authorization') authHeader: string,
    @Query('requesterId') requesterIdRaw: string,
    @Query('deviceId') deviceIdRaw: string,
    @Query('targetUserId') targetUserIdRaw: string,
    @Query('targetDeviceId') targetDeviceIdRaw: string
  ) {
    const requesterId = sanitizeQueryValue(requesterIdRaw ?? '', 'requesterId');
    const deviceId = sanitizeQueryValue(deviceIdRaw ?? '', 'deviceId');
    await this.verifyPushSecretAuth(authHeader, requesterId, deviceId);

    const targetUserId = sanitizeQueryValue(targetUserIdRaw ?? '', 'targetUserId');
    const targetDeviceId = sanitizeQueryValue(targetDeviceIdRaw ?? '', 'targetDeviceId');
    const kp = await this.keyPackageRepo.findOne({
      where: { userId: targetUserId, deviceId: targetDeviceId },
    });
    if (!kp) {
      this.logger.warn(
        `[KEY_PACKAGE_PUSH] not found target=${targetUserId}:${targetDeviceId} requester=${requesterId}:${deviceId}`
      );
      throw new BadRequestException(`Key package not found for ${targetUserId}:${targetDeviceId}`);
    }
    this.logger.log(
      `[KEY_PACKAGE_PUSH] found target=${targetUserId}:${targetDeviceId} requester=${requesterId}:${deviceId}`
    );
    return { keyPackage: kp.keyPackage };
  }

  /**
   * Sends a Welcome to the target device once the accompanying commit has passed the gate.
   * Called by the Android background service after staging the Welcome via Rust JNI
   * (`nativePrepareWelcomeBackground`).
   *
   * The commit is validated (epoch-gated) before any Welcome, exactly like the foreground
   * `/api/mls/commit` path: this keeps the server's `activeEpoch` in phase with the real MLS epoch
   * so subsequent foreground commits are not rejected as `epoch_mismatch` (C6). `validateCommit`
   * records the commit, stores its Welcome in the same transaction, fans the commit out and
   * delivers the Welcome from its stored row; this route only authenticates and answers.
   *
   * `baseEpoch` and `commitPayload` are BOTH required, and both are handed to `validateCommit` -
   * the payload as `proto`, which is what makes the commit replayable. `groupInfo`, the base of the
   * epoch the commit creates, rides with it and is published in the same transaction (COMM-22).
   *
   * THE ANSWER SAYS WHAT HAPPENED, IN ITS STATUS AND ITS BODY ({@link BackgroundWelcomeAnswer}).
   * `201 {status: 'accepted'}` is the one answer after which the phone installs the state it
   * staged; every refusal is a `409 {status: 'rejected', reason}`. A refusal used to be a 201
   * too, and the phone - which reads the status code - logged "Welcome sent" for a Welcome the
   * server had refused (2026-10-22, docs/wiki/backlog.md).
   *
   * Auth: PushSecret (no JWT).
   */
  @Post('mls/push/send-welcome-and-commit')
  async sendWelcomeAndCommitPush(
    @Headers('authorization') authHeader: string,
    @Body() body: SendWelcomeAndCommitPushBodyDto
  ) {
    const userId = sanitizeQueryValue(body.userId ?? '', 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId ?? '', 'deviceId');
    await this.verifyPushSecretAuth(authHeader, userId, deviceId);

    const groupId = sanitizeQueryValue(body.groupId ?? '', 'groupId');
    const targetUserId = sanitizeQueryValue(body.targetUserId ?? '', 'targetUserId');
    const targetDeviceId = sanitizeQueryValue(body.targetDeviceId ?? '', 'targetDeviceId');
    if (typeof body.welcomePayload !== 'string' || !body.welcomePayload) {
      throw new BadRequestException('welcomePayload required');
    }
    if (typeof body.commitPayload !== 'string' || !body.commitPayload) {
      throw new BadRequestException('commitPayload required');
    }
    // A COMMIT THIS ROUTE CANNOT VALIDATE MAY NOT BE BROADCAST.
    //
    // `baseEpoch` was optional, and its absence meant "broadcast without validating" - the exact
    // hole `validateCommit`'s own `proto` guard exists to close, reached by the one door that
    // skipped it. The native caller sends it whenever its JNI reports one, and the current JNI
    // always does (`nativePrepareWelcomeBackground` puts `baseEpoch` in its result unconditionally),
    // so the only client that can omit it now is one whose NATIVE code predates that. Such a client
    // is told it is too old instead of silently advancing an epoch nothing recorded.
    if (typeof body.baseEpoch !== 'number' || !Number.isFinite(body.baseEpoch)) {
      throw new BadRequestException(
        'baseEpoch required: a commit that cannot be validated may not be broadcast'
      );
    }

    const traceId = `bg-wlc-${crypto.randomUUID().slice(0, 8)}`;
    this.logger.log(
      `[BG_WELCOME][${traceId}] START group=${groupId} sender=${userId}:${deviceId} target=${targetUserId}:${targetDeviceId} baseEpoch=${body.baseEpoch}`
    );

    // Membership guard (security): refuse to re-add a target absent from dm_group_members (a
    // removed user) - the cheap FIRST refusal of the background (push) re-add path, before the
    // gate's own (`validateCommit` re-reads the roster under the seat lock and refuses a person it
    // may not enrol). Its foreground counterpart is the check client-side in handleWelcomeRequest.
    // The source of truth is dm_group_members (user-level): a removed user has no row, whereas a
    // legitimate invited/pending user has one created before any welcome_request. Without this,
    // an online device honoring a welcome_request via FCM would re-add a kicked user.
    const targetMembership = await this.groupMemberRepo.findOne({
      where: { groupId, userId: targetUserId },
    });
    // AN INVITATION LINK'S ASK IS ANSWERED BY A MEMBER'S OWN ACCEPT, NEVER BY A PUSH (2026-10-31).
    // The gate would read this commit as that Accept and lift the ask (`liftAwaitingAdmission`).
    // The phone's verdict (`user_holds_leaf`, `background.rs`) cannot see the seat's flag, and a
    // removed member's leaf can outlive the removal until it is collected - so a shut phone would
    // re-admit someone who rejoined by link with nobody asked. The foreground refuses the same seat
    // (`admissionOfSeat`, `actions.ts`). THIS IS THE CHEAP FIRST REFUSAL, NOT THE GUARANTEE: a link
    // ask written after this read is refused by the gate itself, under the seat lock
    // (`mayAnswerAsk: false` below), with the same token.
    const preGateRefusal = !targetMembership
      ? ('not_a_member' as const)
      : targetMembership.awaitingAdmission === true
        ? ('awaiting_admission' as const)
        : null;
    if (preGateRefusal) {
      // A RETRY OF A COMMIT THAT ALREADY LANDED IS NOT A RE-ADD. The phone's first POST can be
      // accepted with its answer lost, and the connection retried after the target was removed, or
      // removed and re-invited by link (its seat now awaiting admission): either guard would then
      // answer a typed refusal on which the phone clears a stage the group holds. These exact bytes
      // from this device at this base are asked of the commit log first, ABOVE BOTH guards - the
      // same proof every refusal inside the gate consults - and answered as the acceptance they
      // were. Anything else is refused as before: the guards still stop every NEW re-add of a
      // removed user, and every push answer to a link's ask, before the gate could accept it.
      const duplicate = await this.messagingService.answerIfAlreadyAccepted(
        groupId,
        body.baseEpoch,
        body.commitPayload,
        deviceId,
        traceId
      );
      if (duplicate) {
        this.logger.log(
          `[BG_WELCOME][${traceId}] target=${targetUserId} would be refused (${preGateRefusal}), but these bytes were already accepted at base ${body.baseEpoch} - answered as accepted`
        );
        const answer: BackgroundWelcomeAnswer = {
          status: 'accepted',
          newEpoch: duplicate.newEpoch,
        };
        return answer;
      }
      if (preGateRefusal === 'not_a_member') {
        this.logger.warn(
          `[BG_WELCOME][${traceId}] REJECT target=${targetUserId} not in dm_group_members (removed) - re-add refused`
        );
      } else {
        this.logger.warn(
          `[BG_WELCOME][${traceId}] REJECT target=${targetUserId} seat awaits a member's admission - a push never answers a link's ask`
        );
      }
      throw backgroundWelcomeRefusal({ status: 'rejected', reason: preGateRefusal });
    }

    // The background commit advances the real epoch: validate it first (same as foreground path)
    // to keep activeEpoch in sync, otherwise the next foreground commit is wrongly rejected (C6).
    // A rejection neither broadcasts the commit nor stores a Welcome into a state other members
    // won't adopt.
    //
    // `proto` is the commit itself, the value recorded and fanned out. Without it
    // `validateCommit` refuses outright - a commit it cannot record may not move the counter,
    // because `IDX_mls_commit_log_group_epoch` is UNIQUE and no later call can refill a skipped
    // epoch.
    // THE COMMITTER IS THE DEVICE THE PUSHSECRET AUTHENTICATED, held to the same gate as a
    // foreground commit: its own device, a member of this group, a commit naming this group and epoch.
    const validation = await this.messagingService.validateCommit(
      {
        groupId,
        deviceId,
        senderId: userId,
        baseEpoch: body.baseEpoch,
        proto: body.commitPayload,
        // The one device this re-add commit puts in the tree, recorded with the advance.
        admits: [{ userId: targetUserId, deviceId: targetDeviceId }],
        // THE BASE OF THE EPOCH THIS COMMIT CREATES, published in the advance's own transaction
        // exactly as the foreground's `submitCommit` does (COMM-22). Only the committer can export
        // it; without it the published base stays one epoch behind and every external join is
        // refused as stale until a member that holds the tree republishes it.
        ...(typeof body.groupInfo === 'string' && body.groupInfo
          ? { groupInfo: body.groupInfo }
          : {}),
        // ITS WELCOME, held to the Welcome's bar before the epoch moves and stored in the same
        // transaction as the advance - so an accepted commit always has its Welcome.
        welcome: {
          userId: targetUserId,
          deviceId: targetDeviceId,
          payload: body.welcomePayload,
          ...(typeof body.ratchetTreePayload === 'string'
            ? { ratchetTree: body.ratchetTreePayload }
            : {}),
        },
      },
      userId,
      // A PUSH IS NO MEMBER'S GESTURE: the gate refuses, under the seat lock, a target whose seat
      // still awaits a member's admission - the guarantee the early check above only anticipates.
      { mayAnswerAsk: false }
    );
    if (!validation.accepted) {
      // `admit_redundant` is the gate answering a stale ask, already said once at LOG by the gate
      // (`ADMIT_REDUNDANT`, with the devices and their cause): a second line here would say it twice,
      // so it is a debug detail; every other refusal accuses.
      const line = `[BG_WELCOME][${traceId}] REJECT commit ${validation.reason} (server epoch: ${validation.currentEpoch}, sent base: ${body.baseEpoch}) - no Welcome, answered 409`;
      if (validation.reason === 'admit_redundant') this.logger.debug(line);
      else this.logger.warn(line);
      // NO WAKE HERE, ON PURPOSE: a stale base or a queue the Add would strand says THIS phone is
      // behind its group and the other devices should answer, but the refusing phone still holds the
      // group's add-lock while it settles this 409, and a device woken now would read
      // `acquired=false` and DROP the request with the once-per-epoch claim spent. The server must
      // not release a lock it cannot tell the acquisition of (an owner release would delete a
      // foreground's newer one). So the wake hangs on the phone's OWN release by token: this records
      // a durable marker, `release-add-lock` takes it and wakes once that release succeeded, and a
      // new build also reports on `admission-refused` (the once-per-epoch claim dedups the two).
      if (
        validation.reason === 'epoch_mismatch' ||
        validation.reason === QUEUED_FRAME_WOULD_STRAND_REASON
      ) {
        await this.recordStaleRefusal(
          groupId,
          { userId, deviceId },
          { userId: targetUserId, deviceId: targetDeviceId },
          validation.currentEpoch,
          traceId
        );
      }
      throw backgroundWelcomeRefusal({
        status: 'rejected',
        reason: validation.reason ?? 'unspecified',
        currentEpoch: validation.currentEpoch,
      });
    }
    this.logger.log(
      `[BG_WELCOME][${traceId}] commit accepted -> activeEpoch=${validation.newEpoch}`
    );

    // THE WELCOME WAS STORED WITH THE ADVANCE (`ValidateCommitBody.welcome`) and delivered from
    // that row by `validateCommit`, which also fanned the commit out, excluding the admitted target.
    // There is no second call left to fail after the epoch moved, so an acceptance always has its
    // Welcome.
    this.logger.log(`[BG_WELCOME][${traceId}] DONE Welcome stored with the commit`);
    const answer: BackgroundWelcomeAnswer = { status: 'accepted', newEpoch: validation.newEpoch };
    return answer;
  }

  /**
   * Returns the ordered replayable commits for `groupId` with `baseEpoch >= sinceEpoch`, for a
   * device whose app is killed (background push). This is the PushSecret-authed twin of the
   * JWT-gated `GET /api/mls/commits/:groupId`: the background FCM/APNs path cannot mint a JWT, so it
   * authenticates with its PushSecret instead. Consumed by the read-only in-memory commit catch-up
   * that runs before decrypting a push whose epoch is ahead of the device's persisted mls.bin (a
   * device added to the group advanced the epoch, and the never-opened receiver never applied that
   * commit in the background). The commits are ciphertext; membership still gates the ordering
   * metadata inside `getCommitsSince`.
   */
  @Post('mls/push/commits')
  async getCommitsPush(
    @Headers('authorization') authHeader: string,
    @Body() body: CommitsPushBodyDto
  ) {
    const userId = sanitizeQueryValue(body.userId ?? '', 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId ?? '', 'deviceId');
    await this.verifyPushSecretAuth(authHeader, userId, deviceId);

    const groupId = sanitizeQueryValue(body.groupId ?? '', 'groupId');
    const sinceEpoch = sanitizeEpoch(body.sinceEpoch, 'sinceEpoch');

    const commits = await this.messagingService.getCommitsSince(groupId, sinceEpoch, userId);
    // THE QUEUE OF THIS DEVICE, for the background Add's bound: the epochs of the frames still
    // undelivered to it. Read after the membership check above, so only a member learns it.
    const queued = await this.messagingService.queuedFrameEpochsOf(groupId, userId, deviceId);
    return { ...commits, queuedFrames: queued };
  }

  /**
   * The external-join base of a key group, for a phone whose app is killed and that just received a
   * salon push sealed on a key group it holds no seat in (channel-encryption section 26). Gated by
   * the same social-service entitlement as the app's own join - see
   * {@link MessagingService.readKeyGroupBaseForPush}.
   *
   * Auth: PushSecret (no JWT - app may be killed), proven ONCE by `PushSecretGuard` - the handler
   * does not verify it again, which would be a second database read for the same answer.
   */
  @UseGuards(PushSecretGuard, PushSecretThrottlerGuard)
  @Throttle({ default: { limit: KEY_GROUP_PUSH_LIMIT_PER_MINUTE, ttl: 60_000 } })
  @Post('mls/push/key-group-base')
  async getKeyGroupBasePush(@Body() body: KeyGroupBasePushBodyDto) {
    // The PushSecret of `userId:deviceId` is proven by `PushSecretGuard`, first on this route.
    const userId = sanitizeQueryValue(body.userId ?? '', 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId ?? '', 'deviceId');
    const groupId = sanitizeQueryValue(body.groupId ?? '', 'groupId');
    return this.messagingService.readKeyGroupBaseForPush(groupId, userId, deviceId);
  }

  /**
   * Submits the external commit a killed app built from {@link getKeyGroupBasePush}'s base. Only an
   * external commit into a key group is taken here; everything else about it is `validateCommit`'s
   * - see {@link MessagingService.submitKeyGroupJoinForPush}.
   *
   * Auth: PushSecret (no JWT - app may be killed), proven ONCE by `PushSecretGuard`.
   */
  @UseGuards(PushSecretGuard, PushSecretThrottlerGuard)
  @Throttle({ default: { limit: KEY_GROUP_PUSH_LIMIT_PER_MINUTE, ttl: 60_000 } })
  @Post('mls/push/key-group-join')
  async submitKeyGroupJoinPush(@Body() body: KeyGroupJoinPushBodyDto) {
    // The PushSecret of `userId:deviceId` is proven by `PushSecretGuard`, first on this route.
    const userId = sanitizeQueryValue(body.userId ?? '', 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId ?? '', 'deviceId');
    return this.messagingService.submitKeyGroupJoinForPush(
      {
        groupId: (body.groupId as string | undefined) ?? '',
        deviceId,
        senderId: userId,
        baseEpoch: body.baseEpoch,
        proto: body.proto,
        groupInfo: body.groupInfo,
      },
      userId
    );
  }

  /**
   * Sends a queued outbound MLS message (text/reply) on behalf of a device whose app is killed.
   * Called by the Android background service after encrypting the proto against the live epoch via
   * Rust JNI (nativeSendMessageBackground). `proto` is base64(raw MLS ciphertext); recipients are
   * resolved from the group membership (same fan-out + push as the gateway send path).
   * Auth: PushSecret (no JWT - app may be killed).
   */
  @Post('mls/push/send')
  async sendMessagePush(
    @Headers('authorization') authHeader: string,
    @Body() body: SendMessagePushBodyDto
  ) {
    const userId = sanitizeQueryValue(body.userId ?? '', 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId ?? '', 'deviceId');
    await this.verifyPushSecretAuth(authHeader, userId, deviceId);

    const groupId = sanitizeQueryValue(body.groupId ?? '', 'groupId');
    if (typeof body.proto !== 'string' || !body.proto) {
      throw new BadRequestException('proto required');
    }
    // The same rule as `POST /mls/send` (`clientSendRefusal`): the send routes relay only private
    // (application) frames; a public handshake frame goes through the commit route.
    if (isPublicMlsFrame(body.proto)) {
      this.logger.error(
        `[BG_SEND] REJECT public_frame_refused group=${groupId} sender=${userId}:${deviceId}`
      );
      throw new BadRequestException({
        error: 'public_frame_refused',
        message: 'this send is not accepted',
      });
    }

    const traceId = `bg-send-${crypto.randomUUID().slice(0, 8)}`;
    this.logger.log(
      `[BG_SEND][${traceId}] START group=${groupId} sender=${userId}:${deviceId} msg=${body.messageId ?? 'none'} silent=${body.silent ?? false} durable=${body.durable ?? !(body.silent ?? false)}`
    );

    // Both flags flow through from the outbox mirror, because the server sees only the E2E
    // ciphertext and can infer neither: `silent` keeps a control event (delete/reaction/read) from
    // notifying the recipient, `durable` decides whether it gets a copy in the shared log. A
    // background-sent mutation must be as durable as a foreground one, or which path happened to
    // deliver it would decide whether an absent device can ever learn about it.
    const result = await this.messagingService.sendMessage({
      proto: body.proto,
      groupId,
      senderId: userId,
      senderDeviceId: deviceId,
      silent: body.silent ?? false,
      durable: body.durable,
      // The hint of a reaction placement, as on `POST /mls/send`: the same stored fact decides who
      // rings, whichever path sent the frame.
      ...(body.notifyUserId ? { notifyUserId: body.notifyUserId } : {}),
      // THE ID A RESEND REPEATS. A native drain reads an answer past its 10 s read timeout as a
      // failure and sends the same message again under this id, a fresh ciphertext each time; the
      // service stores it once and answers the repeat with the first copy's receive time
      // (`claimSentFrame`), so the sender's retry can never reach a receiver twice.
      messageId: body.messageId,
    });

    this.logger.log(`[BG_SEND][${traceId}] DONE queued=${result.queued} sent=${result.sent}`);
    // `receivedAt` as on the foreground route: the instant every recipient's copy is dated by. The
    // native senders do not store it yet, so a copy they sent stays undated on the sender's side
    // (history-reconciliation, "A Remove holds against a later re-add").
    return {
      status: 'sent',
      queued: result.queued,
      sent: result.sent,
      receivedAt: result.receivedAt,
    };
  }
}
