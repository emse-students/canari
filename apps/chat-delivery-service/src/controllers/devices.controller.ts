import { parseSelfConversationVersion } from '../utils/self-conversation';
import { parseComposedTitlesVersion } from '../utils/device-composed-titles';
import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Headers,
  BadRequestException,
  NotFoundException,
  UseGuards,
  Logger,
  ForbiddenException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, MoreThanOrEqual, DataSource, EntityManager, In, Not } from 'typeorm';
import * as crypto from 'crypto';
import {
  KeyPackage,
  KEY_PACKAGE_LIFETIME_DAYS,
  lastResortDeadline,
} from '../entities/key-package.entity';
import { OneTimeKeyPackage, usableOneTimePackage } from '../entities/one-time-key-package.entity';
import { parseNotificationState, parsePushOutcome, pushPresenceLine } from '../utils/push-coverage';
import { GroupMember } from '../entities/group-member.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { writePendingSeats } from '../utils/group-membership';
import { PushToken } from '../entities/push-token.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { MessagingService } from '../services/messaging.service';
import { poolIsLow, routesKeyPackagesLow } from '../utils/key-packages-low';
import { DeviceSignatureKeysService } from '../services/device-signature-keys.service';
import {
  sanitizeIdentityValue,
  sanitizeQueryValue,
  sanitizeOptionalDeviceName,
  sanitizeOptionalDeviceOs,
  sanitizeOptionalNotAfter,
  sanitizeOptionalDeviceAppVersion,
  assertCallerOwnsUserId,
} from '../utils/sanitize';
import {
  RETENTION_WINDOW_MS,
  MAX_DEVICES_PER_USER,
  DEVICE_ENROLMENT_GRACE_MS,
} from '../retention.constants';
import { resolveUserDisplayName } from '../utils/display-name';
import {
  activeRevocationWhere,
  revocationReasonOf,
  revokedDeviceRefusal,
} from '../utils/revocation';
import { banAndPurgeDevice } from '../utils/device-ban';
import { parseSessionId } from '../utils/session-id';
import { RepeatCounter } from '../utils/log-repeat';
import {
  DeviceSessionsNotEndedError,
  SessionBindingUnknownError,
  endDeviceSessions,
  sessionBoundDevice,
} from '../internal/device-sessions';
import type { RevocationReason } from '../entities/revoked-device.entity';
import { RefusalCode } from '../utils/refusal-codes';
import { takeEnrolmentLock, upsertDeviceKeyPackage } from '../utils/device-key-package';
import {
  KEY_PACKAGE_KIND_FILTER_ENV,
  mayServeKeyPackage,
  readKeyPackageKindFilter,
} from '../utils/key-package-kind';
import { RouteParams } from '../common/route-params';
import {
  PruneDevicePrekeysBodyDto,
  RegisterDeviceBodyDto,
  RegisterPrekeysBodyDto,
  UpdateDeviceMetadataBodyDto,
} from './devices-bodies.dto';

/**
 * Why a device cannot be handed a KeyPackage right now - and whether that is for ever.
 *
 * `revoked` is final. `unregistered` means nothing was ever published for this user/device pair.
 * `expired` is TEMPORARY and is the one worth naming: the device repairs itself on its next
 * connection (`heldLastResortKeyPackage` refuses to offer an elapsed package, so the round falls
 * through to a fresh mint), and `registerDevice` then re-creates the pending membership for every
 * group its owner is already in.
 */
export type KeyPackageRefusal = 'revoked' | 'unregistered' | 'expired' | 'kind_unsupported';

/** Either a package to serve, or {@link KeyPackageRefusal} saying why there is none. */
export type KeyPackageResolution = { keyPackage: string } | { refusal: KeyPackageRefusal };

/** Device registration, key packages, device metadata, and device deletion. */
@RouteParams({ userId: 'opaque', deviceId: 'opaque' })
@Controller()
export class DevicesController {
  private readonly logger = new Logger(DevicesController.name);
  /** Serves of each device's current empty-pool episode, see {@link getDeviceKeyPackage}'s claim. */
  private readonly emptyPoolEpisodes = new RepeatCounter();
  /** Serves of each device's current "only held-back rows are left" episode (kind filter ON). */
  private readonly heldBackEpisodes = new RepeatCounter();
  /**
   * Whether a package lacking the conversation-kind capability is held back
   * (`readKeyPackageKindFilter`). OFF in production until the client gate opens: ON, an old package
   * is never handed to an adder, so a marked group's Add cannot meet one.
   */
  private readonly kindFilterOn = readKeyPackageKindFilter(
    process.env[KEY_PACKAGE_KIND_FILTER_ENV],
    this.logger
  );
  /** How many one-time rows a claim reads to find one the filter serves ({@link servableOneTimePackages}). */
  private static readonly KIND_FILTER_CLAIM_BATCH = 50;

  constructor(
    @InjectRepository(KeyPackage)
    private keyPackageRepo: Repository<KeyPackage>,
    @InjectRepository(OneTimeKeyPackage)
    private oneTimeKeyPackageRepo: Repository<OneTimeKeyPackage>,
    @InjectRepository(GroupMember)
    private groupMemberRepo: Repository<GroupMember>,
    @InjectRepository(DeviceGroupMembership)
    private deviceGroupRepo: Repository<DeviceGroupMembership>,
    @InjectRepository(PushToken)
    private pushTokenRepo: Repository<PushToken>,
    @InjectRepository(RevokedDevice)
    private revokedDeviceRepo: Repository<RevokedDevice>,
    private readonly dataSource: DataSource,
    private readonly messagingService: MessagingService,
    private readonly deviceSignatureKeys: DeviceSignatureKeysService
  ) {}

  /**
   * Counts the devices of `userId` that are ALIVE, which is what {@link MAX_DEVICES_PER_USER}
   * bounds. `excludeDeviceId` is the device being registered: it is already paid for and must not
   * refuse itself.
   *
   * A device is alive when it holds an ACTIVE group membership or a push token - the two facts the
   * server holds that are written as a consequence of the device working, and the two that cost the
   * resource the cap exists for. Anything else it enrolled within
   * {@link DEVICE_ENROLMENT_GRACE_MS} still counts, so a burst of registrations cannot mint rows
   * without bound before any of them has had to prove anything.
   *
   * WHAT THIS REPLACES, and why the old rule could not be repaired in place: it counted
   * `key_package` rows inside the 90-day retention window, so the number it compared against the
   * limit was the account's ENROLMENT ATTEMPTS, not its devices. Every failed enrolment made the
   * next one likelier to be refused, which is the wrong direction for a defence - and on production
   * it had exactly one victim, an account whose fifteen enrolments carried zero memberships and
   * zero push tokens (2026-09-12).
   *
   * `updatedAt` on either table is deliberately NOT consulted. A liveness clock must be written by
   * the thing whose liveness it measures, and both of those are written by whatever last touched
   * the row - the server included.
   *
   * Read through `m`, the registration's transaction, which holds the enrolment lock: through the
   * injected repository it took a second pool connection while the lock was held.
   */
  private async countLiveDevices(
    m: EntityManager,
    userId: string,
    excludeDeviceId: string
  ): Promise<number> {
    const graceCutoff = new Date(Date.now() - DEVICE_ENROLMENT_GRACE_MS);
    const rows = await m
      .getRepository(KeyPackage)
      .createQueryBuilder('kp')
      .select('COUNT(DISTINCT kp."deviceId")', 'n')
      .where('kp."userId" = :userId', { userId })
      .andWhere('kp."deviceId" != :excludeDeviceId', { excludeDeviceId })
      .andWhere(
        `(kp."createdAt" >= :graceCutoff
          OR EXISTS (SELECT 1 FROM dm_device_group_memberships m
                      WHERE m."userId" = kp."userId" AND m."deviceId" = kp."deviceId"
                        AND m.status = 'active')
          OR EXISTS (SELECT 1 FROM push_token p
                      WHERE p."userId" = kp."userId" AND p."deviceId" = kp."deviceId"))`,
        { graceCutoff }
      )
      .getRawOne<{ n: string }>();
    return Number(rows?.n ?? 0);
  }

  /**
   * Refuses a device-creating call for an id under an active ban, with the refusal typed by WHO
   * banned it ({@link revokedDeviceRefusal}). The one check `register-device` and the prekey upload
   * share, so the two can never disagree on what a banned id may still publish.
   */
  private async refuseRevokedDevice(userId: string, deviceId: string, scope: string) {
    const revoked = await this.revokedDeviceRepo.findOne({
      where: activeRevocationWhere({ userId, deviceId }),
    });
    if (!revoked) return;
    const reason = revocationReasonOf(revoked);
    this.logger.warn(
      `[${scope}] REFUSED revoked device user=${userId} device=${deviceId} reason=${reason}` +
        (revoked.reason === null ? ' (ban predates the recorded reason - read as owner)' : '')
    );
    throw new ForbiddenException(revokedDeviceRefusal(reason));
  }

  private makeTraceId(scope: string): string {
    return `${scope}-${crypto.randomUUID().slice(0, 8)}`;
  }

  /**
   * Pops one usable OTKP for a device, or returns the static registration KeyPackage.
   *
   * **THE THREE WAYS THIS ANSWERS "NO" ARE THREE DIFFERENT FACTS, SO IT RETURNS WHICH ONE.** It
   * used to return `null` for all of them, and every caller past this point could then only say
   * "not found" - which is how a device holding an elapsed package came to be reported to its
   * inviter as DEREGISTERED, and acted on as one. A distinction carried in prose is a distinction
   * exactly one call site will make; this one is carried as a type, from where it is known.
   *
   * The three differ in what the caller may expect next, which is the whole reason to tell them
   * apart: `revoked` is final, `unregistered` means nothing was ever published for this pair, and
   * `expired` is TEMPORARY - the device mints a fresh package and re-registers on its next
   * connection, and `registerDevice` re-creates the pending membership for every group its owner is
   * already in.
   *
   * THE STATIC ROW IS SERVED TO EVERY CALLER, UNCHANGED, UNTIL THE DEVICE RECONNECTS - which is
   * why the client mints it with the MLS `last_resort` extension (`mintKeyPackages`). An ordinary
   * KeyPackage loses its private bundle at the first Welcome built on it, so before 2026-09-06 the
   * second peer served this row built a Welcome the device could never process: ten groups
   * re-added at once on a Mi 9T produced one join and nineteen `NoMatchingKeyPackage` refusals,
   * and the device re-asked for a Welcome for ever. See
   * `frontend/mls-core/tests/last_resort_key_package.rs`.
   *
   * **`peek` READS, IT NEVER CLAIMS** (2026-11-06). A caller that only asks whether the device is
   * published - the device itself, before each external join - used to pop one of its own one-time
   * packages per question and throw it away: a device retrying a handful of unjoinable groups on the
   * recovery cadence drained its whole pool, and every peer was then served the static row
   * (`docs/wiki/protocols/key-package-pool.md`). A peek claims no one-time row and refuses exactly
   * when a claim would: `revoked`, `unregistered`, and `expired` only when the static row elapsed
   * AND no usable one-time package is left (it COUNTS them, it never takes one). Its package is the
   * static row, a presence answer - elapsed in that one case, so no caller may build a Welcome on
   * it; an adder claims.
   */
  private async resolveKeyPackagePayloadForDevice(
    userId: string,
    deviceId: string,
    mode: 'claim' | 'peek' = 'claim'
  ): Promise<KeyPackageResolution> {
    const revoked = await this.revokedDeviceRepo.findOne({
      where: activeRevocationWhere({ userId, deviceId }),
    });
    if (revoked) return { refusal: 'revoked' };

    const device = await this.keyPackageRepo.findOne({
      where: { userId, deviceId },
    });
    if (!device) return { refusal: 'unregistered' };

    if (mode === 'peek') {
      // JUDGED AS THE CLAIM JUDGES IT, or the roster disagrees with the adder: a device whose static
      // row elapsed while it still holds a usable one-time package is served one by a claim, so a
      // peek must list it too - left out, the device panel could neither show nor revoke it, and the
      // client's pre-claim marker was written without it. Only the elapsed case pays the count.
      const deadline = lastResortDeadline(device);
      if (this.kindFilterOn) {
        // JUDGED AS THE CLAIM JUDGES IT: the static row must list the type, or a one-time package
        // that does must be left. Said as its own refusal, never as `expired`.
        const staticServed =
          !deadline && this.servesUnderFilter(device.keyPackage, userId, deviceId);
        const oneTimeServed = staticServed
          ? 0
          : (await this.servableOneTimePackages(userId, deviceId)).servable.length;
        this.logger.debug(
          `[KP] peek ${userId}/${deviceId} under the kind filter - static served=${staticServed}, ` +
            `servable one-time=${oneTimeServed}`
        );
        if (staticServed || oneTimeServed > 0) return { keyPackage: device.keyPackage };
        return { refusal: deadline ? 'expired' : 'kind_unsupported' };
      }
      const usable = deadline ? await this.countUsableOneTimePackages(userId, deviceId) : 0;
      const published = !deadline || usable > 0;
      this.logger.debug(
        `[KP] peek ${userId}/${deviceId} - ${
          deadline ? `static row elapsed, ${usable} usable one-time package(s)` : 'published'
        }, none claimed`
      );
      return published ? { keyPackage: device.keyPackage } : { refusal: 'expired' };
    }

    // THE KIND FILTER READS WITHOUT A LOCK, THEN LOCKS ONE ROW AT A TIME. A locked batch
    // (`LIMIT 50 ... FOR UPDATE SKIP LOCKED`) would hold fifty rows until commit while deleting one, so
    // N concurrent claimers of one device (`registerDevice` re-creates N pending memberships at once)
    // would see zero rows and be served the static row with a false "pool EMPTY". Here the servable ids
    // are picked first, and each claimer locks the first one nobody else holds.
    const filtered = this.kindFilterOn
      ? await this.servableOneTimePackages(userId, deviceId)
      : null;
    const otkp = await this.dataSource.transaction(async (manager) => {
      if (filtered) {
        for (const candidate of filtered.servable) {
          const taken = await manager
            .getRepository(OneTimeKeyPackage)
            .createQueryBuilder('otkp')
            .where('otkp.id = :id', { id: candidate.id })
            .andWhere(usableOneTimePackage('otkp'))
            .setLock('pessimistic_write')
            .setOnLocked('skip_locked')
            .getOne();
          if (taken) {
            await manager.delete(OneTimeKeyPackage, taken.id);
            return taken;
          }
          this.logger.debug(
            `[KP] servable one-time row of ${userId}/${deviceId} is taken by a concurrent claim - trying the next`
          );
        }
        return null;
      }
      const query = manager
        .getRepository(OneTimeKeyPackage)
        .createQueryBuilder('otkp')
        .where('otkp.userId = :userId AND otkp.deviceId = :deviceId', {
          userId,
          deviceId,
        })
        // AN ELAPSED PACKAGE IS NOT A PACKAGE, and serving one used to cost the row as well as the
        // join: the DELETE below runs whether or not the peer can use what it was handed, so 171
        // aged rows in front of a valid one meant the valid one was reached on the 171st attempt.
        // AND THERE IS NO "UNKNOWN" ARM LEFT, which is what this used to have: it read
        // `notAfter IS NULL OR notAfter > now()`, on the ground that a NULL was a pre-024 row and
        // meant "not known to be expired". Migration 024 backfilled those, and 577 fresh NULLs were
        // back within two days - clients below 0.18.10 published bare base64 with no date (a shape
        // refused since `minClientVersion` 1.2.7; the NULLs they wrote remain). The bound below is
        // the same arithmetic the backfill proved exact for THIS table, whose rows are inserted once
        // and never updated, so every row now answers the question whether or not a client spoke.
        .andWhere(usableOneTimePackage('otkp'))
        // NEAREST TO EXPIRY FIRST, which is only correct now that the line above excludes the
        // elapsed ones: of the packages that can still be used, spending the shortest-lived first
        // is what stops it elapsing unused. `createdAt ASC` said the same thing by proxy and said it
        // wrong, because it could not tell "oldest" from "already dead".
        .orderBy('otkp."notAfter"', 'ASC', 'NULLS LAST')
        .addOrderBy('otkp.createdAt', 'ASC')
        .limit(1)
        // typeorm 1.0 removed 'pessimistic_partial_write' mode: express
        // FOR UPDATE SKIP LOCKED via setLock('pessimistic_write') + setOnLocked.
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked');
      const found = await query.getOne();
      if (found) {
        await manager.delete(OneTimeKeyPackage, found.id);
        return found;
      }
      return null;
    });

    // A CLAIM THAT LEAVES THE POOL LOW TELLS ITS DEVICE, which refills now rather than at its next
    // connection - the empty serve below included, since that claim is the one that matters most.
    // Best-effort and never in the way of the answer - NOT AWAITED, so the count and the publish never
    // delay the claim; `signalIfPoolLow` catches and logs its own failures. A device that misses it
    // refills on connecting.
    void this.signalIfPoolLow(userId, deviceId, device.deviceAppVersion);

    // AN EMPTY POOL IS A FACT SOMEBODY SHOULD KNOW, not just a branch. It means this device is
    // being added faster than it reconnects to replenish, or that its client stopped replenishing
    // at all - and the second is invisible from here in any other way. The fallback is correct
    // (it is reusable by construction), so this accuses the pool, not the join.
    //
    // SAID ONCE PER EMPTY EPISODE, THEN AT EACH POWER OF TEN (1, 10, 100 ...): one device was served
    // empty 176 times in one night, one line each, and a rate is not read a line at a time. An
    // episode ends the moment a claim finds a package again (`emptyPoolEpisodes.end`), so the next
    // time the device runs dry it is reported afresh. No clock decides it: the count does, and the
    // count a line carries is the serves of THIS episode, so a device that stays empty still shows.
    const episode = `${userId}/${deviceId}`;
    if (!otkp && filtered && filtered.heldBack > 0) {
      // NOT AN EMPTY POOL: rows are left and the filter holds them back (they lack the capability).
      // Named as such, rate-limited like the empty episode, so the line says what is true.
      const serves = this.heldBackEpisodes.hit(episode);
      const line =
        `[KP] ${filtered.heldBack} one-time package(s) of ${episode} lack the conversation-kind ` +
        `capability and are held back by the kind filter - serving the static row if it lists it`;
      if (serves !== null) this.logger.warn(`${line} (serve #${serves} of this episode)`);
      else this.logger.debug(`${line} - repeat serve not printed`);
    } else if (!otkp) {
      const serves = this.emptyPoolEpisodes.hit(episode);
      if (serves !== null) {
        this.logger.warn(
          `[KP] one-time pool EMPTY for ${episode} - serving the static last-resort row ` +
            `(serve #${serves} of this empty episode)`
        );
      } else {
        this.logger.debug(
          `[KP] one-time pool still EMPTY for ${episode} - repeat serve not printed`
        );
      }
    } else if (this.emptyPoolEpisodes.end(episode)) {
      this.logger.log(`[KP] one-time pool of ${episode} serves again - empty episode over`);
    }
    if (otkp) this.heldBackEpisodes.end(episode);
    if (otkp) return { keyPackage: otkp.keyPackage };

    // AND A REFUSAL IS AN ANSWER, WHERE A DEAD PACKAGE IS NOT. Serving a last-resort row the server
    // KNOWS has elapsed puts the adder into a loop it cannot see the end of: the joiner rejects it
    // with `LifetimeError(Expired)`, the invitation is neither satisfied nor abandoned, and it
    // retries on every launch for ever - measured on production 2026-09-16, on both boots of one
    // export, four requests and a crypto round each time. Returning null makes the endpoint 404, so
    // the adder gets something it can act on. Nothing here can conjure a valid package for a device
    // that has not connected since its own elapsed; what it can do is stop pretending.
    //
    // AND IT MUST NOT NEED THE CLIENT'S PERMISSION TO SAY SO, which is what this used to be: the
    // test was `device.notAfter && ...`, and `notAfter` is written ONLY at `register-device`. On
    // 2026-09-18, 683 of 719 rows on production were NULL, so 95% of devices were exempt from this
    // refusal entirely - among them one caught in a user's console export serving a package 3.88
    // days dead, the join failing with `LifetimeError(Expired)` on every launch. `lastResortDeadline`
    // adds the arm that needs no report: the package is at least as old as the row, so a `createdAt`
    // more than one lifetime back proves it elapsed. Three rows on production, and that device is
    // one of them.
    const deadline = lastResortDeadline(device);
    if (deadline) {
      this.logger.warn(
        `[KP] last-resort EXPIRED for ${userId}/${deviceId} (${deadline.reason}=${deadline.at.toISOString()})` +
          ' - refusing rather than serving a package no peer can build a Welcome on'
      );
      return { refusal: 'expired' };
    }
    // THE STATIC ROW IS HELD BACK TOO, when the filter is on and it lacks the capability: serving it
    // would hand an adder a package a marked group refuses. A refusal is an answer (a 404 naming
    // `kind_unsupported`), and the device republishes a current one on its next connection.
    if (this.kindFilterOn && !this.servesUnderFilter(device.keyPackage, userId, deviceId)) {
      this.logger.warn(
        `[KP] static row of ${userId}/${deviceId} lacks the conversation-kind capability - refusing (kind filter on)`
      );
      return { refusal: 'kind_unsupported' };
    }
    return { keyPackage: device.keyPackage };
  }

  @UseGuards(HeaderAuthGuard)
  @Post('mls/register-device')
  /** Registers a new device (KeyPackage + deviceId) on the server. */
  async registerDevice(
    @Body() body: RegisterDeviceBodyDto,
    @Headers('x-user-id') headerUserId?: string
  ) {
    // IDENTITIES, not query values: this path creates a KeyPackage and a `pending` membership in
    // every group the user is in, so a placeholder accepted here becomes addressable and can then
    // be vouched `active` (see `sanitizeIdentityValue`).
    const userId = sanitizeIdentityValue(body.userId, 'userId');
    const deviceId = sanitizeIdentityValue(body.deviceId, 'deviceId');
    // A device may only register under its own account (audit S2): binding to the HMAC-bound
    // x-user-id prevents an attacker from registering a device under a victim's userId, which
    // would auto-provision pending memberships for the victim's groups and phish Welcomes. NO
    // PLATFORM-ADMIN EXEMPTION (owner, 2026-11-02): a device registered under somebody else is
    // routed into every one of their conversations.
    assertCallerOwnsUserId(headerUserId, userId, 'Cannot register a device for another user');
    // A deleted device is denylisted for good, and `resolveDeviceId` deliberately restores the
    // SAME id after a reinstall - so without this check the row is written, 200 is returned, and
    // the device is then filtered out of getUserDevices and resolves to a null KeyPackage
    // forever: registered, invisible, never invitable, with no error anywhere. Refusing here is
    // what makes revocation mean something - and the refusal says WHO banned the id, because the
    // client's cure differs: a fresh id for an id its own install retired, a wipe for a device its
    // owner revoked (`refuseRevokedDevice`).
    await this.refuseRevokedDevice(userId, deviceId, 'REGISTER_DEVICE');

    if (
      typeof body.keyPackage !== 'string' ||
      body.keyPackage.trim().length === 0 ||
      body.keyPackage.length > 16384
    ) {
      throw new BadRequestException('keyPackage must be a non-empty base64 string');
    }
    const keyPackagePayload = body.keyPackage;
    // THE DATE BELONGS TO THE PAYLOAD AND IS WRITTEN WITH IT, ALWAYS - including when it is null.
    // The static row is UPDATED in place, and the one case that matters is a device whose
    // last-resort package elapsed and which has therefore minted a NEW one: leaving the previous
    // date behind would refuse a package that works. `notAfter` is a property of `keyPackage`, not
    // of the row, so the two never move apart.
    const notAfter = sanitizeOptionalNotAfter(body.notAfter);
    const deviceName = sanitizeOptionalDeviceName(body.deviceName);
    const deviceOs = sanitizeOptionalDeviceOs(body.deviceOs);
    const deviceAppVersion = sanitizeOptionalDeviceAppVersion(body.deviceAppVersion);
    const pushOutcome = parsePushOutcome(body.pushOutcome);
    const notification = parseNotificationState(body.notificationState);

    const traceId = this.makeTraceId('reg-device');
    const selfConversationVersion = parseSelfConversationVersion(body.selfConversationVersion);
    const composedTitlesVersion = parseComposedTitlesVersion(body.composedTitlesVersion);
    if (notification.state === 'invalid') {
      // A client stated something outside the allowlist: stored as unknown, said once per call.
      this.logger.warn(
        `[REGISTER_DEVICE][${traceId}] NOTIFICATION_STATE_INVALID user=${userId} device=${deviceId} ` +
          `- stored as unknown`
      );
    }

    this.logger.log(
      `[REGISTER_DEVICE][${traceId}] START user=${userId} device=${deviceId} kpLen=${keyPackagePayload.length}` +
        ` notAfter=${notAfter ? notAfter.toISOString() : 'unknown'} selfConversation=${selfConversationVersion} composedTitles=${composedTitlesVersion}`
    );
    // ONE STATEMENT, NOT A READ THEN A WRITE: two registrations of one device in the same
    // millisecond both read "no row" and the second insert answered 500 on the unique pair
    // (production 2026-11-07). `upsertDeviceKeyPackage` keeps what each branch wrote - including
    // `createdAt` reset to now on a re-registration, which the device list's cutoff reads.
    // UNDER THE ACCOUNT'S ENROLMENT LOCK (`takeEnrolmentLock`): a PIN reset of the account reads its
    // devices under the same lock, so this key package is either in that read or written after the
    // reset committed - never in between, where the reset would neither purge it nor know of it.
    // THE READS THIS WRITE DEPENDS ON ARE TAKEN UNDER IT TOO (fifth review of #4486): the device cap
    // and the one-owner check, read before the lock, decided on rows a reset committing in between
    // had already purged. Read once the lock is held, they see every committed purge (the reset
    // that held the lock committed before it was granted); a refusal rolls this transaction back,
    // nothing written. EVERY READ AND WRITE GOES THROUGH `m` (sixth review of #4486): through an
    // injected repository each took a SECOND pool connection while the lock was held, so N
    // registrations waiting on one account's lock could hold 2N connections and starve the pool.
    const { inserted: isNew } = await this.dataSource.transaction(async (m) => {
      await takeEnrolmentLock(m, userId);
      // Enforce the per-user device limit (M5) against LIVE devices - see countLiveDevices for what
      // that means and why the old row count was the wrong quantity. The device being registered is
      // excluded: re-registering an id the account already holds adds nothing, and counting it
      // refused exactly the devices that were already paid for.
      const deviceCount = await this.countLiveDevices(m, userId, deviceId);
      if (deviceCount >= MAX_DEVICES_PER_USER) {
        // A REFUSAL NOBODY COULD SEE. Until 2026-08-28 this threw a bare sentence and logged nothing at
        // all - it fired BEFORE the `[REGISTER_DEVICE] START` line, so a full account produced a
        // 400 with no server trace and a client console reading "welcome_request deferred to next
        // connection". A device in that state holds a session, has no KeyPackage, is refused
        // `[MEMBERSHIP_ACTIVE] reason=no_key_package` in every group, and can never heal. It cost a
        // whole HEAL rung a night and was written up as a product defect that did not exist.
        //
        // THE CODE IS THE POINT, not the message: a 400 here is terminal (the account must lose a
        // device first) while other 400s and every 5xx are retryable, and a client must not tell those
        // apart by reading prose - `DEVICE_LIMIT_REACHED` is what `DeviceLimitReachedError` is thrown on.
        this.logger.warn(
          `[REGISTER_DEVICE] REFUSED device cap user=${userId} device=${deviceId} live=${deviceCount}/${MAX_DEVICES_PER_USER}`
        );
        throw new BadRequestException({
          code: RefusalCode.DEVICE_LIMIT_REACHED,
          message: `Maximum ${MAX_DEVICES_PER_USER} devices per user reached. Delete an unused device in Settings first.`,
          max: MAX_DEVICES_PER_USER,
        });
      }

      // ONE OWNER PER DEVICE ID. The table is unique on the pair, yet memberships, commits and the
      // fan-out name a device by its id, so an id held by two accounts would let one stand in for the
      // other's. A client mints its id per account (`resolveDeviceId`), so only a forged registration
      // lands here - 0 shared ids on production, 2026-10-22.
      const heldElsewhere = await m.getRepository(KeyPackage).findOne({
        where: { deviceId, userId: Not(userId) },
        select: { id: true },
      });
      if (heldElsewhere) {
        this.logger.warn(
          `[REGISTER_DEVICE] REFUSED device_id_taken user=${userId} device=${deviceId}`
        );
        throw new ConflictException({
          error: 'device_id_taken',
          message: 'this device id is registered to another account',
        });
      }
      await this.deviceSignatureKeys.record(
        userId,
        deviceId,
        [keyPackagePayload],
        'register-device',
        m
      );
      return upsertDeviceKeyPackage(
        m,
        {
          userId,
          deviceId,
          keyPackage: keyPackagePayload,
          notAfter,
          deviceName,
          deviceOs,
          deviceAppVersion,
          pushOutcome: pushOutcome === 'unstated' ? null : pushOutcome,
          // unknown and invalid are NULL: nothing stated is never read as granted.
          notificationState:
            notification.state === 'unknown' || notification.state === 'invalid'
              ? null
              : notification.state,
          notificationChannels: notification.channels,
          selfConversationVersion,
          composedTitlesVersion,
        },
        crypto.randomUUID()
      );
    });

    // Create pending DeviceGroupMembership entries for all groups this user
    // already belongs to.  Without this, getPendingInvitations on other
    // devices won't see the new device and will never send it a Welcome.
    // INSERT … ON CONFLICT DO NOTHING tolerates concurrent registerDevice calls. The roster read
    // below only NAMES the candidates: each seat is written under its group's seat lock, against a
    // roster re-read there (`writePendingSeats`), so a removal racing this registration never
    // leaves a pending seat behind for a person it removed.
    const userGroups = await this.groupMemberRepo.find({ where: { userId } });
    const groupIds = [...new Set(userGroups.map((gm) => gm.groupId))];
    let pendingGroups = 0;
    for (const groupId of groupIds) {
      const outcome = await writePendingSeats(
        this.deviceGroupRepo.manager,
        groupId,
        userId,
        [deviceId],
        false
      );
      if (outcome === 'written') {
        pendingGroups += 1;
      } else {
        this.logger.log(
          `[REGISTER_DEVICE][${traceId}] NO_PENDING_SEAT group=${groupId} user=${userId} ` +
            `device=${deviceId} reason=${outcome}`
        );
      }
    }

    this.logger.log(
      `[REGISTER_DEVICE][${traceId}] DONE user=${userId} device=${deviceId} isNew=${isNew} pendingGroups=${pendingGroups}`
    );
    // WHETHER THIS DEVICE CAN BE WOKEN, answered on the call it makes at every unlock and key-package
    // renewal: the `push_token` row is the fact, and the client re-registers on `false` instead of
    // trusting its own copy of it (`reconcilePushRegistration`). A row missing from a phone is said
    // here with what the device states its last attempt came to - see `utils/push-coverage.ts`.
    // A LOOKUP THAT FAILED IS NOT AN ANSWER, and it must not cost the registration it follows: the
    // device is answered `null` (unknown), which the client reads as "do not re-drive".
    let pushRegistered: boolean | null;
    try {
      pushRegistered = await this.pushTokenRepo.existsBy({ userId, deviceId });
    } catch (e) {
      pushRegistered = null;
      this.logger.error(
        `[PUSH_MISSING] user=${userId} device=${deviceId} the push row lookup FAILED - answered ` +
          `unknown, nothing re-driven: ${e instanceof Error ? e.message : String(e)}`
      );
    }
    if (pushRegistered !== null) {
      const presence = pushPresenceLine({
        userId,
        deviceId,
        deviceOs,
        build: deviceAppVersion,
        held: pushRegistered,
        outcome: pushOutcome,
      });
      if (presence) this.logger[presence.level](presence.line);
    }
    return { status: 'registered', push: { registered: pushRegistered } };
  }

  @UseGuards(HeaderAuthGuard)
  @Post('mls/register-device/prekeys')
  /** Bulk-uploads one-time prekeys for the current device. */
  async registerDevicePrekeys(
    @Body() body: RegisterPrekeysBodyDto,
    @Headers('x-user-id') headerUserId?: string
  ) {
    const userId = sanitizeQueryValue(body.userId, 'userId');
    const deviceId = sanitizeQueryValue(body.deviceId, 'deviceId');
    // Prekeys may only be uploaded for the caller's own account (audit S2), a global admin included
    // (owner, 2026-11-02): a package published under somebody else is the key their next Add uses.
    assertCallerOwnsUserId(headerUserId, userId, 'Cannot upload prekeys for another user');

    // THE SAME REFUSAL AS `register-device`, for the same id: a banned device publishing a pool of
    // one-time packages would hand peers packages for a device no Welcome may reach.
    await this.refuseRevokedDevice(userId, deviceId, 'REGISTER_PREKEYS');

    if (!Array.isArray(body.keyPackages) || body.keyPackages.length === 0) {
      throw new BadRequestException('keyPackages must be a non-empty array');
    }
    if (body.keyPackages.length > 200) {
      throw new BadRequestException('keyPackages must not exceed 200 items');
    }

    // ONE SHAPE: `[{ keyPackage, notAfter }, ...]`, because the server does not read the lifetime
    // out of the package and so cannot tell an elapsed one from a fresh one. The bare
    // `["base64", ...]` of clients before 0.18.10 is refused since `minClientVersion` 1.2.7.
    const parsed = body.keyPackages.map((entry) => {
      if (typeof entry !== 'object' || entry === null) {
        throw new BadRequestException('Each keyPackages entry must be { keyPackage, notAfter }');
      }
      const { keyPackage, notAfter } = entry as { keyPackage?: unknown; notAfter?: unknown };
      if (typeof keyPackage !== 'string' || keyPackage.length === 0 || keyPackage.length > 16384) {
        throw new BadRequestException('Each keyPackage must be a non-empty base64 string');
      }
      return { keyPackage, notAfter: sanitizeOptionalNotAfter(notAfter) };
    });

    // AND AN ENTRY WITH NO READABLE DATE IS NOT A REASON TO STORE A NULL, which is what migration 024
    // already proved: for THIS table `createdAt + 84 days` reconstructs the lifetime exactly, since
    // rows are inserted once and never updated, and that is how the migration backfilled every row
    // that predated it. Leaving the column NULL on new inserts meant the backfill drained and then
    // refilled - 577 undated rows on production on 2026-09-18, every one of them written AFTER the
    // migration - and each is a row the resolver cannot judge for the next 84 days. The same
    // arithmetic applied at insert keeps the column total, so the serving filter needs no NULL arm.
    // It rounds against us by however long the package sat before publication, which is the exact
    // approximation the migration accepted for the same reason: a package is minted to be published.
    // `key_package` gets no equivalent - see `lastResortDeadline` for why that row is different.
    await this.deviceSignatureKeys.record(
      userId,
      deviceId,
      parsed.map((kp) => kp.keyPackage),
      'prekeys'
    );
    const assumedNotAfter = new Date(Date.now() + KEY_PACKAGE_LIFETIME_DAYS * 86_400_000);
    const rows = parsed.map((kp) =>
      this.oneTimeKeyPackageRepo.create({
        userId,
        deviceId,
        keyPackage: kp.keyPackage,
        notAfter: kp.notAfter ?? assumedNotAfter,
      })
    );
    await this.oneTimeKeyPackageRepo.save(rows);
    // `undated=N` ABOVE ZERO IS A DEFECT SIGNAL, not a fleet measurement: every admitted client sends
    // `notAfter` with each entry, so a current client sent an object without a readable date. The
    // rows are still stored (dated from the insert above), and the line says which device to find.
    const undated = parsed.filter((kp) => kp.notAfter === null).length;
    const line = `[REGISTER_PREKEYS] user=${userId} device=${deviceId} count=${rows.length} undated=${undated}`;
    if (undated > 0)
      this.logger.warn(`${line} - an admitted client sent entries with no readable notAfter`);
    else this.logger.log(line);
    return { status: 'registered', count: rows.length };
  }

  @UseGuards(HeaderAuthGuard)
  @Patch('mls/devices/:userId/:deviceId/metadata')
  /** Updates device display metadata (name, OS, app version). */
  async updateDeviceMetadata(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string,
    @Body() body: UpdateDeviceMetadataBodyDto,
    @Headers('x-user-id') headerUserId?: string
  ) {
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    // A device's metadata may only be edited by its owner (audit S4): the userId is a path
    // param, so without this binding any authenticated user could rewrite another user's
    // device name/OS. No admin exemption (owner, 2026-11-02).
    assertCallerOwnsUserId(headerUserId, safeUserId, 'Cannot update another user device metadata');
    const deviceName = sanitizeOptionalDeviceName(body.deviceName);
    const deviceOs = sanitizeOptionalDeviceOs(body.deviceOs);
    const deviceAppVersion = sanitizeOptionalDeviceAppVersion(body.deviceAppVersion);

    const notification =
      body.notificationState === undefined ? null : parseNotificationState(body.notificationState);
    if (notification?.state === 'invalid' || notification?.state === 'unknown') {
      // STATED and unreadable: a current client sent it, so the caller is told - unlike
      // register-device, where an old client's silence is ordinary.
      this.logger.warn(
        `[DEVICE_METADATA] NOTIFICATION_STATE_INVALID user=${safeUserId} device=${safeDeviceId}`
      );
      throw new BadRequestException('notificationState is not readable');
    }

    if (
      deviceName === undefined &&
      deviceOs === undefined &&
      deviceAppVersion === undefined &&
      notification === null
    ) {
      throw new BadRequestException('At least one metadata field is required');
    }

    const patch: Partial<KeyPackage> = {};
    if (deviceName !== undefined) patch.deviceName = deviceName;
    if (deviceOs !== undefined) patch.deviceOs = deviceOs;
    if (deviceAppVersion !== undefined) patch.deviceAppVersion = deviceAppVersion;
    if (notification) {
      patch.notificationState = notification.state;
      patch.notificationChannels = notification.channels;
    }
    // ONE `UPDATE ... WHERE`, NEVER A READ THEN A `save`: a `save` of a row read before a PIN reset,
    // a ban or an erasure deleted it INSERTS it again - a key package for a device purged, written
    // outside the enrolment lock those purges are ordered against (review of #4486). An update
    // touches only a row that is there when it runs, and a row gone answers 0 rows.
    const updated = await this.keyPackageRepo
      .createQueryBuilder()
      .update(KeyPackage)
      .set(patch)
      .where('"userId" = :userId AND "deviceId" = :deviceId', {
        userId: safeUserId,
        deviceId: safeDeviceId,
      })
      .returning(['deviceName', 'deviceOs', 'deviceAppVersion'])
      .execute();
    const row = (
      updated.raw as {
        deviceName: string | null;
        deviceOs: string | null;
        deviceAppVersion: string | null;
      }[]
    )[0];
    if (!row) {
      // 404, NOT 400: the request was well formed and the row is simply not there. The 400s in
      // this controller all accuse the CALLER of sending something wrong (an empty body, a
      // non-base64 key package, more than 200 ids), and one of them - the device cap - is
      // TERMINAL where the others are retryable. A client that has to tell those apart without
      // reading prose can only do it if "absent" never borrows their code.
      this.logger.log(
        `[DEVICE_METADATA] user=${safeUserId} device=${safeDeviceId} no key package row - 404`
      );
      throw new NotFoundException('Device not found');
    }
    if (notification) {
      this.logger.log(
        `[DEVICE_METADATA] user=${safeUserId} device=${safeDeviceId} notificationState=${notification.state}` +
          ` channels=${notification.channels ?? 'none'}`
      );
    }

    return {
      status: 'updated',
      deviceName: row.deviceName ?? null,
      deviceOs: row.deviceOs ?? null,
      deviceAppVersion: row.deviceAppVersion ?? null,
    };
  }

  @UseGuards(HeaderAuthGuard)
  @Get('mls/devices/:userId/:deviceId/key-package')
  /**
   * Returns one consumable KeyPackage for a specific device (invite / welcome flows).
   * Unlike the user device list, there is no 30-day cutoff - only revoked / missing devices 404.
   *
   * `?peek=1` asks whether the device is published WITHOUT claiming a package (see
   * `resolveKeyPackagePayloadForDevice`): same body, the static row as the package, and the same
   * refusals a claim would answer - `expired` only once no usable one-time package is left either.
   * A server without it ignores the query and claims, which is what every client did before - so
   * the client needs no floor and nothing falls back.
   */
  async getDeviceKeyPackage(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string,
    @Query('peek') peek?: string
  ) {
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    const resolved = await this.resolveKeyPackagePayloadForDevice(
      safeUserId,
      safeDeviceId,
      peek === '1' ? 'peek' : 'claim'
    );
    if ('refusal' in resolved) {
      // The resolver refuses in exactly three cases and the docblock above names all of them. None
      // is a malformed request - see the sibling refusal in `updateDeviceMetadata` for why "absent"
      // gets its own code here - and all three are a 404 on purpose: a 404 is the answer a caller
      // can act on, where serving a package every joiner is entitled to refuse is an invitation
      // that retries for ever.
      //
      // WHICH OF THE THREE TRAVELS IN THE BODY, because the caller does different things with them
      // and could not tell them apart. `expired` in particular is temporary and says so: the
      // inviter used to log it as "deregistered" and delete the pending membership on it.
      //
      // A NEW REASON MUST SHIP IN A CLIENT FLOOR FIRST: a client reads a reason it does not know as
      // `unrecognized` and KEEPS the invitation (retrying each sweep), so a reason added here only
      // retires anything once `minClientVersion` admits only builds that know it. Every 404 here
      // carries a reason; a 404 without one is read by the client as `unanswered` (not us).
      throw new NotFoundException({
        statusCode: 404,
        message: `No key package for device ${safeUserId}:${safeDeviceId}`,
        reason: resolved.refusal,
      });
    }
    const row = await this.keyPackageRepo.findOne({
      where: { userId: safeUserId, deviceId: safeDeviceId },
    });
    return {
      deviceId: safeDeviceId,
      keyPackage: resolved.keyPackage,
      deviceName: row?.deviceName ?? undefined,
      deviceOs: row?.deviceOs ?? undefined,
      deviceAppVersion: row?.deviceAppVersion ?? undefined,
      selfConversationVersion: row?.selfConversationVersion ?? 0,
    };
  }

  @UseGuards(HeaderAuthGuard)
  @Get('mls/devices/:userId/:deviceId/signature-keys')
  /**
   * Every MLS signature key this device has published, oldest first - what a member verifies a
   * RELAYED Graine v2 seed's endorsement against once the minter's device has left the key group's
   * tree (channel-encryption section 21).
   *
   * Any authenticated caller, like `key-package` above: the keys are read out of packages that
   * route already serves to anyone signed in, so gating this one would hide nothing. A device with
   * no key at all answers an EMPTY list rather than a 404 - "this device endorsed nothing you can
   * check" is the answer, and the reader refuses the seed on it.
   */
  async getDeviceSignatureKeys(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string
  ) {
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    // `firstSeen` dates the keys the history recorded (`firstSeenFor`); additive, so an older
    // client reading `keys` alone is unaffected.
    const [keys, firstSeen] = await Promise.all([
      this.deviceSignatureKeys.keysFor(safeUserId, safeDeviceId),
      this.deviceSignatureKeys.firstSeenFor(safeUserId, safeDeviceId),
    ]);
    return { keys, firstSeen };
  }

  @UseGuards(HeaderAuthGuard)
  @Get('mls/devices/:userId')
  /**
   * Lists all registered devices for a user, including their key packages (within the retention window).
   *
   * **WITHOUT `?peek=1` THIS CLAIMS ONE ONE-TIME PACKAGE FROM EVERY DEVICE IT LISTS** - the answer of
   * an adder that is about to add every one of them. A caller that only needs the roster (a settings
   * count, the device panel, a device's name) asks `?peek=1`: each device is judged as the
   * single-device peek judges it (`resolveKeyPackagePayloadForDevice`), its static row is the package,
   * and no one-time row is touched. Production 2026-11-06: roster reads drained every pool of one
   * account (`docs/wiki/protocols/key-package-pool.md`). A server without it ignores the query and
   * claims, as before, so the client needs no floor.
   */
  async getUserDevices(@Param('userId') userId: string, @Query('peek') peek?: string) {
    const mode = peek === '1' ? 'peek' : 'claim';
    // Only return devices seen within the retention window. Aligned with the
    // staleness / key-package retention so a still-recoverable device stays a valid
    // invite target (a device reset to stale only past the same window is otherwise
    // visible here but missing from new-group invites).
    const cutoff = new Date(Date.now() - RETENTION_WINDOW_MS);
    const registeredDevices = await this.keyPackageRepo.find({
      where: { userId, createdAt: MoreThanOrEqual(cutoff) },
      order: { createdAt: 'DESC' },
    });

    const revokedRows = await this.revokedDeviceRepo.find({
      where: activeRevocationWhere({ userId }),
    });
    const revokedSet = new Set(revokedRows.map((r) => r.deviceId));
    const activeDevices = registeredDevices.filter((d) => !revokedSet.has(d.deviceId));

    // Resolve display name once for the user (all devices share the same owner).
    const displayName = (await resolveUserDisplayName(this.dataSource.manager, userId)) || null;

    const results = await Promise.all(
      activeDevices.map(async (device) => {
        const resolved = await this.resolveKeyPackagePayloadForDevice(
          device.userId,
          device.deviceId,
          mode
        );
        // A DEVICE WITH NOTHING USABLE IS NOT AN INVITE TARGET, and dropping it here is what makes
        // the refusal reach a person: the client throws "no active device found" rather than
        // building a Welcome on an elapsed package and watching the joiner refuse it on every
        // launch. The device returns to the list by itself - it mints and re-registers on its next
        // connection, and `registerDevice` re-creates the pending membership for every group its
        // owner is already in.
        if ('refusal' in resolved) return null;
        return { ...device, keyPackage: resolved.keyPackage, displayName };
      })
    );

    return results.filter((row): row is NonNullable<typeof row> => row !== null);
  }

  @UseGuards(HeaderAuthGuard)
  @Get('mls/devices/:userId/:deviceId/revoked')
  /**
   * Says whether a device is currently denylisted.
   *
   * Exists to GATE A DESTRUCTIVE ACTION on a server fact. The `device_revoked` control frame tells
   * a connected device to wipe itself and sign out, and a frame is a message, not an authority - so
   * the client asks this over its authenticated channel before destroying anything. Cheap, one
   * indexed row, and the answer is the same one every other revocation check reads.
   */
  async isDeviceRevoked(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string,
    @Headers('x-user-id') headerUserId?: string
  ) {
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    assertCallerOwnsUserId(headerUserId, safeUserId, 'Cannot read another user devices');
    const revoked = await this.revokedDeviceRepo.findOne({
      where: activeRevocationWhere({ userId: safeUserId, deviceId: safeDeviceId }),
    });
    return { revoked: revoked !== null };
  }

  @UseGuards(HeaderAuthGuard)
  @Get('mls/devices/:userId/:deviceId/prekeys/count')
  /** Returns the count of available one-time prekeys for a device. */
  async getPrekeyCount(@Param('userId') userId: string, @Param('deviceId') deviceId: string) {
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    // PACKAGES THAT CAN BE USED, WHICH IS THE QUESTION THE CALLER ASKS. The client mints
    // `50 - count` on every connection, so counting elapsed rows as available is how a device ends
    // up with a pool of fifty that every peer is refused. Expired rows are left to the reclaim
    // rather than deleted here: a read endpoint that deletes is a surprise, and the sweep says how
    // many it took.
    const count = await this.countUsableOneTimePackages(safeUserId, safeDeviceId);
    return { count };
  }

  /**
   * Tells a device, over its socket, that a claim left its one-time pool low
   * (`KEY_PACKAGES_LOW_WATERMARK`), so it tops the pool up while connected instead of at its
   * next connection. Only a build that routes the frame is told, and that is checked before the
   * count. Fired and forgotten by the claim, so it NEVER throws: the claim's answer does not depend
   * on it, and a device that is not told refills when it next connects - a failure is logged and
   * nothing else.
   */
  private async signalIfPoolLow(
    userId: string,
    deviceId: string,
    deviceAppVersion: string | null | undefined
  ): Promise<void> {
    if (!routesKeyPackagesLow(deviceAppVersion)) return;
    try {
      // UNDER THE FILTER ONLY WHAT IT SERVES IS A PACKAGE: a pool of held-back rows is an empty one.
      const usable = this.kindFilterOn
        ? (await this.servableOneTimePackages(userId, deviceId)).servable.length
        : await this.countUsableOneTimePackages(userId, deviceId);
      if (!poolIsLow(usable)) return;
      await this.messagingService.notifyKeyPackagesLow(userId, deviceId, usable);
    } catch (e) {
      this.logger.error(
        `[KP] could not tell ${userId}/${deviceId} its pool is low - it refills at its next connection`,
        e
      );
    }
  }

  /**
   * Whether the kind filter lets `keyPackage` be served, logging the ones it holds back at debug
   * (the claim and the roster ask at every sweep; the census counts the population).
   */
  private servesUnderFilter(keyPackage: string, userId: string, deviceId: string): boolean {
    const verdict = mayServeKeyPackage(keyPackage, this.kindFilterOn);
    if (verdict === 'serve') return true;
    this.logger.debug(
      `[KP] held back for ${userId}/${deviceId}: the package ${
        verdict === 'lacks' ? 'lacks the conversation-kind capability' : 'is unreadable here'
      }`
    );
    return false;
  }

  /**
   * The usable one-time rows of a device, split by the kind filter: `servable` in claim order and
   * `heldBack`, how many it keeps back. A bounded READ, never a lock and never a claim.
   */
  private async servableOneTimePackages(userId: string, deviceId: string) {
    const rows = await this.oneTimeKeyPackageRepo
      .createQueryBuilder('otkp')
      .where('otkp.userId = :userId AND otkp.deviceId = :deviceId', { userId, deviceId })
      .andWhere(usableOneTimePackage('otkp'))
      .orderBy('otkp."notAfter"', 'ASC', 'NULLS LAST')
      .addOrderBy('otkp.createdAt', 'ASC')
      .limit(DevicesController.KIND_FILTER_CLAIM_BATCH)
      .getMany();
    const servable = rows.filter((row) => this.servesUnderFilter(row.keyPackage, userId, deviceId));
    return { servable, heldBack: rows.length - servable.length };
  }

  /** How many of a device's one-time packages are still usable ({@link usableOneTimePackage}). Reads, never claims. */
  private countUsableOneTimePackages(userId: string, deviceId: string): Promise<number> {
    return this.oneTimeKeyPackageRepo
      .createQueryBuilder('otkp')
      .where('otkp.userId = :userId AND otkp.deviceId = :deviceId', { userId, deviceId })
      .andWhere(usableOneTimePackage('otkp'))
      .getCount();
  }

  @UseGuards(HeaderAuthGuard)
  @Delete('mls/devices/:userId/:deviceId/prekeys')
  /**
   * Purges all one-time prekeys for a device, AND REPORTS WHICH ONES IT REMOVED.
   *
   * ## Why the payloads come back, and why they are the only safe reclaim signal
   *
   * The client keeps a private bundle for every prekey it publishes, and until 2026-09-09 nothing
   * ever deleted one: this endpoint emptied the server and the device kept the whole abandoned pool
   * for the 84 days until its lifetimes elapsed. `republishKeyMaterial` calls this once per 30 s
   * during a `NoMatchingKeyPackage` storm, so each round orphaned fifty bundles. Measured on a
   * Mi 9T on 2026-09-09: 2782 one-time bundles against a pool of fifty, ~2 364 bytes each, two
   * thirds of a 10.7 MB state, and none of it yet expired.
   *
   * The device cannot work out the set for itself. `resolveKeyPackagePayloadForDevice` DELETES a
   * row as it hands it out, so "absent from the server" means either "a peer is about to send the
   * Welcome built on it" or "its owner revoked it" - opposite treatments, and guessing loses a
   * join. A row THIS endpoint deletes is unambiguous: it was still in the pool, which is the same
   * as never having been handed out.
   *
   * ## DELETE ... RETURNING, and not a read followed by a delete
   *
   * The obvious implementation - select the rows, then delete them - reintroduces the very race it
   * is meant to close: a peer claiming a prekey between the two statements would have it reported
   * as purged, and the client would then forget the one private bundle that Welcome needs. One
   * statement makes the returned set exactly the deleted set, and a concurrent hand-out either
   * committed first (the row is gone and is not returned) or waits.
   */
  async purgeDevicePrekeys(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string,
    @Headers('x-user-id') headerUserId?: string
  ): Promise<{ status: string; deleted: number; keyPackages: string[] }> {
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    // Prekeys may only be purged for the caller's own device (audit S4): purging a victim's
    // one-time KeyPackages would degrade their invite availability. No admin exemption (owner, 2026-11-02).
    assertCallerOwnsUserId(headerUserId, safeUserId, 'Cannot purge another user device prekeys');
    const result = await this.oneTimeKeyPackageRepo
      .createQueryBuilder()
      .delete()
      .from(OneTimeKeyPackage)
      .where('userId = :userId AND deviceId = :deviceId', {
        userId: safeUserId,
        deviceId: safeDeviceId,
      })
      .returning(['keyPackage'])
      .execute();

    const rows = (result.raw ?? []) as Array<{ keyPackage?: string }>;
    const keyPackages = rows
      .map((r) => r.keyPackage)
      .filter((k): k is string => typeof k === 'string' && k.length > 0);
    const deleted = result.affected ?? keyPackages.length;

    // THE TWO NUMBERS ARE LOGGED APART BECAUSE THEY CAN DISAGREE, and the disagreement is the one
    // thing here worth an alert: a driver that stopped returning rows would leave the client
    // reclaiming nothing while this still reported a clean purge, which is the silent return of the
    // leak. Nothing branches on it - a purge that emptied the pool did its job either way.
    if (deleted !== keyPackages.length) {
      this.logger.warn(
        `[PURGE_PREKEYS] user=${safeUserId} device=${safeDeviceId} deleted=${deleted} but only ` +
          `${keyPackages.length} payload(s) came back - the client cannot reclaim what it is not told about`
      );
    }
    this.logger.log(`[PURGE_PREKEYS] user=${safeUserId} device=${safeDeviceId} deleted=${deleted}`);
    return { status: 'purged', deleted, keyPackages };
  }

  @UseGuards(HeaderAuthGuard)
  @Get('mls/devices/:userId/:deviceId/prekeys/list')
  /**
   * Lists published one-time prekeys for a device (id + base64 payload) so the client
   * can locally validate, KeyPackage by KeyPackage, which ones it still holds the
   * private key for - then prune orphans via {@link pruneDevicePrekeys}.
   */
  async listDevicePrekeys(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string
  ): Promise<{ id: string; keyPackage: string }[]> {
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    const rows = await this.oneTimeKeyPackageRepo.find({
      where: { userId: safeUserId, deviceId: safeDeviceId },
      select: { id: true, keyPackage: true },
    });
    return rows.map((r) => ({ id: r.id, keyPackage: r.keyPackage }));
  }

  @UseGuards(HeaderAuthGuard)
  @Post('mls/devices/:userId/:deviceId/prekeys/prune')
  /**
   * Deletes targeted one-time prekeys by id (orphans for which the client no longer holds
   * the local private key). Scoped to the (userId, deviceId) pair to prevent cross-device
   * deletion.
   */
  async pruneDevicePrekeys(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string,
    @Body() body: PruneDevicePrekeysBodyDto,
    @Headers('x-user-id') headerUserId?: string
  ): Promise<{ status: string; deleted: number }> {
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    // Prekeys may only be pruned for the caller's own device (audit S4). No admin exemption (owner, 2026-11-02).
    assertCallerOwnsUserId(headerUserId, safeUserId, 'Cannot prune another user device prekeys');
    if (!Array.isArray(body.ids) || body.ids.length === 0) {
      throw new BadRequestException('ids must be a non-empty array');
    }
    if (body.ids.length > 200) {
      throw new BadRequestException('ids must not exceed 200 items');
    }
    for (const id of body.ids) {
      if (typeof id !== 'string' || id.length === 0 || id.length > 64) {
        throw new BadRequestException('Each id must be a non-empty string');
      }
    }
    const result = await this.oneTimeKeyPackageRepo.delete({
      id: In(body.ids as string[]),
      userId: safeUserId,
      deviceId: safeDeviceId,
    });
    this.logger.log(
      `[PRUNE_PREKEYS] user=${safeUserId} device=${safeDeviceId} deleted=${result.affected ?? 0}`
    );
    return { status: 'pruned', deleted: result.affected ?? 0 };
  }

  @UseGuards(HeaderAuthGuard)
  @Delete('mls/devices/:userId/:deviceId')
  /** Completely delete a device from the user's account. Purges all per-device state (memberships, KeyPackages, OneTimeKeyPackages, push tokens, queued messages) and denylists the device against immediate re-registration. */
  async deleteDevice(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string,
    @Query('reason') reasonRaw?: string,
    @Headers('x-user-id') headerUserId?: string,
    @Headers('x-session-id') headerSessionId?: string
  ) {
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    // The caller's own session (nginx forwards the verified token's `sid`, and empties a client's):
    // the one session a device delete never ends.
    const callerSessionId = parseSessionId(headerSessionId, 'X-Session-Id');
    // WHO IS BANNING THE ID. Absent means the owner, which is what every caller older than the
    // parameter is when it deletes another device (the device panel). `retired` is said only by an
    // install deleting the id its own rotation abandoned (`abandonedDevices.ts`). Anything else is
    // refused rather than guessed: a cause written wrong decides whether a device is wiped.
    let reason: RevocationReason;
    if (reasonRaw === undefined || reasonRaw === '') reason = 'owner';
    else if (reasonRaw === 'retired') reason = 'retired';
    else throw new BadRequestException("reason must be absent or 'retired'");
    // A device may only be deleted by its owner (audit S4): this route purges the full
    // per-device footprint (memberships, KeyPackages, queued messages, push token) and
    // denylists re-registration, so without this binding any user could eject a victim from
    // every conversation. No admin exemption (owner, 2026-11-02).
    assertCallerOwnsUserId(headerUserId, safeUserId, 'Cannot delete another user device');

    // 0. AN OWNER NEVER BANS THE DEVICE HE IS CALLING FROM. The panel checks its own id, but that is
    //    the client's idea of it - stale after an identity rotation, or when the binding moved - and
    //    banning it wipes the machine in the user's hand. The calling session's binding is the fact,
    //    held by core-service: read it BEFORE anything is purged, and refuse when it names this id.
    //    A retirement is exempt: its id IS the caller's own abandoned one, still bound until the
    //    next unlock rebinds the session.
    if (reason === 'owner') await this.refuseOwnDevice(safeUserId, safeDeviceId, callerSessionId);

    // 1-3. Purge the full per-device footprint recording the key groups it held, ban the id, and tell
    //    a live socket now - THE ONE SEQUENCE (`banAndPurgeDevice`), shared with a passing-computer
    //    session's end. The ban's cause is MERGED, NEVER OVERWRITTEN DOWNWARD - an owner's active ban
    //    stays the owner's whatever a later call says - in the one statement that writes it
    //    (`upsertRevocation`). The device is told BEFORE the sessions are ended, so a failure of that
    //    step below never skips it.
    const { purge, recordedReason, signalled, routesOwed } = await banAndPurgeDevice(
      { messagingService: this.messagingService, dataSource: this.dataSource },
      safeUserId,
      safeDeviceId,
      reason
    );
    if (recordedReason !== reason) {
      this.logger.warn(
        `[DELETE_DEVICE] user=${safeUserId} device=${safeDeviceId} asked reason=${reason} - kept reason=${recordedReason}: an owner's ban is never downgraded`
      );
    }

    // 4. AN OWNER'S REVOCATION ENDS THE DEVICE'S SESSIONS HERE, server-side, so it never depends on
    //    the panel's second request. Every session bound to the device except the caller's own is
    //    ended by core-service (`endDeviceSessions`); a retirement ends none - the id was the
    //    caller's own install's. A failure is NOT swallowed: the delete answers 503, the panel still
    //    signs out the logins it shows for the device, and whatever survives stays listed for the
    //    user's retry (a login whose device is gone gets its own row). Not covered, stated: a
    //    session bound to no device, or to another id - the panel's own session revocation ends those.
    let sessionsEnded = 0;
    if (recordedReason === 'owner') {
      try {
        sessionsEnded = await endDeviceSessions(safeUserId, safeDeviceId, callerSessionId);
      } catch (e) {
        if (!(e instanceof DeviceSessionsNotEndedError)) throw e;
        this.logger.error(
          `[DELETE_DEVICE] user=${safeUserId} device=${safeDeviceId} banned and signalled=${signalled}, but its sessions were NOT ended (${e.detail}) - answering 503`
        );
        throw new ServiceUnavailableException({
          message: 'The device is banned but its sessions could not be ended yet. Retry.',
        });
      }
    }

    this.logger.log(
      `[DELETE_DEVICE] user=${safeUserId} device=${safeDeviceId} reason=${recordedReason} sessionsEnded=${sessionsEnded} groupsCleaned=${purge.groupsCleaned} keyPackagesDeleted=${purge.keyPackagesDeleted} oneTimeKeyPackagesDeleted=${purge.oneTimeKeyPackagesDeleted} queuedMessagesDeleted=${purge.queuedMessagesDeleted} signalled=${signalled} routesOwed=${routesOwed}`
    );

    return {
      status: 'device_deleted',
      ...purge,
    };
  }

  /**
   * Throws a typed `OWN_DEVICE` 409 when the calling session is bound to `deviceId`, and a 503 when
   * the binding cannot be read (the delete it gates destroys, so an unknown answer refuses). A call
   * naming no session is refused too, as a typed 400 `SESSION_UNNAMED` (never a 401/403, which
   * would end the client's session): nginx forwards the verified token's `sid`, every access token
   * has carried one since 2026-10-25 and lives one hour, so no legitimate caller arrives without.
   */
  private async refuseOwnDevice(
    userId: string,
    deviceId: string,
    callerSessionId: string | null
  ): Promise<void> {
    if (!callerSessionId) {
      this.logger.error(
        `[DELETE_DEVICE] user=${userId} device=${deviceId} REFUSED: the request names no calling session, so its own-device binding cannot be checked (SESSION_UNNAMED)`
      );
      throw new BadRequestException({
        code: 'SESSION_UNNAMED',
        message: 'An owner device delete must come from a named session.',
      });
    }
    let bound: string | null;
    try {
      bound = await sessionBoundDevice(userId, callerSessionId);
    } catch (e) {
      if (!(e instanceof SessionBindingUnknownError)) throw e;
      this.logger.error(
        `[DELETE_DEVICE] user=${userId} device=${deviceId} REFUSED: the caller session's binding is unknown (${e.detail}) - answering 503, nothing destroyed`
      );
      throw new ServiceUnavailableException({
        message: "The calling session's device could not be read yet. Retry.",
      });
    }
    if (bound === deviceId) {
      this.logger.warn(
        `[DELETE_DEVICE] user=${userId} device=${deviceId} REFUSED: it is the device the calling session is bound to (OWN_DEVICE)`
      );
      throw new ConflictException({
        code: 'OWN_DEVICE',
        message: 'This is the device the calling session is bound to; it cannot ban itself.',
      });
    }
  }
}
