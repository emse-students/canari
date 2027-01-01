import { deletePinResetAttemptsPastRetention } from './utils/pin-reset-attempts';
import { Controller, Inject, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, LessThan, MoreThanOrEqual } from 'typeorm';
import { GroupLastMessage } from './entities/group-last-message.entity';
import { QueuedMessage } from './entities/queued-message.entity';
import { QueuedPayload } from './entities/queued-payload.entity';
import { collectUnreferencedPayloads } from './utils/queued-payload';
import {
  KeyPackage,
  KEY_PACKAGE_LIFETIME_DAYS,
  lastResortDeadline,
} from './entities/key-package.entity';
import { OneTimeKeyPackage, usableOneTimePackage } from './entities/one-time-key-package.entity';
import { Group } from './entities/group.entity';
import { GroupMember } from './entities/group-member.entity';
import { DeviceGroupMembership } from './entities/device-group-membership.entity';
import { RevokedDevice } from './entities/revoked-device.entity';
import { PushToken } from './entities/push-token.entity';
import { MlsGroupInfo } from './entities/mls-group-info.entity';
import { MlsCommitLog } from './entities/mls-commit-log.entity';
import Redis from 'ioredis';
import { initializeApp, getApps, cert, type ServiceAccount } from 'firebase-admin/app';
import {
  RETENTION_WINDOW_MS,
  STALE_PENDING_INVITATION_MS,
  QUEUE_BYTES_WARN_PER_DEVICE,
  QUEUE_DEPTH_WARN_PER_DEVICE,
  QUEUE_DEPTH_REPORT_TOP_N,
  STRANDED_PENDING_MEMBERSHIP_MS,
  STRANDED_MEMBERSHIP_REPORT_TOP_N,
  STALE_BASE_REPORT_TOP_N,
  SINGLE_HOLDER_REPORT_TOP_N,
  MIN_MEMBERS_FOR_HOLDER_REPORT,
  COMMIT_RATE_WARN_PER_DEVICE_HOUR,
  COMMIT_LOG_REPORT_TOP_N,
} from './retention.constants';
import { activeRevocationCutoff } from './utils/revocation';
import {
  deleteGroupOwnedRows,
  deleteGroupRedisKeys,
  findOrphanGroupIds,
  scanGroupRedisKeyOwners,
  totalGroupOwnedRows,
} from './utils/group-purge';
import {
  type DeviceFootprintPurge,
  MessagingService,
  SeatLockBusy,
} from './services/messaging.service';
import { expireUnansweredAsks, seatKey } from './utils/group-membership';
import { announceExpiredAsks, trackJoinAskWork } from './utils/join-ask-announce';
import { checkDatabaseClockAgreement } from './utils/clock-agreement';
import { reportOrphanDevices } from './utils/orphan-devices';
import { reportPushCoverage } from './utils/push-coverage';
import { deleteStalePushTokens } from './utils/push-envelope';
import { AVATAR_PIN_REAP_EVERY_MS, reapAvatarPins } from './utils/group-avatar-media';
import { deleteSentFrameReceiptsBefore } from './utils/sent-frame-receipt';
import { deleteUninvitedEntriesPastRetention } from './utils/uninvited-entries';
import { takeSafeBrowsingRefusalCount } from './utils/safe-browsing';
import { skippedReasonBreakdown } from './utils/skipped-key-package-reason';
import {
  REPORT_KINDS,
  settleAccusations,
  summarizeAccusations,
  type ReportKind,
} from './utils/report-accusations';

/**
 * Thin lifecycle controller: Firebase init, DB migration helpers, and cron jobs.
 * All route handlers have been moved to focused sub-controllers.
 */
/** Seats looked up per statement when the stranded report checks for an active sibling seat. */
export const STRANDED_SIBLING_CHUNK = 200;

@Controller()
export class AppController implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AppController.name);
  private staleDeviceInterval: ReturnType<typeof setInterval>;
  private cleanupMessagesInterval: ReturnType<typeof setInterval>;
  private cleanupStaleDevicesInterval: ReturnType<typeof setInterval>;
  private cleanupOrphanGroupsInterval: ReturnType<typeof setInterval>;
  private commitLogPruneInterval: ReturnType<typeof setInterval>;
  private softDeletedGroupsCleanupInterval: ReturnType<typeof setInterval>;
  private cleanupStalePushTokensInterval: ReturnType<typeof setInterval>;
  private cleanupStalePendingInvitationsInterval: ReturnType<typeof setInterval>;
  private cleanupExpiredRevocationsInterval: ReturnType<typeof setInterval>;
  private pruneUninvitedEntriesInterval: ReturnType<typeof setInterval>;
  private prunePinResetAttemptsInterval: ReturnType<typeof setInterval>;
  private reclaimExpiredKeyPackagesInterval: ReturnType<typeof setInterval>;
  private reapAvatarPinsInterval: ReturnType<typeof setInterval>;
  private reportQueueDepthInterval: ReturnType<typeof setInterval>;
  private reportStrandedMembershipsInterval: ReturnType<typeof setInterval>;
  private reportStaleBasesInterval: ReturnType<typeof setInterval>;
  private reportSingleHolderInterval: ReturnType<typeof setInterval>;
  private reportCommitLogInterval: ReturnType<typeof setInterval>;
  private reportOrphanDevicesInterval: ReturnType<typeof setInterval>;
  private reportPushCoverageInterval: ReturnType<typeof setInterval>;
  private reportSafeBrowsingInterval: ReturnType<typeof setInterval>;
  private reportKnownAccusationsInterval: ReturnType<typeof setInterval>;
  private initialSweepTimeout: ReturnType<typeof setTimeout>;

  /**
   * Message retention / stale device TTL. A device is "stale" once its queued
   * messages have expired, meaning it can no longer catch up by processing missed
   * commits. Sourced from the shared {@link RETENTION_WINDOW_MS} so this threshold
   * stays aligned with the device-list cutoff and key-package retention.
   */
  private static readonly MESSAGE_RETENTION_MS = RETENTION_WINDOW_MS;

  /** Grace period before the boot-time GC sweep, so it never competes with the boot path. */
  private static readonly INITIAL_SWEEP_DELAY_MS = 60_000;

  /**
   * How many group ids one orphan-purge call carries. The Redis half of the discovery names every
   * group that owns a key - the live ones included, deliberately - so without a chunk one
   * `IN (...)` would grow with the estate.
   */
  private static readonly ORPHAN_PURGE_CHUNK = 500;

  constructor(
    @InjectRepository(QueuedMessage)
    private queuedMessageRepo: Repository<QueuedMessage>,
    @InjectRepository(KeyPackage)
    private keyPackageRepo: Repository<KeyPackage>,
    @InjectRepository(OneTimeKeyPackage)
    private oneTimeKeyPackageRepo: Repository<OneTimeKeyPackage>,
    @InjectRepository(Group) private groupRepo: Repository<Group>,
    @InjectRepository(GroupMember)
    private groupMemberRepo: Repository<GroupMember>,
    @InjectRepository(DeviceGroupMembership)
    private deviceGroupRepo: Repository<DeviceGroupMembership>,
    @InjectRepository(RevokedDevice)
    private revokedDeviceRepo: Repository<RevokedDevice>,
    @InjectRepository(PushToken)
    private pushTokenRepo: Repository<PushToken>,
    @InjectRepository(MlsGroupInfo)
    private groupInfoRepo: Repository<MlsGroupInfo>,
    @InjectRepository(MlsCommitLog)
    private commitLogRepo: Repository<MlsCommitLog>,
    @Inject('REDIS_CLIENT') private readonly redis: Redis,
    private readonly messagingService: MessagingService
  ) {}

  async onModuleInit() {
    await this.ensureDeviceMetadataColumns();
    await this.ensureRevokedDevicesTable();
    // THE TWO CLOCKS EVERY ARRIVAL IS READ FROM MUST AGREE (review of #2800): accused at ERROR,
    // never fatal - see `checkDatabaseClockAgreement`.
    await checkDatabaseClockAgreement(this.groupRepo.manager, this.logger);

    // Initialize Firebase Admin SDK once if a service account is provided
    if (!getApps().length) {
      const sa = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      if (sa) {
        try {
          const serviceAccount = JSON.parse(sa) as ServiceAccount;
          initializeApp({
            credential: cert(serviceAccount),
          });
          this.logger.log('[FIREBASE] Admin SDK initialized');
        } catch (e) {
          this.logger.error('[FIREBASE] Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON', e);
        }
      } else {
        this.logger.warn('[FIREBASE] FIREBASE_SERVICE_ACCOUNT_JSON not set - push disabled');
      }
    }

    // Both crons run hourly - there's no point detecting staleness more
    // frequently than the message cleanup that defines it.
    const ONE_HOUR = 60 * 60 * 1000;

    // Detect stale devices: devices whose membership hasn't been updated
    // within MESSAGE_RETENTION_MS are reset to pending for re-invite.
    // The same hourly membership pass settles the key-group departures whose post-roster eviction
    // never arrived (`dm_seat_evictions.owedDeparture`) - see MessagingService.drainOwedSeatEvictions.
    this.staleDeviceInterval = setInterval(() => {
      void this.detectStaleDevices().catch((e) =>
        this.logger.error('[CRON] detectStaleDevices failed', e)
      );
      void this.messagingService
        .drainOwedSeatEvictions()
        .catch((e) => this.logger.error('[CRON] drainOwedSeatEvictions failed', e));
    }, ONE_HOUR);

    // Cleanup expired queued messages older than MESSAGE_RETENTION_MS
    this.cleanupMessagesInterval = setInterval(() => {
      void this.cleanupExpiredQueuedMessages().catch((e) =>
        this.logger.error('[CRON] cleanupExpiredQueuedMessages failed', e)
      );
    }, ONE_HOUR);

    // Full GC of stale devices: purges the entire footprint (KeyPackages, prekeys,
    // push tokens, queued messages, memberships, Redis) of devices outside the retention
    // window with no active membership. Bounds growth of per-device tables.
    this.cleanupStaleDevicesInterval = setInterval(() => {
      void this.cleanupStaleDevices().catch((e) =>
        this.logger.error('[CRON] cleanupStaleDevices failed', e)
      );
    }, ONE_HOUR);

    // Prune the epoch-indexed MLS commit-log (rung-1 backbone): age window (~1 year) + per-group
    // size cap. Commits are tiny, so a long window keeps replay covering almost every gap.
    this.commitLogPruneInterval = setInterval(() => {
      void this.messagingService
        .pruneExpiredCommitLog()
        .catch((e) => this.logger.error('[CRON] pruneExpiredCommitLog failed', e));
    }, ONE_HOUR);

    // Collect every group absent from dm_groups that still owns something - rows, Redis keys or
    // both. Two discoveries, ONE repair; see cleanupOrphanGroups.
    this.cleanupOrphanGroupsInterval = setInterval(() => {
      void this.cleanupOrphanGroups().catch((e) =>
        this.logger.error('[CRON] cleanupOrphanGroups failed', e)
      );
    }, 6 * ONE_HOUR);

    // Purge soft-deleted group tombstones older than 90 days (once per day)
    this.softDeletedGroupsCleanupInterval = setInterval(() => {
      void this.cleanupSoftDeletedGroups().catch((e) =>
        this.logger.error('[CRON] cleanupSoftDeletedGroups failed', e)
      );
    }, 24 * ONE_HOUR);

    // Purge push tokens not renewed in 90 days (uninstalled / abandoned device)
    this.cleanupStalePushTokensInterval = setInterval(() => {
      void this.cleanupStalePushTokens().catch((e) =>
        this.logger.error('[CRON] cleanupStalePushTokens failed', e)
      );
    }, 24 * ONE_HOUR);

    // Purge pending memberships stuck past STALE_PENDING_INVITATION_MS: otherwise they
    // are re-listed on every sync (invitation loop that never drains). Deleting the row
    // does not block recovery for a live device (Welcome in queue / welcome_request).
    this.cleanupStalePendingInvitationsInterval = setInterval(() => {
      void this.cleanupStalePendingInvitations().catch((e) =>
        this.logger.error('[CRON] cleanupStalePendingInvitations failed', e)
      );
    }, 24 * ONE_HOUR);

    // Reclaim device revocations past DEVICE_REVOCATION_TTL_MS. The ban is enforced at every
    // lookup, so this only frees the space - see cleanupExpiredRevocations.
    this.cleanupExpiredRevocationsInterval = setInterval(() => {
      void this.cleanupExpiredRevocations().catch((e) =>
        this.logger.error('[CRON] cleanupExpiredRevocations failed', e)
      );
    }, 24 * ONE_HOUR);

    // Age the uninvited-entry count out with the log line it de-duplicates (migration 053) - see
    // pruneUninvitedEntries.
    this.pruneUninvitedEntriesInterval = setInterval(() => {
      void this.pruneUninvitedEntries().catch((e) =>
        this.logger.error('[CRON] pruneUninvitedEntries failed', e)
      );
    }, 24 * ONE_HOUR);

    // Age the PIN reset attempts out past their settle window (migration 060) - see
    // prunePinResetAttempts.
    this.prunePinResetAttemptsInterval = setInterval(() => {
      void this.prunePinResetAttempts().catch((e) =>
        this.logger.error('[CRON] prunePinResetAttempts failed', e)
      );
    }, 24 * ONE_HOUR);

    // Release the group-picture pins a request left behind (a crash between pin and release), each
    // decided from the group rows - see reapAvatarPins.
    this.reapAvatarPinsInterval = setInterval(() => {
      void this.reapAvatarPins().catch((e) => this.logger.error('[CRON] reapAvatarPins failed', e));
    }, AVATAR_PIN_REAP_EVERY_MS);

    // Reclaim one-time key packages past their own MLS lifetime, and REPORT the last-resort rows
    // past theirs - see reclaimExpiredKeyPackages for why one is deleted and the other cannot be.
    this.reclaimExpiredKeyPackagesInterval = setInterval(() => {
      void this.reclaimExpiredKeyPackages().catch((e) =>
        this.logger.error('[CRON] reclaimExpiredKeyPackages failed', e)
      );
    }, 24 * ONE_HOUR);

    // Count the orphan devices: queued rows, no session, no push token, not revoked. Purely a report,
    // daily, and it exists because that population refilled after four hand passes and only a
    // hand-written query ever saw it - see utils/orphan-devices.ts.
    this.reportOrphanDevicesInterval = setInterval(() => {
      void this.reportOrphanDevices().catch((e) =>
        this.logger.error('[CRON] reportOrphanDevices failed', e)
      );
    }, 24 * ONE_HOUR);

    // Count the phones that ran and hold no push registration, per build. Purely a report, daily, and
    // it exists because a third of one build's phones stopped registering and only a hand-written
    // query saw it (production 2026-11-15) - see utils/push-coverage.ts.
    this.reportPushCoverageInterval = setInterval(() => {
      void this.reportPushCoverage().catch((e) =>
        this.logger.error('[CRON] reportPushCoverage failed', e)
      );
    }, 24 * ONE_HOUR);

    // Count the Safe Browsing configuration refusals of the day, so a dead link check is found the
    // day it dies - see utils/safe-browsing.ts.
    this.reportSafeBrowsingInterval = setInterval(() => {
      this.reportSafeBrowsing();
    }, 24 * ONE_HOUR);

    // Observe the undelivered queue. Purely a report: it deletes nothing, and it exists because
    // a single device silently accumulated 29 499 frames (39 MB) in five hours on production and
    // nothing said so - the shape was only found by hand, a day later.
    this.reportQueueDepthInterval = setInterval(() => {
      void this.reportQueueDepth().catch((e) =>
        this.logger.error('[CRON] reportQueueDepth failed', e)
      );
    }, ONE_HOUR);

    // Observe the roster. Also purely a report, and it exists for the same reason as the one
    // above: a device registered as a member but never added to the MLS group was found only by
    // reading the tables by hand, 3 h 41 after it stopped being able to receive anything.
    this.reportStrandedMembershipsInterval = setInterval(() => {
      void this.reportStrandedDeviceMemberships().catch((e) =>
        this.logger.error('[CRON] reportStrandedDeviceMemberships failed', e)
      );
    }, ONE_HOUR);

    // Observe the external-join bases. The third report, and it exists for the reason the other two
    // do: three conversations on production had been one epoch behind since 2026-08-29, 08-30 and
    // 08-31 - thirteen days - and the only thing that ever found them was a hand-written SQL join,
    // twice. A correct mechanism with no report is found by hand, a day late.
    this.reportStaleBasesInterval = setInterval(() => {
      void this.reportStaleExternalJoinBases().catch((e) =>
        this.logger.error('[CRON] reportStaleExternalJoinBases failed', e)
      );
    }, ONE_HOUR);

    // Observe the conversations that rest on ONE holder. The fourth report, and it exists because
    // the third counts the wrong thing: a stale base is a symptom, and what decides whether a
    // conversation can survive at all is how many independent parties still hold its tree. Measured
    // on production 2026-09-12: 5 real conversations were down to one holder and 1 had none.
    this.reportSingleHolderInterval = setInterval(() => {
      void this.reportSingleHolderGroups().catch((e) =>
        this.logger.error('[CRON] reportSingleHolderGroups failed', e)
      );
    }, ONE_HOUR);

    // Observe the commit log itself: how fast each group is re-keyed, and whether its log has a
    // hole. The fifth report, and it exists because DM `7da231f8` took 129 epochs in six days and
    // lost epoch 121 for good while no mechanism said a word - a user's impression found it, four
    // days late. One `GROUP BY` would have named the hole the day it formed.
    this.reportCommitLogInterval = setInterval(() => {
      void this.reportCommitLogHealth().catch((e) =>
        this.logger.error('[CRON] reportCommitLogHealth failed', e)
      );
    }, ONE_HOUR);

    // Count what the hourly reports above already accused: each item is printed at its level ONCE,
    // so this daily line is what says the known ones are still there - see reportKnownAccusations.
    this.reportKnownAccusationsInterval = setInterval(() => {
      void this.reportKnownAccusations().catch((e) =>
        this.logger.error('[CRON] reportKnownAccusations failed', e)
      );
    }, 24 * ONE_HOUR);

    this.logger.log(
      '[CRON] Stale device detection (1h), message cleanup (1h), ' +
        'stale device GC (1h), queue depth report (1h), stranded membership report (1h), ' +
        'stale external-join base report (1h), single-holder report (1h), ' +
        'commit-log rate and hole report (1h), ' +
        'orphan group purge (6h), ' +
        'soft-deleted groups purge (24h), stale push tokens purge (24h), ' +
        'stale pending invitations purge (24h), ' +
        'expired device revocations purge (24h), orphan device report (24h), push coverage report (24h), ' +
        'known accusations summary (24h), uninvited-entry count prune (24h) scheduled'
    );

    // A `setInterval` FIRES FOR THE FIRST TIME ONE INTERVAL LATER, so a job scheduled every 24 h
    // never runs at all in a service that is redeployed more often than that - and the daily ones
    // here are exactly the purges that bound table growth. Kick each one once, after a short delay
    // so the boot path (migrations, Redis, Firebase) is not competing with a full-table scan.
    this.initialSweepTimeout = setTimeout(() => {
      void this.runInitialSweep().catch((e) => this.logger.error('[CRON] initial sweep failed', e));
    }, AppController.INITIAL_SWEEP_DELAY_MS);
  }

  /**
   * One pass of every GC job, shortly after boot. Sequential on purpose: these are full-table
   * scans, and the point is to bound growth, not to be quick about it.
   */
  private async runInitialSweep() {
    this.logger.log('[CRON] initial sweep: running every GC job once');
    const jobs: [string, () => Promise<unknown>][] = [
      ['detectStaleDevices', () => this.detectStaleDevices()],
      ['drainOwedSeatEvictions', () => this.messagingService.drainOwedSeatEvictions()],
      ['cleanupExpiredQueuedMessages', () => this.cleanupExpiredQueuedMessages()],
      ['cleanupStaleDevices', () => this.cleanupStaleDevices()],
      ['cleanupOrphanGroups', () => this.cleanupOrphanGroups()],
      ['cleanupSoftDeletedGroups', () => this.cleanupSoftDeletedGroups()],
      ['cleanupStalePushTokens', () => this.cleanupStalePushTokens()],
      ['cleanupStalePendingInvitations', () => this.cleanupStalePendingInvitations()],
      ['cleanupExpiredRevocations', () => this.cleanupExpiredRevocations()],
      ['reclaimExpiredKeyPackages', () => this.reclaimExpiredKeyPackages()],
      ['pruneExpiredCommitLog', () => this.messagingService.pruneExpiredCommitLog()],
      ['pruneUninvitedEntries', () => this.pruneUninvitedEntries()],
      ['prunePinResetAttempts', () => this.prunePinResetAttempts()],
      // Last on purpose: they report the estate as the GC leaves it, not as it found it -
      // `cleanupStalePendingInvitations` above is the job that deletes what the second one reads.
      ['reportQueueDepth', () => this.reportQueueDepth()],
      ['reportStrandedDeviceMemberships', () => this.reportStrandedDeviceMemberships()],
      ['reportStaleExternalJoinBases', () => this.reportStaleExternalJoinBases()],
      ['reportSingleHolderGroups', () => this.reportSingleHolderGroups()],
      // After `pruneExpiredCommitLog` above, so a floor it just raised is read as a floor.
      ['reportCommitLogHealth', () => this.reportCommitLogHealth()],
      // After the GC above, so it counts only what the GC left - the population it cannot reach.
      ['reportOrphanDevices', () => this.reportOrphanDevices()],
      ['reportPushCoverage', () => this.reportPushCoverage()],
      // After the four reports that settle their ledgers, so it counts what they just left there.
      ['reportKnownAccusations', () => this.reportKnownAccusations()],
    ];
    for (const [name, run] of jobs) {
      // One failing job must never cost the others their only run of the deployment.
      await run().catch((e) => this.logger.error(`[CRON] initial sweep: ${name} failed`, e));
    }
    this.logger.log('[CRON] initial sweep: done');
  }

  private async ensureDeviceMetadataColumns() {
    const tableName = this.keyPackageRepo.metadata.tableName;
    await this.keyPackageRepo.query(
      `ALTER TABLE "${tableName}" ADD COLUMN IF NOT EXISTS "deviceName" varchar(80)`
    );
    await this.keyPackageRepo.query(
      `ALTER TABLE "${tableName}" ADD COLUMN IF NOT EXISTS "deviceOs" varchar(32)`
    );
    await this.keyPackageRepo.query(
      `ALTER TABLE "${tableName}" ADD COLUMN IF NOT EXISTS "deviceAppVersion" varchar(32)`
    );
  }

  private async ensureRevokedDevicesTable() {
    const tableName = this.revokedDeviceRepo.metadata.tableName;
    await this.revokedDeviceRepo.query(
      `CREATE TABLE IF NOT EXISTS "${tableName}" (
        "id" varchar(36) PRIMARY KEY,
        "userId" varchar(128) NOT NULL,
        "deviceId" varchar(128) NOT NULL,
        "revokedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_${tableName}_user_device" UNIQUE ("userId", "deviceId")
      )`
    );
    await this.revokedDeviceRepo.query(
      `CREATE INDEX IF NOT EXISTS "IDX_${tableName}_user" ON "${tableName}" ("userId")`
    );
  }

  onModuleDestroy() {
    clearInterval(this.staleDeviceInterval);
    clearInterval(this.cleanupMessagesInterval);
    clearInterval(this.cleanupStaleDevicesInterval);
    clearInterval(this.cleanupOrphanGroupsInterval);
    clearInterval(this.commitLogPruneInterval);
    clearInterval(this.softDeletedGroupsCleanupInterval);
    clearInterval(this.cleanupStalePushTokensInterval);
    clearInterval(this.cleanupStalePendingInvitationsInterval);
    clearInterval(this.cleanupExpiredRevocationsInterval);
    clearInterval(this.pruneUninvitedEntriesInterval);
    clearInterval(this.prunePinResetAttemptsInterval);
    clearInterval(this.reclaimExpiredKeyPackagesInterval);
    clearInterval(this.reapAvatarPinsInterval);
    clearInterval(this.reportQueueDepthInterval);
    clearInterval(this.reportStrandedMembershipsInterval);
    clearInterval(this.reportStaleBasesInterval);
    clearInterval(this.reportSingleHolderInterval);
    clearInterval(this.reportCommitLogInterval);
    clearInterval(this.reportOrphanDevicesInterval);
    clearInterval(this.reportPushCoverageInterval);
    clearInterval(this.reportSafeBrowsingInterval);
    clearInterval(this.reportKnownAccusationsInterval);
    clearTimeout(this.initialSweepTimeout);
  }

  /**
   * Detect devices that have gone offline longer than the message retention
   * window and reset their membership to `pending` for a full re-invite.  Once
   * a device's queued messages have been garbage-collected it can no longer
   * catch up by processing missed commits, so the only recovery is a new Welcome.
   *
   * Liveness is measured by `KeyPackage.createdAt`, NOT `DeviceGroupMembership.updatedAt`.
   * Every WebSocket (re)connection republishes the device KeyPackage (see
   * `registerDeviceKeyPackage`), refreshing `createdAt`, whereas `updatedAt` on the
   * membership row is only bumped by `sendWelcome` / kick operations - the client no
   * longer calls `updateInvitationStatus` on normal message receipt. Keying on
   * `updatedAt` would therefore reset perfectly healthy long-lived devices in quiet
   * groups every retention window, triggering a needless kick + re-invite epoch churn
   * for the whole group.
   *
   * THERE IS NO `updatedAt` PRE-FILTER, and there must never be one again (WP-GHOST-1). It read as
   * a free optimisation - "a row touched within the window is certainly not stale" - and the
   * premise is false: `updatedAt` is a TypeORM `@UpdateDateColumn`, so it answers "when was this
   * row last WRITTEN", and the writers are OTHER people's clients (`sendWelcome`, the commit-path
   * activation, a peer confirming an invitation). Nine devices that no longer existed were kept
   * `active` forever that way on production, all nine sharing an `updatedAt` inside a four-second
   * burst that belonged to somebody else's sync. A liveness clock must be written by the thing
   * whose liveness it measures - here that is `KeyPackage.createdAt`, and it is the only criterion.
   */
  private async detectStaleDevices() {
    const staleDate = new Date(Date.now() - AppController.MESSAGE_RETENTION_MS);

    const candidates = await this.deviceGroupRepo
      .createQueryBuilder('dgm')
      .where('dgm.status = :status', { status: 'active' })
      .getMany();

    if (candidates.length === 0) return;

    // Keep only devices whose KeyPackage is ALSO older than the window, i.e. devices
    // that have not reconnected (republished a KeyPackage) within the retention TTL.
    const deviceIds = [...new Set(candidates.map((m) => m.deviceId))];
    const liveKeyPackages = await this.keyPackageRepo.find({
      where: { deviceId: In(deviceIds), createdAt: MoreThanOrEqual(staleDate) },
      select: { userId: true, deviceId: true },
    });
    const liveDeviceKeys = new Set(liveKeyPackages.map((kp) => `${kp.userId}:${kp.deviceId}`));

    let reset = 0;
    for (const member of candidates) {
      if (liveDeviceKeys.has(`${member.userId}:${member.deviceId}`)) {
        // Device reconnected within the retention window - alive, leave it active.
        continue;
      }
      // Reset to pending - the device will need to receive a new Welcome.
      // `removedFromTreeAt: null`: nothing removed this device's leaf, it simply stopped
      // republishing a KeyPackage. Recording a kick here would make the hourly stranded report
      // accuse a member of an Add nobody ever promised. Only the row this sweep read is demoted
      // (`seatId`): one deleted since is not re-created, and one written again since is another
      // seat. The writer says so under this tag, and it is not counted.
      const demoted = await this.messagingService.deactivateDeviceMembership(
        member.userId,
        member.deviceId,
        member.groupId,
        { removedFromTreeAt: null, seatId: member.id, tag: 'CRON_STALE_DEVICE' }
      );
      if (!demoted) continue;
      reset++;
      // `lastUpdate` is reported because it is EVIDENCE, not because it decided anything: when a
      // demotion looks wrong, the first question is whether somebody else's write kept the row
      // looking fresh, and the answer has to be in the line.
      this.logger.log(
        `[CRON] Stale device reset: device=${member.deviceId} group=${member.groupId} ` +
          `(lastUpdate=${member.updatedAt.toISOString()}, no KeyPackage since ${staleDate.toISOString()})`
      );
    }

    if (reset > 0) {
      this.logger.log(
        `[CRON] detectStaleDevices: ${reset}/${candidates.length} device(s) reset to pending`
      );
    }
  }

  /**
   * Delete queued messages older than MESSAGE_RETENTION_MS, then every shared payload no delivery
   * record references any more.
   *
   * THE COLLECTOR RUNS HERE, AFTER the retention delete, and it is the only collector: an ACK, a
   * device purge, an account erasure and this retention all delete RECORDS and never a payload, so
   * whichever of them took a payload's last record, the next pass takes the payload. Hourly is the
   * cost of that - a payload outlives its last record by at most an hour - and it buys one
   * predicate instead of one per deleting path (`collectUnreferencedPayloads`).
   */
  private async cleanupExpiredQueuedMessages() {
    const expiry = new Date(Date.now() - AppController.MESSAGE_RETENTION_MS);
    const result = await this.queuedMessageRepo.delete({
      createdAt: LessThan(expiry),
    });
    if (result.affected && result.affected > 0) {
      this.logger.log(`[CRON] cleanupExpiredQueuedMessages: deleted ${result.affected} message(s)`);
    }
    // The receipts that answer a resend under one messageId (migration 048) age out with the copies
    // they stand for: past this window there is no queued copy left to duplicate.
    const receipts = await deleteSentFrameReceiptsBefore(this.queuedMessageRepo.manager, expiry);
    if (receipts > 0) {
      this.logger.log(
        `[CRON] cleanupExpiredQueuedMessages: deleted ${receipts} sent-frame receipt(s)`
      );
    }
    // A group's newest visible frame time (migration 057) is kept no longer than the queued copies
    // it stands for: past this window it says nothing a device could still be given.
    const lastMessagesCleared =
      (
        await this.queuedMessageRepo.manager
          .getRepository(GroupLastMessage)
          .delete({ lastMessageAt: LessThan(expiry) })
      ).affected ?? 0;
    if (lastMessagesCleared > 0) {
      this.logger.log(
        `[CRON] cleanupExpiredQueuedMessages: deleted ${lastMessagesCleared} group last-message time(s) past the window`
      );
    }
    const payloads = await collectUnreferencedPayloads(this.queuedMessageRepo.manager);
    if (payloads > 0) {
      this.logger.log(
        `[CRON] cleanupExpiredQueuedMessages: collected ${payloads} shared payload(s) no record references`
      );
    }
  }

  /**
   * Report the shape of the undelivered queue, hourly. Deletes nothing.
   *
   * WHY A REPORT AND NOT A CAP. The queue is bounded on exactly one axis, age
   * ({@link cleanupExpiredQueuedMessages}), because that is the only axis on which dropping a
   * frame is defensible: past the retention window the recipient could not have used it anyway.
   * A size cap would trade a disk problem for silent message loss, which is the failure class
   * this whole service exists to prevent. So the answer to "one device is running away" is to
   * NAME it, not to start discarding its mail.
   *
   * WHY IT EXISTS AT ALL. On 2026-08-10 the retransmission storm (WP-RETRANSMIT-1) put 28 124
   * frames on a single web device inside five hours - 39 MB of ciphertext, thirty times the rest
   * of the platform put together - addressed to a browser generation that had already been
   * replaced and would therefore never drain it. Nothing logged, nothing warned; it was found by
   * a manual `GROUP BY deviceId` a day later. Every mechanism involved behaved as designed: the
   * 90-day retention would have collected it in November, and the device held a valid KeyPackage
   * so no ghost predicate applied to it. What was missing was somebody looking.
   *
   * The WARN carries the device's last KeyPackage upload because that is the EVIDENCE that
   * distinguishes the two causes a deep queue can have, and they call for opposite responses:
   * a recent upload means a live device that cannot keep up (WP-PENDING-1, a client bug), while
   * a stale one means a device that will never come back (debris, awaiting the GC). A line
   * reporting only the depth cannot tell them apart and would send the reader to the wrong fix.
   */
  private async reportQueueDepth() {
    const total = await this.queuedMessageRepo.count();
    if (total === 0) {
      await settleAccusations(
        this.queuedMessageRepo.manager,
        REPORT_KINDS.deepQueue,
        [],
        this.logger,
        '[CRON] reportQueueDepth'
      );
      this.logger.log('[CRON] reportQueueDepth: queue empty');
      return;
    }

    // Ordered by BYTES, not by row count. A queue is undeliverable when it is too big to cross the
    // link, and rows are a poor proxy for that: on 2026-08-13 a phone sat at 976 frames - under the
    // row threshold, so this report stayed at LOG level for weeks - carrying 36 MB, because a
    // quarter of them held media at up to 89 kB each. Ranking by depth put a harmless 189-frame
    // device above it. The predicate that named the retransmission storm could not name this.
    //
    // A record pointing at a shared payload stores no bytes of its own, and still costs its device
    // the whole payload to drain - so the size is the payload's, joined, not the row's NULL.
    const bytes = 'COALESCE(SUM(LENGTH(COALESCE(q.proto, p.proto))), 0)';
    const deepest = await this.queuedMessageRepo
      .createQueryBuilder('q')
      .leftJoin(QueuedPayload, 'p', 'p.id = q.payloadId')
      .select('q.deviceId', 'deviceId')
      .addSelect('COUNT(*)', 'depth')
      .addSelect(bytes, 'bytes')
      .addSelect('MIN(q.createdAt)', 'oldest')
      .groupBy('q.deviceId')
      .orderBy(bytes, 'DESC')
      .limit(QUEUE_DEPTH_REPORT_TOP_N)
      .getRawMany<{ deviceId: string; depth: string; bytes: string; oldest: Date }>();

    const mb = (bytes: string) => `${(Number(bytes) / 1024 / 1024).toFixed(1)}MB`;
    const summary = deepest.map((r) => `${r.deviceId}=${r.depth}/${mb(r.bytes)}`).join(' ');
    this.logger.log(
      `[CRON] reportQueueDepth: ${total} frame(s) queued, heaviest ${QUEUE_DEPTH_REPORT_TOP_N}: ${summary}`
    );

    // Either axis alone misses a real offender, so the WARN fires on either.
    const runaway = deepest.filter(
      (r) =>
        Number(r.depth) >= QUEUE_DEPTH_WARN_PER_DEVICE ||
        Number(r.bytes) >= QUEUE_BYTES_WARN_PER_DEVICE
    );

    // EACH DEVICE IS ACCUSED ONCE PER EPISODE (ledger: {@link settleAccusations}). A device whose
    // queue stays deep used to be re-accused every hour with an unchanged story; now the WARN fires
    // when it crosses the threshold and one LOG line fires when it leaves the report (cleared, or
    // pushed out of the top N by a heavier one). The state is constant: depth and size move while
    // the episode stands still and must not re-accuse. Always settled, even with no runaway, so a
    // cleared episode is released.
    const { fresh, known } = await settleAccusations(
      this.queuedMessageRepo.manager,
      REPORT_KINDS.deepQueue,
      runaway.map((r) => ({ id: r.deviceId, state: 'deep', row: r })),
      this.logger,
      '[CRON] reportQueueDepth'
    );
    this.logger.debug(
      `[CRON] reportQueueDepth: ${fresh.length} fresh, ${known.length} known runaway queue(s)`
    );
    if (fresh.length === 0) return;

    // One extra query rather than one per offender: the WARN list is capped at TOP_N, so this is
    // a single `IN` over at most a handful of ids.
    const liveness = await this.keyPackageRepo.find({
      where: { deviceId: In(fresh.map((f) => f.id)) },
      select: { deviceId: true, createdAt: true },
    });
    const lastSeen = new Map(liveness.map((kp) => [kp.deviceId, kp.createdAt]));

    for (const { row: r } of fresh) {
      const seen = lastSeen.get(r.deviceId);
      this.logger.warn(
        `[CRON] reportQueueDepth: device=${r.deviceId} depth=${r.depth} size=${mb(r.bytes)} ` +
          `oldest=${new Date(r.oldest).toISOString()} ` +
          `lastKeyPackage=${seen ? seen.toISOString() : 'none'} ` +
          `(>= ${QUEUE_DEPTH_WARN_PER_DEVICE} frames or ${QUEUE_BYTES_WARN_PER_DEVICE / 1024 / 1024}MB: ` +
          `a live device is falling behind, a stale one is debris; accused once per episode, ` +
          `${known.length} other device(s) accused earlier, unchanged)`
      );
    }
  }

  /**
   * Names the devices that hold a group roster seat they were never given the keys for.
   *
   * PURELY A REPORT: it deletes nothing and changes nothing. `cleanupStalePendingInvitations`
   * already purges these rows - fourteen days later, silently, which is why this population could
   * grow for a week and be discovered only by reading the tables by hand.
   *
   * THE PARTITION IS THE POINT, because a `pending` row on its own is evidence for nothing. Two
   * opposite situations wear it: a Welcome sitting in the queue for a device that is merely
   * offline (healthy - the add worked, delivery is owed), and a device `addMembersBulk` SKIPPED
   * for an invalid KeyPackage, which `registerMember` had already given a roster row. The second
   * one is a member to every reader, receives no frame, and raises no notification, for as long as
   * nothing wakes it. The queued Welcome separates them exactly, so it is read rather than
   * guessed - the one fact the row itself cannot carry.
   *
   * Both halves are printed even when the second is empty. The threshold is calibrated on a single
   * incident (see {@link STRANDED_PENDING_MEMBERSHIP_MS}), and a predicate that named one incident
   * has to be re-measured against the population it actually runs on before its name is believed;
   * printing the whole partition is what makes that possible from the log alone.
   *
   * The partition LOG line is printed every run; the WARN and ERROR name each stranded DEVICE once
   * per set of seats ({@link settleStrandedDevices}) - eleven devices used to be re-accused every
   * hour, and the ones already accused are now counted by the daily summary
   * ({@link reportKnownAccusations}).
   */
  private async reportStrandedDeviceMemberships() {
    const cutoff = new Date(Date.now() - STRANDED_PENDING_MEMBERSHIP_MS);
    const pending = await this.deviceGroupRepo.find({
      // `pendingSince`, NOT `updatedAt` - see the column. This clock asks how long the seat has
      // been waiting, and `updatedAt` answers when somebody else last wrote the row.
      where: { status: 'pending', pendingSince: LessThan(cutoff) },
    });
    if (pending.length === 0) {
      // Nothing is stranded, so every device accused earlier has left: released here, once.
      await this.settleStrandedDevices([]);
      this.logger.log(
        '[CRON] reportStrandedDeviceMemberships: no pending membership older than ' +
          `${STRANDED_PENDING_MEMBERSHIP_MS / 60000}min`
      );
      return;
    }

    // One grouped query for the whole candidate set rather than one per row: this population is
    // small by construction (it is bounded by the 14-day purge) but it is not bounded per user.
    const welcomed = await this.queuedMessageRepo
      .createQueryBuilder('q')
      .select('q.deviceId', 'deviceId')
      .addSelect('q.groupId', 'groupId')
      .where('q.isWelcome = :isWelcome', { isWelcome: true })
      .andWhere('q.deviceId IN (:...deviceIds)', {
        deviceIds: [...new Set(pending.map((p) => p.deviceId))],
      })
      .groupBy('q.deviceId')
      .addGroupBy('q.groupId')
      .getRawMany<{ deviceId: string; groupId: string }>();

    // `\0` cannot occur in either identifier, so the pair key is unambiguous - a plain `:` or
    // `-` join would be, since a deviceId already contains both.
    const owedAWelcome = new Set(welcomed.map((w) => `${w.deviceId}\0${w.groupId}`));
    const unwelcomed = pending.filter((p) => !owedAWelcome.has(`${p.deviceId}\0${p.groupId}`));

    // A SEAT AN INVITATION LINK WROTE WAITS FOR A MEMBER'S ANSWER (`GroupMember.awaitingAdmission`),
    // and nothing follows it until a member answers by design: it is not stranded, and counting it
    // here would name a decision nobody took yet as a defect. Counted apart, so a link nobody
    // answers for weeks is still visible.
    const awaitingRows = unwelcomed.length
      ? await this.groupMemberRepo.find({
          where: unwelcomed.map((p) => ({
            groupId: p.groupId,
            userId: p.userId,
            awaitingAdmission: true,
          })),
          select: { groupId: true, userId: true },
        })
      : [];
    const awaitingSeats = new Set(awaitingRows.map((r) => `${r.userId}\0${r.groupId}`));
    const notAwaitingAnswer = unwelcomed.filter(
      (p) => !awaitingSeats.has(`${p.userId}\0${p.groupId}`)
    );
    const awaitingAnswer = unwelcomed.length - notAwaitingAnswer.length;

    // A FURTHER DEVICE OF A MEMBER WAITING FOR ONE OF THAT MEMBER'S DEVICES TO COME ONLINE wears the
    // footprint of a stranded seat (pending, no Welcome, no add in flight, no admission), and the
    // device already knows which it is: its ask says so (`furtherDeviceAskedAt`). Counted apart, so
    // what remains can be read as defects again. A KICKED seat is never counted apart: a kick
    // promised a re-add, and whatever the device asked since, the Add that threw is a defect.
    // THE ASK IS THE DEVICE'S WORD, so it is not trusted alone: a further device is one of a member
    // that holds ANOTHER ACTIVE seat in the same group, which the server knows. A seat that asked as
    // a further device with no active sibling on record stays in the report as a defect.
    const askers = notAwaitingAnswer.filter(
      (p) => p.kickedAt === null && p.furtherDeviceAskedAt !== null
    );
    // CHUNKED: the asker population is small by construction but not bounded, and one OR per seat in
    // a single statement is not a query to leave unbounded.
    const siblings: DeviceGroupMembership[] = [];
    for (let i = 0; i < askers.length; i += STRANDED_SIBLING_CHUNK) {
      siblings.push(
        ...(await this.deviceGroupRepo.find({
          where: askers.slice(i, i + STRANDED_SIBLING_CHUNK).map((p) => ({
            userId: p.userId,
            groupId: p.groupId,
            status: 'active' as const,
          })),
          select: { userId: true, groupId: true, deviceId: true, status: true },
        }))
      );
    }
    const furtherDevicesAwaiting = askers.filter((p) =>
      siblings.some(
        (o) =>
          o.status === 'active' &&
          o.userId === p.userId &&
          o.groupId === p.groupId &&
          o.deviceId !== p.deviceId
      )
    );
    if (askers.length !== furtherDevicesAwaiting.length) {
      this.logger.warn(
        `[CRON] reportStrandedDeviceMemberships: ${askers.length - furtherDevicesAwaiting.length} seat(s) asked as a further device ` +
          'but the member has no other ACTIVE seat in the group - left in the report as stranded'
      );
    }
    const stranded = notAwaitingAnswer.filter((p) => !furtherDevicesAwaiting.includes(p));
    this.logger.debug(
      `[CRON] reportStrandedDeviceMemberships: ${furtherDevicesAwaiting.length} further device seat(s) ` +
        `counted apart as awaiting a member's device, ${stranded.length} left to classify`
    );

    // THE SECOND PARTITION, AND IT IS THE ONE THAT NAMES A DEFECT NOTHING ELSE REPORTS. Every row
    // above holds a seat with no Welcome, and two opposite causes wear that: a device
    // `addMembersBulk` SKIPPED for an unusable KeyPackage, which was never in the MLS tree, and a
    // device whose stale leaf a member REMOVED and whose re-add then threw, which was. `kickedAt`
    // is written by the kick and cleared by the Welcome that proves the Add landed, so it answers
    // exactly this and nothing else - see the column's own docblock.
    //
    // The failing Add is reported NOWHERE else: it is swallowed on the answering device, which is
    // a phone, and server-side a kick followed by no Welcome and no commit had no name. It has one
    // here, and the two halves are printed apart because they send their reader to different code.
    const kicked = stranded.filter((m) => m.kickedAt !== null);
    const neverAdded = stranded.filter((m) => m.kickedAt === null);

    this.logger.log(
      `[CRON] reportStrandedDeviceMemberships: ${pending.length} pending membership(s) past the ` +
        `window - ${pending.length - unwelcomed.length} awaiting a queued Welcome, ` +
        `${awaitingAnswer} awaiting a member's answer to an invitation link, ` +
        `${furtherDevicesAwaiting.length} further device(s) awaiting a member's device, ` +
        `${neverAdded.length} never added, ${kicked.length} kicked with no re-add`
    );
    const { fresh, known } = await this.settleStrandedDevices(stranded);
    if (fresh.size === 0) return;
    // Only the seats of a device no earlier run accused in this state are printed; a device whose
    // seats are unchanged is the daily summary's.
    const freshNeverAdded = neverAdded.filter((m) => fresh.has(m.deviceId));
    const freshKicked = kicked.filter((m) => fresh.has(m.deviceId));
    const knownNote = `(not accused before in this state; ${known} device(s) accused earlier, unchanged)`;

    // ONE line per cause, not one per row: this fires hourly, and a report whose reader learns to
    // skip it is the one that hides the next defect. The oldest are named because age is what
    // separates a row minted minutes ago from the class that cost a conversation its notifications.
    const oldest = (rows: typeof stranded, stamp: (m: DeviceGroupMembership) => Date) =>
      [...rows]
        .sort((a, b) => stamp(a).getTime() - stamp(b).getTime())
        .slice(0, STRANDED_MEMBERSHIP_REPORT_TOP_N)
        .map((m) => `${m.deviceId}@${m.groupId}(${stamp(m).toISOString()})`)
        .join(' ');
    const capped = (n: number) => Math.min(n, STRANDED_MEMBERSHIP_REPORT_TOP_N);

    if (freshNeverAdded.length > 0) {
      this.logger.warn(
        `[CRON] reportStrandedDeviceMemberships: ${freshNeverAdded.length} device(s) hold a roster seat ` +
          `with no Welcome ever queued and no kick recorded - they were registered as members and ` +
          `never added to the MLS group, so they receive nothing and notify nothing ${knownNote}. ` +
          // The inviter's typed reason, so a package that expired (wait for its owner) is told apart
          // from a bad signature (a defect) - see `skippedReasonBreakdown`.
          `By the inviter's reason: ${skippedReasonBreakdown(freshNeverAdded)}. Oldest ` +
          `${capped(freshNeverAdded.length)}: ${oldest(freshNeverAdded, (m) => m.updatedAt)}`
      );
    }
    if (freshKicked.length > 0) {
      // AT THE LEVEL THAT ACCUSES, because this one is a failure rather than a state: a member
      // removed the leaf and undertook to put it back. The device is not stuck - a seat with
      // nothing following it is an invitation to join by external commit - but the Add that threw
      // is a defect with a rate, and this is the only place that rate is visible. Dated by the
      // KICK, not by `updatedAt`: the age that matters is how long the promise has been outstanding.
      this.logger.error(
        `[CRON] reportStrandedDeviceMemberships: ${freshKicked.length} device(s) were KICKED and never ` +
          `re-added - a member removed their leaf and the Add that was supposed to follow did not ` +
          `land, which is reported nowhere else ${knownNote}. Oldest ${capped(freshKicked.length)}: ` +
          `${oldest(freshKicked, (m) => m.kickedAt as Date)}`
      );
    }
  }

  /**
   * The ledger half of {@link reportStrandedDeviceMemberships}: ONE item per DEVICE, its state the
   * sorted set of its stranded seats, each with its cause (`never` or `kicked`).
   *
   * Per device, because a device is what is stranded and what a reader goes to look at; its seats
   * are the state, so a device that gains a stranded seat, loses one, or is kicked from one it was
   * merely never added to is accused again with every seat it holds. No clock is in the state - the
   * window that admits a row is the report's predicate, not part of what was accused.
   *
   * @returns the devices THIS run accuses, and how many it found already accused unchanged.
   */
  private async settleStrandedDevices(
    stranded: DeviceGroupMembership[]
  ): Promise<{ fresh: Set<string>; known: number }> {
    const seatsOf = new Map<string, string[]>();
    for (const m of stranded) {
      const seat = `${m.groupId}:${m.kickedAt === null ? 'never' : 'kicked'}`;
      seatsOf.set(m.deviceId, [...(seatsOf.get(m.deviceId) ?? []), seat]);
    }
    const { fresh, known } = await settleAccusations(
      this.groupRepo.manager,
      REPORT_KINDS.strandedDevice,
      [...seatsOf].map(([id, seats]) => ({ id, state: seats.sort().join(' ') })),
      this.logger,
      '[CRON] reportStrandedDeviceMemberships'
    );
    return { fresh: new Set(fresh.map((f) => f.id)), known: known.length };
  }

  /**
   * Names every group whose published external-join base has fallen behind its own epoch, and the
   * devices that are locked out by it. Purely a report: it publishes nothing and deletes nothing.
   *
   * **THE SHAPE, IN ONE SENTENCE.** A device with no local MLS state can only enter a group by
   * external commit, and the commit gate accepts a base whose epoch EQUALS `dm_groups.activeEpoch`
   * and nothing else. Only a member holding the tree can mint one. So while
   * `mls_group_info.baseEpoch < dm_groups.activeEpoch`, that group is shut to every stateless
   * device - every one of them, every time - and stays shut until some member commits again or
   * repairs it on a connection.
   *
   * **WHY IT NEEDS A REPORT AT ALL, GIVEN TWO MECHANISMS ALREADY FIX IT.** A commit has carried its
   * own base since 2026-08-26, so the window that mints staleness is closed for current clients; a
   * holder repairs a base it finds behind on every connection since v0.16.4. Both are correct and
   * neither is a witness. Production on 2026-09-12 still held three conversations one epoch behind
   * since 2026-08-29, 08-30 and 08-31 - thirteen days - left over from before those shipped, and
   * the only thing that ever found them was somebody writing the join by hand. Twice: the same
   * population was counted the same way on 2026-09-04 and the count was not automated then either.
   *
   * **THE PARTITION IS WHAT SEPARATES WAITING FROM DEAD.** A stale base on a group that still has
   * an `active` device membership is waiting for that member to come back, which it eventually
   * does; a stale base on a group with NO active device membership anywhere can never be repaired
   * by anybody, and no amount of asking will change it. The two send their reader to opposite
   * places, so they are counted and printed apart rather than summed.
   *
   * `baseEpoch IS NULL` is NOT staleness and is excluded: no base was ever published, nothing was
   * lost, and the answer to it is a Welcome from a member rather than a republish. Reading it as
   * zero is the silent arithmetic that would call every unpublished group the worst case in the
   * table.
   *
   * Each group is accused ONCE per state ({@link settleAccusations}): a base shut since August does
   * not change by being printed every hour. The ones already accused are counted by the daily
   * summary ({@link reportKnownAccusations}).
   */
  private async reportStaleExternalJoinBases() {
    // One join rather than two scans: the population is small but the group table is not, and the
    // comparison is between two columns of different tables, which no `find` can express.
    const stale = await this.groupInfoRepo
      .createQueryBuilder('i')
      .innerJoin(Group, 'g', 'g.id = i."groupId"')
      .select('i."groupId"', 'groupId')
      .addSelect('i."baseEpoch"', 'baseEpoch')
      .addSelect('g."activeEpoch"', 'activeEpoch')
      .addSelect('i."updatedAt"', 'baseUpdatedAt')
      .where('g."deletedAt" IS NULL')
      .andWhere('i."baseEpoch" < g."activeEpoch"')
      .orderBy('i."updatedAt"', 'ASC')
      .getRawMany<{
        groupId: string;
        baseEpoch: number;
        activeEpoch: number;
        baseUpdatedAt: Date;
      }>();

    if (stale.length === 0) {
      // Every base accused earlier is current again: released here, once.
      await settleAccusations(
        this.groupRepo.manager,
        REPORT_KINDS.staleBase,
        [],
        this.logger,
        '[CRON] reportStaleExternalJoinBases'
      );
      this.logger.log(
        '[CRON] reportStaleExternalJoinBases: every published base names the current epoch of its group'
      );
      return;
    }

    // Who is waiting on each one. `pending` is a device that has been given a seat and cannot take
    // it while the base is behind - a routing fact, and routing is the question this column answers.
    const groupIds = stale.map((r) => r.groupId);
    const memberships = await this.deviceGroupRepo.find({
      select: { groupId: true, status: true },
      where: { groupId: In(groupIds) },
    });
    const pendingOf = new Map<string, number>();
    for (const m of memberships) {
      if (m.status !== 'active') pendingOf.set(m.groupId, (pendingOf.get(m.groupId) ?? 0) + 1);
    }

    // THE PARTITION IS READ FROM THE COMMIT LOG, BECAUSE `active` NEVER ANSWERED THIS QUESTION.
    //
    // It used to split on whether ANY device held an `active` membership, on the reasoning that
    // such a device holds the tree and will republish on its next connection. `active` is a
    // ROUTING status - it says this server will deliver to that device - and it was being read as
    // a cryptographic one. The two come apart exactly here, and a column is only evidence for the
    // question it was written to answer.
    //
    // The evidence that IS about the tree is in the log. A base at `activeEpoch - 1` is repairable
    // by anyone who can reach `activeEpoch`, and the commit that gets there is the row keyed
    // `baseEpoch = activeEpoch - 1`. If that row EXISTS, any device at the base's epoch replays it
    // and republishes: the group really is waiting for a member to come back. If it is ABSENT, the
    // head advance was accepted and never recorded - the pre-2026-09-04 defect, when the advance
    // and the log row were not one transaction - and `IDX_mls_commit_log_group_epoch` being UNIQUE
    // means nothing can ever refill it. No device that lacks that commit can reach the current
    // epoch, by replay or otherwise, so only a device that applied it live can republish, and it is
    // the one thing no server-side column records.
    //
    // MEASURED ON PRODUCTION 2026-09-14, AND IT IS THE WHOLE POPULATION. Three groups publish a
    // stale base; all three are one epoch behind; all three hold 1, 5 and 9 `active` memberships,
    // so the old partition called every one of them "waiting"; and in all three the commit at
    // `activeEpoch - 1` is ABSENT. They have been waiting since 2026-08-29, 08-30 and 08-31, their
    // members sign in daily, and 357 messages sit queued in them undelivered.
    const headCommits = await this.commitLogRepo
      .createQueryBuilder('c')
      .select('c."groupId"', 'groupId')
      .where('c."groupId" IN (:...groupIds)', { groupIds })
      .andWhere(
        'c."baseEpoch" IN (SELECT g."activeEpoch" - 1 FROM dm_groups g WHERE g.id = c."groupId")'
      )
      .getRawMany<{ groupId: string }>();
    const headRecorded = new Set(headCommits.map((r) => r.groupId));

    // THE STATE ACCUSED is the base and head epochs and whether the head commit is recorded: a group
    // that commits again while its base stays behind, or loses the commit that made it repairable,
    // is a new accusation. The age is evidence, not state - it grows every hour by itself.
    const { fresh: freshStale, known } = await settleAccusations(
      this.groupRepo.manager,
      REPORT_KINDS.staleBase,
      stale.map((r) => ({
        ...r,
        id: r.groupId,
        state:
          `base ${r.baseEpoch}/${r.activeEpoch}, ` +
          (headRecorded.has(r.groupId) ? 'head commit recorded' : 'head commit absent'),
      })),
      this.logger,
      '[CRON] reportStaleExternalJoinBases'
    );
    if (freshStale.length === 0) return;

    const unrepairable = freshStale.filter((r) => !headRecorded.has(r.groupId));
    const lockedOut = freshStale.reduce((n, r) => n + (pendingOf.get(r.groupId) ?? 0), 0);
    const ageDays = (at: Date) =>
      Math.floor((Date.now() - new Date(at).getTime()) / (24 * 60 * 60 * 1000));
    // Named oldest-first, because age is the whole accusation: a base written a minute ago is a
    // commit whose follow-up is still in flight, and one written a fortnight ago is a conversation
    // nobody can enter.
    const name = (rows: typeof stale) =>
      rows
        .slice(0, STALE_BASE_REPORT_TOP_N)
        .map((r) => `${r.groupId}(${r.baseEpoch}/${r.activeEpoch}, ${ageDays(r.baseUpdatedAt)}d)`)
        .join(' ');

    this.logger.warn(
      `[CRON] reportStaleExternalJoinBases: ${freshStale.length} group(s) publish a base behind their ` +
        `own epoch, so no device without local MLS state can enter them - ${lockedOut} device(s) ` +
        `hold a pending seat on one (not accused before in this state; ${known.length} group(s) ` +
        `accused earlier, unchanged). Oldest ` +
        `${Math.min(freshStale.length, STALE_BASE_REPORT_TOP_N)}: ${name(freshStale)}`
    );

    if (unrepairable.length > 0) {
      // AT THE LEVEL THAT ACCUSES, because this half is not waiting for anything. No device
      // anywhere holds an active membership on these groups, so no republish is possible from any
      // client, and the base will stay behind for as long as the rows exist. Nothing else names it.
      this.logger.error(
        `[CRON] reportStaleExternalJoinBases: ${unrepairable.length} of them have NO recorded commit ` +
          `at their own head epoch, so no device can replay its way to the current epoch and only ` +
          `one that applied that commit live could republish - they are shut, not waiting. Oldest ` +
          `${Math.min(unrepairable.length, STALE_BASE_REPORT_TOP_N)}: ${name(unrepairable)}`
      );
    }
  }

  /**
   * Observe the conversations whose availability rests on a single holder.
   *
   * **THE FOURTH REPORT, AND IT EXISTS BECAUSE THE THIRD COUNTS THE WRONG THING.**
   * `reportStaleExternalJoinBases` finds bases that have fallen behind, which is a symptom. What
   * decides whether a conversation can survive is the number of INDEPENDENT parties still holding
   * its MLS tree, and nothing counted that. A CURRENT stored base lets a seated device back in with
   * no holder (an external commit; every commit since 2026-10-04 stores the base it creates). But
   * once the base is stale or absent, every way in - Welcome, external commit, ReInit, subgroup
   * branching, external proposals - requires a party holding the group secrets, and this server
   * holds only ciphertext. So a group whose last holder uninstalls is CLOSED WHILE ITS BASE IS STALE
   * OR ABSENT, and no repair exists here or in RFC 9420
   * (docs/wiki/protocols/mls-availability-no-holder.md). The only useful moment is BEFORE that.
   *
   * Holders are counted as DISTINCT USERS, not rows. Three devices belonging to one person are one
   * person: they share an owner, an account and usually a single act of uninstalling.
   *
   * Measured on production 2026-09-12, which is where {@link MIN_MEMBERS_FOR_HOLDER_REPORT} comes
   * from: 58 live groups, 10 matching the naive predicate, 5 of those debris with fewer than two
   * user-level members. The five that remained are real conversations, one of them at epoch 284.
   *
   * Purely a report. It deletes nothing and repairs nothing - there is nothing it COULD repair.
   *
   * **EACH CONVERSATION IS ACCUSED ONCE PER HOLDER COUNT** ({@link settleAccusations}): a closed
   * conversation stays closed, and printing it at ERROR every hour (two of them, since 2026-10-14)
   * taught the reader to skip the line. One that loses a holder is accused again; the ones already
   * accused are counted by the daily summary ({@link reportKnownAccusations}).
   */
  private async reportSingleHolderGroups() {
    // One query rather than three scans: the answer is a comparison between aggregates over two
    // different tables, which no `find` can express. `dm_group_members` is the authoritative
    // answer to who is a member (the device table is a routing cache and says so); the device
    // table is the only evidence of who still holds a tree.
    //
    // **A KEY GROUP IS THE EXCEPTION, AND FOR TWO WEEKS IT WAS INVISIBLE HERE.** A community's or a
    // private salon's key-distribution group never populates `dm_group_members` - its membership IS
    // its device rows (channel-encryption section 16) - so `members` read 0 and the threshold
    // dropped every one of them. That is the kind with no Welcome fallback, where a last holder
    // leaving matters most. So for a key group the members are the distinct users on its device
    // rows, and the line names it as one.
    const rows: {
      groupId: string;
      holders: string;
      members: string;
      pending: string;
      activeEpoch: number;
      keyGroup: boolean;
    }[] = await this.groupRepo.query(
      `WITH counted AS (
         SELECT g.id                                    AS "groupId",
                g."activeEpoch"                         AS "activeEpoch",
                (g."distributionWorkspaceId" IS NOT NULL
                  OR g."distributionChannelId" IS NOT NULL) AS "keyGroup",
                COUNT(DISTINCT m."userId")
                  FILTER (WHERE m.status = 'active')    AS holders,
                COUNT(*) FILTER (WHERE m.status = 'pending') AS pending,
                CASE WHEN g."distributionWorkspaceId" IS NOT NULL
                       OR g."distributionChannelId" IS NOT NULL
                     THEN COUNT(DISTINCT m."userId")
                     ELSE (SELECT COUNT(*) FROM dm_group_members gm
                            WHERE gm."groupId" = g.id)
                END                                     AS members
           FROM dm_groups g
           LEFT JOIN dm_device_group_memberships m ON m."groupId" = g.id
          WHERE g."deletedAt" IS NULL
          GROUP BY g.id
       )
       SELECT * FROM counted
        WHERE members >= $1 AND holders < 2
        ORDER BY holders ASC, "activeEpoch" DESC`,
      [MIN_MEMBERS_FOR_HOLDER_REPORT]
    );

    // THE STATE ACCUSED is the holder count: a conversation that loses its last holder goes from
    // `holders 1` to `holders 0` and is accused again, at ERROR. The epoch is evidence, not state - it
    // moves with every commit the one holder makes while the risk stands still.
    const { fresh, known } = await settleAccusations(
      this.groupRepo.manager,
      REPORT_KINDS.holders,
      rows.map((r) => ({ ...r, id: r.groupId, state: `holders ${Number(r.holders)}` })),
      this.logger,
      '[CRON] reportSingleHolderGroups'
    );

    if (rows.length === 0) {
      this.logger.log(
        '[CRON] reportSingleHolderGroups: every conversation with members has at least two of them holding its tree'
      );
      return;
    }

    // Only what no earlier run accused in this state is printed; the rest is the daily summary's.
    const none = fresh.filter((r) => Number(r.holders) === 0);
    const one = fresh.filter((r) => Number(r.holders) === 1);
    const knownNote = `(not accused before in this state; ${known.length} conversation(s) accused earlier, unchanged)`;
    const name = (rs: typeof rows) =>
      rs
        .slice(0, SINGLE_HOLDER_REPORT_TOP_N)
        .map(
          (r) =>
            `${r.groupId}(${r.keyGroup ? 'key group, ' : ''}epoch ${r.activeEpoch}, ${r.members} member(s), ${r.pending} pending)`
        )
        .join(' ');

    if (one.length > 0) {
      // WARN, not ERROR: these still have a way out, and naming them is the whole point - the
      // moment to act on a conversation with one holder is while it still has one. The pending
      // count is beside it because those are the devices that would BECOME a second holder if
      // their Welcome ever landed, which makes them the cheapest repair available.
      this.logger.warn(
        `[CRON] reportSingleHolderGroups: ${one.length} conversation(s) have exactly ONE user ` +
          `holding the MLS tree - if that user uninstalls, each is closed while its base is stale ` +
          `or absent ${knownNote}. Highest epoch first, ` +
          `${Math.min(one.length, SINGLE_HOLDER_REPORT_TOP_N)} of ${one.length}: ${name(one)}`
      );
    }

    if (none.length > 0) {
      // AT THE LEVEL THAT ACCUSES, because this half is not waiting for anything: it has already
      // happened. No device anywhere holds these trees, the server has only ciphertext, and there
      // is no sequence of events that reopens them. Nothing else in the estate names this state.
      this.logger.error(
        `[CRON] reportSingleHolderGroups: ${none.length} conversation(s) have NO holder at all - ` +
          `every member's client has lost its MLS state, so they are closed permanently rather ` +
          `than waiting for anyone to return ${knownNote}. ` +
          `${Math.min(none.length, SINGLE_HOLDER_REPORT_TOP_N)} of ${none.length}: ${name(none)}`
      );
    }
  }

  /**
   * Observe the commit log: how often each group was re-keyed in the last hour, and whether any
   * group's log has a HOLE. Purely a report - it deletes nothing, repairs nothing, and could not:
   * a missing commit is ciphertext only its author ever held.
   *
   * **WHY IT EXISTS.** DM `7da231f8` went through 129 epochs in six days - sixteen commits in 48
   * minutes from one web session - and its log lost epoch 121 for good on 2026-08-31, when the head
   * advance and the log insert were not yet one transaction. Twelve of sixteen messages were fetched
   * and dropped. Nothing counted commits per group, and nothing looked for a gap: a user's
   * impression found it four days later. `getCommitsSince` now names a hole (`gapAt`), but only
   * when a lagging device happens to ask across it; this names it the hour it exists.
   *
   * **TWO LINES, TWO CAUSES.** The rate is a symptom with a legitimate twin (a community growing),
   * so its line always prints the whole distribution and WARNs only past
   * {@link COMMIT_RATE_WARN_PER_DEVICE_HOUR} commits by ONE device. A hole has no legitimate twin -
   * an epoch the server accepted and never recorded - so it is an ERROR. A log that merely STARTS
   * late was trimmed by `pruneExpiredCommitLog` and is not a hole: the span checked is
   * `[min(baseEpoch), activeEpoch - 1]`, never `[0, activeEpoch - 1]`.
   */
  private async reportCommitLogHealth() {
    await this.reportCommitRate();
    await this.reportCommitLogHoles();
  }

  /**
   * The commit-rate half of {@link reportCommitLogHealth}: one grouped query over the last hour of
   * the log, one LOG line carrying the distribution, one WARN naming the groups past the threshold.
   */
  private async reportCommitRate() {
    const since = new Date(Date.now() - 60 * 60 * 1000);
    // Grouped twice in SQL - by committer, then by group - so the service receives one row per group
    // that committed this hour, never one per commit.
    const rows: {
      groupId: string;
      commits: number | string;
      committers: number | string;
      topCommits: number | string;
      topCommitter: string | null;
      keyGroup: boolean;
      activeEpoch: number;
    }[] = await this.commitLogRepo.query(
      `WITH per_committer AS (
         SELECT c."groupId", c."senderDeviceId" AS committer, COUNT(*) AS n
           FROM mls_commit_log c
          WHERE c."createdAt" >= $1
          GROUP BY c."groupId", c."senderDeviceId"
       )
       SELECT p."groupId"                                   AS "groupId",
              SUM(p.n)                                      AS commits,
              COUNT(*)                                      AS committers,
              MAX(p.n)                                      AS "topCommits",
              (ARRAY_AGG(p.committer ORDER BY p.n DESC))[1] AS "topCommitter",
              (g."distributionWorkspaceId" IS NOT NULL
                OR g."distributionChannelId" IS NOT NULL)   AS "keyGroup",
              g."activeEpoch"                               AS "activeEpoch"
         FROM per_committer p
         JOIN dm_groups g ON g.id = p."groupId"
        WHERE g."deletedAt" IS NULL
        GROUP BY p."groupId", g.id
        ORDER BY MAX(p.n) DESC, SUM(p.n) DESC`,
      [since]
    );

    if (rows.length === 0) {
      this.logger.log(
        '[CRON] reportCommitLogHealth: commit rate over the last hour - no group committed'
      );
      return;
    }

    // THE WHOLE DISTRIBUTION, EVERY HOUR, because the threshold was set from one incident and the
    // mechanism, not from the population it runs on. Both variables are printed - commits per group
    // and the busiest single committer per group, which is the one the predicate reads - so the
    // predicate can be re-measured from the log alone, without a query against production.
    const perGroup = rows.map((r) => Number(r.commits));
    const perTop = rows.map((r) => Number(r.topCommits));
    const total = perGroup.reduce((a, b) => a + b, 0);
    const busy = rows.filter((r) => Number(r.topCommits) >= COMMIT_RATE_WARN_PER_DEVICE_HOUR);
    this.logger.log(
      `[CRON] reportCommitLogHealth: commit rate over the last hour - ${total} commit(s) in ` +
        `${rows.length} group(s); per group ${AppController.distribution(perGroup)}; ` +
        `busiest single committer per group ${AppController.distribution(perTop)}; ` +
        `${busy.length} group(s) at >= ${COMMIT_RATE_WARN_PER_DEVICE_HOUR} by one device`
    );
    if (busy.length === 0) return;

    // The committer is named because it is the evidence: the device id says which client is
    // re-keying, and `committers` beside it separates one device churning from a crowd joining.
    this.logger.warn(
      `[CRON] reportCommitLogHealth: ${busy.length} group(s) were re-keyed ` +
        `${COMMIT_RATE_WARN_PER_DEVICE_HOUR} or more times in the last hour by ONE device - every ` +
        `commit is an epoch each lagging device must cross, and this churn is what makes a dropped ` +
        `frame likely. Busiest ${Math.min(busy.length, COMMIT_LOG_REPORT_TOP_N)} of ${busy.length}: ` +
        busy
          .slice(0, COMMIT_LOG_REPORT_TOP_N)
          .map(
            (r) =>
              `${r.groupId}(${r.keyGroup ? 'key group, ' : ''}epoch ${r.activeEpoch}, ` +
              `${Number(r.commits)} commit(s) by ${Number(r.committers)} device(s), ` +
              `${r.topCommitter ?? 'unattributed'} x${Number(r.topCommits)})`
          )
          .join(' ')
    );
  }

  /**
   * The hole half of {@link reportCommitLogHealth}: ONE query over the whole log, grouped by group,
   * never a loop per group.
   *
   * A hole is an epoch in `[min(baseEpoch), activeEpoch - 1]` with no row. `(groupId, baseEpoch)` is
   * UNIQUE and the head advance writes its row in the same transaction since 2026-09-02, so nothing
   * can ever refill one: a device below it cannot replay past it and owes a re-Welcome. The span
   * starts at the oldest RETAINED commit, because `pruneExpiredCommitLog` trims from the bottom
   * (age, then the per-group cap) and a trimmed floor is not a defect.
   *
   * Each group is named by its FIRST missing epoch and dated by the last commit recorded before it,
   * newest first. A hole is permanent, so it is ACCUSED ONCE ({@link settleAccusations}): the ERROR
   * names only the holes no earlier run accused in this state, and the ones already accused are
   * counted by the daily summary ({@link reportKnownAccusations}) - before that, the same eleven
   * holes of 2026-08-29..31 were printed at ERROR every hour, and a NEW one, the only kind that
   * accuses current code, would have been the twelfth name in a line nobody read any more. A hole at `activeEpoch - 1` is also what `reportStaleExternalJoinBases` calls
   * "shut"; that report reads it through a stale base, this one reads it in every group.
   */
  private async reportCommitLogHoles() {
    const rows: {
      groupId: string;
      activeEpoch: number;
      floorEpoch: number;
      recorded: number | string;
      firstHole: number;
      holeAfter: Date;
    }[] = await this.commitLogRepo.query(
      `WITH log AS (
         SELECT c."groupId", c."baseEpoch", c."createdAt", g."activeEpoch",
                LEAD(c."baseEpoch") OVER (PARTITION BY c."groupId" ORDER BY c."baseEpoch") AS "nextEpoch"
           FROM mls_commit_log c
           JOIN dm_groups g ON g.id = c."groupId"
          WHERE g."deletedAt" IS NULL
            AND c."baseEpoch" < g."activeEpoch"
       ), marked AS (
         SELECT *,
                ("nextEpoch" > "baseEpoch" + 1
                  OR ("nextEpoch" IS NULL AND "baseEpoch" < "activeEpoch" - 1)) AS "gapAfter"
           FROM log
       )
       SELECT "groupId",
              "activeEpoch",
              MIN("baseEpoch")                                        AS "floorEpoch",
              COUNT(*)                                                AS recorded,
              MIN("baseEpoch" + 1) FILTER (WHERE "gapAfter")          AS "firstHole",
              (ARRAY_AGG("createdAt" ORDER BY "baseEpoch")
                 FILTER (WHERE "gapAfter"))[1]                        AS "holeAfter"
         FROM marked
        GROUP BY "groupId", "activeEpoch"
       HAVING BOOL_OR("gapAfter")
        ORDER BY "holeAfter" DESC`
    );

    const missing = (r: (typeof rows)[number]) => r.activeEpoch - r.floorEpoch - Number(r.recorded);
    // THE STATE ACCUSED is the first missing epoch and how many are missing - never the head or the
    // floor, which move with every commit and every prune while the hole itself stands still. A hole
    // that grows, or a second one below the first, changes it and is accused again.
    const { fresh, known } = await settleAccusations(
      this.groupRepo.manager,
      REPORT_KINDS.commitLogHole,
      rows.map((r) => ({
        ...r,
        id: r.groupId,
        state: `first hole ${r.firstHole}, ${missing(r)} missing`,
      })),
      this.logger,
      '[CRON] reportCommitLogHealth'
    );

    if (rows.length === 0) {
      this.logger.log(
        "[CRON] reportCommitLogHealth: every commit log is contiguous from its oldest retained commit to its group's head"
      );
      return;
    }
    if (fresh.length === 0) return;

    const totalMissing = fresh.reduce((n, r) => n + missing(r), 0);
    // AT THE LEVEL THAT ACCUSES, ONCE PER HOLE: an epoch the server accepted and never recorded is a
    // defect in the commit path, permanent by construction, and nothing else names it until a device
    // asks across it. The holes already accused are counted by the daily summary, so a NEW one is
    // the whole line rather than the twelfth name in it.
    this.logger.error(
      `[CRON] reportCommitLogHealth: ${fresh.length} group(s) have a HOLE in their commit log that no earlier run accused - ` +
        `${totalMissing} epoch(s) between the oldest retained commit and the head were accepted and ` +
        `never recorded, so no device below one can replay past it and only a re-Welcome reaches the ` +
        `head (${known.length} group(s) with a hole accused earlier, unchanged). ` +
        `Newest ${Math.min(fresh.length, COMMIT_LOG_REPORT_TOP_N)} of ${fresh.length}: ` +
        fresh
          .slice(0, COMMIT_LOG_REPORT_TOP_N)
          .map(
            (r) =>
              `${r.groupId}(first hole at ${r.firstHole}, ${missing(r)} missing, ` +
              `log ${r.floorEpoch}..${r.activeEpoch - 1}, after ${new Date(r.holeAfter).toISOString()})`
          )
          .join(' ')
    );
  }

  /**
   * `p50=.. p90=.. max=..` over a population, by nearest rank. Small populations are the norm here
   * (a few dozen groups commit in an hour), and nearest rank never invents a value nobody had.
   */
  private static distribution(values: number[]): string {
    const sorted = [...values].sort((a, b) => a - b);
    const rank = (q: number) => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
    return `p50=${rank(0.5)} p90=${rank(0.9)} max=${sorted[sorted.length - 1]}`;
  }

  /**
   * The daily Safe Browsing refusal count (per replica, since this process started or last reported;
   * deliberately NOT in the boot sweep, where it would always read 0). Non-zero means the
   * link check is dead and every link reads "not flagged": logged at ERROR so it is read.
   */
  private reportSafeBrowsing() {
    const refusals = takeSafeBrowsingRefusalCount();
    if (refusals > 0) {
      this.logger.error(
        `[SAFE_BROWSING] refusals=${refusals} - Google refused the configuration, no link was checked`
      );
    } else {
      this.logger.log('[SAFE_BROWSING] refusals=0');
    }
  }

  /**
   * The daily count of what the hourly health reports already accused - one LOG line per report,
   * read from `report_accusations` ({@link summarizeAccusations}). Each item is printed at its level
   * once, by the run that first finds it in its state; this line is what says the known ones still
   * stand. Read-only.
   */
  private async reportKnownAccusations() {
    const labels: Record<ReportKind, { prefix: string; items: string }> = {
      [REPORT_KINDS.commitLogHole]: {
        prefix: '[CRON] reportCommitLogHealth',
        items: 'group(s) with a hole in their commit log',
      },
      [REPORT_KINDS.holders]: {
        prefix: '[CRON] reportSingleHolderGroups',
        items: 'conversation(s) with fewer than two holders',
      },
      [REPORT_KINDS.strandedDevice]: {
        prefix: '[CRON] reportStrandedDeviceMemberships',
        items: 'stranded device(s)',
      },
      [REPORT_KINDS.staleBase]: {
        prefix: '[CRON] reportStaleExternalJoinBases',
        items: 'group(s) publishing a stale base',
      },
      [REPORT_KINDS.expiredLastResort]: {
        prefix: '[CRON] reclaimExpiredKeyPackages',
        items: 'device(s) holding an expired last-resort package',
      },
      [REPORT_KINDS.pushSecretRefused]: {
        prefix: '[PUSH_SECRET]',
        items: 'device(s) refused for want of a push row after their session ended',
      },
      [REPORT_KINDS.deepQueue]: {
        prefix: '[CRON] reportQueueDepth',
        items: 'device(s) with a runaway undelivered queue',
      },
    };
    await summarizeAccusations(this.groupRepo.manager, this.logger, labels);
  }

  /** The daily push-coverage count - read-only; see {@link reportPushCoverage}. */
  private async reportPushCoverage() {
    await reportPushCoverage(this.groupRepo.manager, this.logger);
  }

  /** The daily orphan-device count - read-only; see {@link reportOrphanDevices}. */
  private async reportOrphanDevices() {
    await reportOrphanDevices(this.groupRepo.manager, this.logger);
  }

  /**
   * Full GC of stale devices, then the full walk that retires every Redis route a purge still owes.
   *
   * A device whose static KeyPackage predates the retention window AND has no active membership is
   * considered permanently offline. Its rows (KeyPackage, one-time prekeys, push tokens, queued
   * messages, device<->group memberships) are purged via the shared
   * {@link MessagingService.purgeDeviceFootprintRows} - the same one the device ban uses - which
   * writes the device's `device_routes_owed` row in the same transaction. Aligned with the
   * retention window so a recoverable device (visible in the list) is never purged prematurely.
   *
   * THEN, EVERY RUN, whatever the purge did: {@link MessagingService.retireOwedRoutes} walks the
   * routing sets ONCE for every owed row - this run's purges, a ban's, a PIN reset's, an earlier
   * run's - drops what is left and deletes each row whose device's routes are all gone. It is the
   * only deleter of those rows: a route outside the groups a row names (another path's failed SREM)
   * is found only by this walk.
   *
   * When both halves throw, the purge's error is logged here before the walk's replaces it.
   */
  private async cleanupStaleDevices() {
    let purgeFailed = false;
    let purgeFailure: unknown;
    try {
      await this.purgeStaleDevices();
    } catch (e) {
      purgeFailed = true;
      purgeFailure = e;
    }
    try {
      await this.messagingService.retireOwedRoutes();
    } catch (e) {
      if (purgeFailed) {
        this.logger.error(
          `[CLEANUP] stale-device purge failed, then the owed-route walk failed too - the purge's error: ${String(purgeFailure)}`
        );
      }
      throw e;
    }
    if (purgeFailed) throw purgeFailure;
  }

  /** The purge half of {@link cleanupStaleDevices}: the stale devices' rows, one device per try. */
  private async purgeStaleDevices() {
    const expiry = new Date(Date.now() - RETENTION_WINDOW_MS);

    const expiredPackages = await this.keyPackageRepo.find({
      where: { createdAt: LessThan(expiry) },
    });

    // A device with NO KeyPackage row at all can never appear in `expiredPackages`, so enumerating
    // candidates from `key_package` alone made an entire class of device uncollectable - and it is
    // exactly the class that matters (WP-GHOST-1): a device deleted through the product has its
    // KeyPackage purged, and if anything later re-creates its membership rows, nothing on the
    // server can ever reach it again. It is also invisible in `getUserDevices`, which filters on
    // the same table, so its owner cannot delete it a second time either. Enumerate from the
    // memberships too, and treat a missing KeyPackage as terminal rather than as unknown.
    // `.distinct(true)`, NOT `DISTINCT` inside the first select string: TypeORM does not preserve
    // the order the selects were declared in, so the keyword lands in the middle of the column list
    // and Postgres rejects it (`syntax error at or near "DISTINCT"`, seen on the prod boot sweep).
    // The single-column builders below get away with it only because there is nothing to reorder.
    const orphanRows = await this.deviceGroupRepo
      .createQueryBuilder('dgm')
      .select('dgm.userId', 'userId')
      .addSelect('dgm.deviceId', 'deviceId')
      .distinct(true)
      .where(
        'NOT EXISTS (SELECT 1 FROM key_package kp WHERE kp."deviceId" = dgm."deviceId" AND kp."userId" = dgm."userId")'
      )
      .getRawMany<{ userId: string; deviceId: string }>();

    if (expiredPackages.length === 0 && orphanRows.length === 0) return;

    // Keep devices that still have an active membership - but ONLY those that still exist. The
    // veto is what a live device needs; applying it to a device with no KeyPackage is what let the
    // ghosts sit `active` forever, vetoing their own collection.
    const deviceIds = [...new Set(expiredPackages.map((kp) => kp.deviceId))];
    const activeDevices = deviceIds.length
      ? await this.deviceGroupRepo
          .createQueryBuilder('dgm')
          .select('DISTINCT dgm.deviceId', 'deviceId')
          .where('dgm.deviceId IN (:...deviceIds)', { deviceIds })
          .andWhere('dgm.status = :status', { status: 'active' })
          .getRawMany<{ deviceId: string }>()
      : [];

    const activeDeviceIds = new Set(activeDevices.map((d) => d.deviceId));

    // Deduplicate by (userId, deviceId): a device has only one static KeyPackage,
    // but guard against accidental duplicates.
    const staleDevices = new Map<string, { userId: string; deviceId: string }>();
    for (const kp of expiredPackages) {
      if (activeDeviceIds.has(kp.deviceId)) continue;
      staleDevices.set(`${kp.userId}:${kp.deviceId}`, {
        userId: kp.userId,
        deviceId: kp.deviceId,
      });
    }
    for (const orphan of orphanRows) {
      staleDevices.set(`${orphan.userId}:${orphan.deviceId}`, orphan);
    }

    if (staleDevices.size === 0) return;

    // One device per try: a purge that fails rolls its rows back, nothing done - the device is
    // still stale, so the next run finds it again - and never stops the devices after it. Its
    // routes are not dropped here: its `device_routes_owed` row, written with the rows, is settled
    // by the drain that follows this purge ({@link cleanupStaleDevices}), one walk for all.
    let failed = 0;
    for (const { userId, deviceId } of staleDevices.values()) {
      let purged: DeviceFootprintPurge;
      try {
        ({ purge: purged } = await this.messagingService.purgeDeviceFootprintRows(
          userId,
          deviceId
        ));
      } catch (e) {
        failed++;
        if (e instanceof SeatLockBusy) {
          // ACCUSED ONCE, where it was refused (with its group); said here only for the device.
          this.logger.log(
            `[CRON] cleanupStaleDevices: device=${userId}:${deviceId} contended (group=${e.groupId}), rolled back - the next run finds it again`
          );
        } else {
          this.logger.error(
            `[CRON] cleanupStaleDevices: device=${userId}:${deviceId} NOT purged, rolled back - the next run finds it again: ${String(e)}`
          );
        }
        continue;
      }
      this.logger.log(
        `[CRON] cleanupStaleDevices: rows purged device=${userId}:${deviceId} ` +
          `groups=${purged.groupsCleaned} queued=${purged.queuedMessagesDeleted} - routes owed, retired by the walk below`
      );
    }

    this.logger.log(
      `[CRON] cleanupStaleDevices: purged ${staleDevices.size - failed} of ${staleDevices.size} stale device(s) ` +
        `(${orphanRows.length} of them with no KeyPackage at all, ${failed} rolled back)`
    );
  }

  /**
   * Purges device-group invitations left `pending` beyond {@link STALE_PENDING_INVITATION_MS}.
   *
   * A `pending` row is created on invitation and only becomes `active` once the invited device
   * confirms it processed its Welcome. A device that joins the MLS tree but never confirms
   * (lost Welcome, zombie device reconnecting without ever processing its Welcome) leaves its
   * `pending` row forever: `getPendingInvitations` re-lists it on every sync and active members
   * re-process it in a loop (lock acquisition + tree re-read only to skip). The
   * `cleanupStaleDevices` GC does not catch it as long as the device republishes a fresh
   * KeyPackage on every connection.
   *
   * Deleting the `pending` row (+ its Redis routing entry) does NOT prevent a still-alive device
   * from recovering: it remains a user-level `GroupMember`, so on its next connection it rejoins
   * either through its Welcome still queued (separate table, 90d retention - without a new
   * commit), or through `welcome_request`, which triggers a re-add at the current epoch. The
   * threshold is therefore deliberately much shorter than the Welcome retention: it only bounds
   * how long the durable trigger/fallback is kept on the inviter side. `active` rows are never
   * touched, and `dm_group_members` only in the case below.
   *
   * **AN INVITATION LINK'S ASK THAT NOBODY ANSWERED EXPIRES WHOLE** (`GroupMember.awaitingAdmission`).
   * Its device rows alone cannot go: the joiner would then read no `awaiting-admission` row, try the
   * external join, meet the 409 its seat still earns, and raise a fresh ask on every cadence. So when
   * none of the person's device rows in the group is `active` or younger than the expiry, the seat is
   * withdrawn the way a member's Decline withdraws it ({@link expireUnansweredAsks}, under the seat
   * lock and guarded on the flag): roster row, device rows, Welcomes, the interval the link opened.
   * The joiner's next look then finds no seat - a 403, the conversation retired - and following the
   * link again is a new ask.
   *
   * **FILTERS ON `pendingSince`, AND FOR TWELVE DAYS IT FILTERED ON `updatedAt` INSTEAD.** The
   * intent was right and is unchanged - a device once `active` and then put back to `pending` by
   * {@link detectStaleDevices} gets a fresh grace window from its last state transition - but
   * `updatedAt` does not carry that. It is a TypeORM `@UpdateDateColumn`: it moves for every write,
   * and the writers are other people's clients. `detectStaleDevices` carries the rule twenty lines
   * up, won by WP-GHOST-1 on this same table: a liveness clock must be written by the thing whose
   * liveness it measures. Measured on production 2026-09-14 - 91 pending seats, this purge holding
   * 90 of them inside its window, and ONE created 32 days earlier whose `updatedAt` was two days
   * old. Its window had been reset by a write it had no part in, so it could never expire.
   */
  private cleanupStalePendingInvitations(): Promise<void> {
    // ONE TRACKED UNIT FROM ITS FIRST READ: a replica retired while this runs finishes it - the
    // expiries and their announcements included - before it exits (`finishJoinAskWorkInFlight`), so
    // no ask is expired unannounced. Tracked here, synchronously, so no await precedes it.
    return trackJoinAskWork(() => this.runStalePendingCleanup());
  }

  /** The body of {@link cleanupStalePendingInvitations}, run only as its tracked unit. */
  private async runStalePendingCleanup(): Promise<void> {
    const expiry = new Date(Date.now() - STALE_PENDING_INVITATION_MS);

    const stale = await this.deviceGroupRepo.find({
      where: { status: 'pending', pendingSince: LessThan(expiry) },
    });

    if (stale.length === 0) return;

    const { awaiting, outcomes, expired } = await expireUnansweredAsks(
      this.groupMemberRepo.manager,
      stale,
      expiry
    );
    // Each expiry committed in its own transaction: every online member's ask goes now - awaited,
    // as part of this tracked unit.
    await announceExpiredAsks(this.groupMemberRepo.manager, this.redis, expired);
    if (awaiting.size > 0) {
      this.logger.log(
        `[CRON] cleanupStalePendingInvitations: ${awaiting.size} invitation-link ask(s) awaiting a member - ${JSON.stringify(outcomes)}`
      );
    }

    for (const m of stale) {
      if (awaiting.has(seatKey(m.groupId, m.userId))) continue;
      await this.deviceGroupRepo.delete({
        userId: m.userId,
        deviceId: m.deviceId,
        groupId: m.groupId,
      });
      await this.redis.srem(`group:members:${m.groupId}`, `${m.userId}:${m.deviceId}`);
    }

    this.logger.log(
      `[CRON] cleanupStalePendingInvitations: purged ${stale.length} stale pending invitation(s)`
    );
  }

  /**
   * Purge soft-deleted group tombstones (deletedAt != null) older than 90 days, along with
   * everything the group owns - {@link deleteGroupOwnedRows} is the single allowlist of that.
   * The tombstone is kept for 90 days so that lagging devices can still observe the
   * deletion (deletedAt) and converge; after that the data has no recovery value.
   *
   * The rows and the `dm_groups` row go in ONE transaction. Until 2026-08-18 this named only the
   * two membership tables and left `mls_group_info`, `mls_commit_log`, `queued_message` and
   * `group_invites` behind for ever - and the sweep meant to catch the remains looks for orphans by
   * joining FROM the membership rows this deletes first, so it was structurally blind to exactly
   * the groups that died normally. Both holes close here.
   */
  private async cleanupSoftDeletedGroups() {
    const TOMBSTONE_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
    const cutoff = new Date(Date.now() - TOMBSTONE_MAX_AGE_MS);

    const deadGroups = await this.groupRepo.find({
      where: { deletedAt: LessThan(cutoff) },
      select: { id: true },
    });

    if (deadGroups.length === 0) return;

    const ids = deadGroups.map((g) => g.id);

    const counts = await this.groupRepo.manager.transaction(async (tx) => {
      // The `dm_groups` rows FIRST, before any row they own: the one order of
      // `utils/seat-eviction.ts`, which an eviction also takes (it moves the group's seat generation
      // before it deletes seats). Deleting the owned rows first would wait on it in a cycle.
      await tx.getRepository(Group).find({
        where: { id: In(ids) },
        select: { id: true },
        lock: { mode: 'pessimistic_write' },
      });
      const removed = await deleteGroupOwnedRows(tx, ids);
      await tx.getRepository(Group).delete(ids);
      return removed;
    });

    // After the commit: Redis cannot join the transaction, and a crash here leaves keys that
    // cleanupOrphanedRedisGroups collects - whereas deleting them first would strip a live
    // group's history if the transaction then rolled back.
    await deleteGroupRedisKeys(this.redis, ids);

    this.logger.log(
      `[CRON] cleanupSoftDeletedGroups: purged ${ids.length} tombstone(s) and ` +
        `${totalGroupOwnedRows(counts)} owned row(s): ${JSON.stringify(counts)}`
    );
  }

  /**
   * Purge push tokens whose updatedAt is older than 90 days.
   * A token not renewed for 90 days indicates an uninstalled or abandoned device;
   * continuing to send to it causes avoidable FCM/APNs errors.
   */
  private async cleanupStalePushTokens() {
    const PUSH_TOKEN_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
    const cutoff = new Date(Date.now() - PUSH_TOKEN_MAX_AGE_MS);
    // In ("userId", "deviceId") lock order, so the sweep never deadlocks with a send's stamp.
    const deleted = await deleteStalePushTokens(this.pushTokenRepo.manager, cutoff);
    if (deleted > 0) {
      this.logger.log(
        `[CRON] cleanupStalePushTokens: deleted ${deleted} token(s) not renewed in 90 days`
      );
    }
  }

  /**
   * Reclaims device revocations past their window.
   *
   * Purely hygiene, and deliberately so: the ban is already enforced by
   * {@link activeRevocationWhere} at every site that asks whether a device is banned, so a row
   * still sitting here bans nobody. That ordering matters - if this job were what enforced the
   * bound, a service that failed to run it would keep banning devices it had promised to release,
   * and nothing would say so. Deleting is what keeps a table that only ever grows from becoming
   * one nobody can reason about.
   */
  private async cleanupExpiredRevocations() {
    const result = await this.revokedDeviceRepo.delete({
      revokedAt: LessThan(activeRevocationCutoff()),
    });
    if (result.affected && result.affected > 0) {
      this.logger.log(
        `[CRON] cleanupExpiredRevocations: deleted ${result.affected} revocation(s) past their window`
      );
    }
  }

  /**
   * Deletes the counted uninvited entries (`uninvited_entries`, migration 053) first counted before
   * the retention window: the row holds what the `[UNINVITED_ENTRY]` line printed, so it is kept as
   * long as that line could be, and no longer, on the database's clock. A row deleted early only
   * lets one more report of the same entry print again; it never decides anything else. Also in the
   * initial sweep: a daily interval never fires in a service redeployed more often than daily.
   */
  private async pruneUninvitedEntries() {
    const removed = await deleteUninvitedEntriesPastRetention(
      this.queuedMessageRepo.manager,
      RETENTION_WINDOW_MS
    );
    if (removed > 0) {
      this.logger.log(
        `[CRON] pruneUninvitedEntries: deleted ${removed} counted entr${removed === 1 ? 'y' : 'ies'} past the retention window`
      );
    }
  }

  /**
   * Deletes the PIN reset attempts recorded before the retention window
   * ({@link deletePinResetAttemptsPastRetention}, which says why a pruned row decides nothing). Also in
   * the initial sweep, like every daily job.
   */
  private async prunePinResetAttempts() {
    const removed = await deletePinResetAttemptsPastRetention(
      this.queuedMessageRepo.manager,
      RETENTION_WINDOW_MS
    );
    if (removed > 0) {
      this.logger.log(
        `[CRON] prunePinResetAttempts: deleted ${removed} attempt(s) past the retention window`
      );
    }
  }

  /**
   * Reclaims one-time key packages past their own lifetime, and reports the last-resort rows past
   * theirs.
   *
   * **THE TWO HALVES ARE NOT SYMMETRIC, AND THAT IS THE WHOLE JOB.** A one-time package is spent by
   * the first Welcome built on it, so a row still sitting in the pool was never handed out and
   * nothing holds a private half waiting for it; past its `notAfter` every joiner would refuse the
   * Welcome anyway, so deleting it costs nobody a join. The device's own keystore drops the private
   * bundle by the same expiry (`prune_key_packages_expired_at`), so the two ends agree without
   * having to talk.
   *
   * The static last-resort row cannot be deleted for the same reason it exists: it is what
   * `resolveKeyPackagePayloadForDevice` falls back on, and removing it would make the device
   * uninvitable rather than merely unjoinable - `getUserDevices` reads this table. Only the device
   * itself can repair the state, by minting a fresh package and re-registering, which it does on
   * its next connection. So this half is a REPORT, and it is the first thing in this estate able to
   * SEE the condition at all: on 2026-09-16, 4 rows were aged and 2 accounts had a join stuck on
   * one, found by a hand query nobody would have thought to run.
   */
  /**
   * Releases the avatar pins media-service still holds for requests that are gone, deciding each
   * from the group rows ({@link reapAvatarPins}). Every 15 minutes: a pin costs nothing but a
   * delayed reclaim, and the age only nominates it.
   */
  private async reapAvatarPins() {
    const summary = await reapAvatarPins(async (ids) => {
      const rows = await this.groupRepo.find({
        select: { id: true, imageMediaId: true },
        where: { imageMediaId: In(ids) },
      });
      return new Set(rows.map((r) => r.imageMediaId as string));
    });
    if (summary.committed + summary.abandoned + summary.failed > 0) {
      this.logger.log(
        `[CRON] reapAvatarPins: ${summary.committed} committed, ${summary.abandoned} abandoned, ${summary.failed} failed`
      );
    }
  }

  private async reclaimExpiredKeyPackages() {
    const reclaimed = await this.oneTimeKeyPackageRepo
      .createQueryBuilder()
      .delete()
      // TOTAL, LIKE THE TWO READ SITES: `IS NOT NULL AND <= now()` left every undated row in place
      // for ever, and undated rows were arriving at ~290 a day on production on 2026-09-18. They are
      // exactly the rows the resolver could not judge, so they are exactly the ones worth reclaiming.
      // The NEGATION of what the claim serves, from the one spelling, so nothing is reclaimed that a
      // claim would still hand out and nothing is left that it would refuse.
      .where(`NOT (${usableOneTimePackage()})`)
      .execute();
    if (reclaimed.affected && reclaimed.affected > 0) {
      this.logger.log(
        `[CRON] reclaimExpiredKeyPackages: deleted ${reclaimed.affected} one-time package(s) past their lifetime`
      );
    }

    // THE SAME TWO ARMS THE RESOLVER REFUSES ON, or this report is blind to the population it
    // exists to name. It asked for `notAfter IS NOT NULL` alone, and that column is written only at
    // `register-device`: on 2026-09-18, 36 of 719 rows carried a date and none of them had elapsed,
    // so this warning had never once fired while three devices sat unjoinable. The second arm is
    // `lastResortDeadline`'s proof - the package is at least as old as its row - spelled in SQL.
    const staleFallbacks = await this.keyPackageRepo
      .createQueryBuilder('kp')
      .select('kp.userId', 'userId')
      .addSelect('kp.deviceId', 'deviceId')
      .addSelect('kp.notAfter', 'notAfter')
      .addSelect('kp.createdAt', 'createdAt')
      .where(
        `(kp."notAfter" IS NOT NULL AND kp."notAfter" <= now())
         OR (kp."notAfter" IS NULL AND (kp."createdAt" AT TIME ZONE 'UTC') + interval '${KEY_PACKAGE_LIFETIME_DAYS} days' <= now())`
      )
      .orderBy('kp."notAfter"', 'ASC', 'NULLS LAST')
      .limit(20)
      .getRawMany<{ userId: string; deviceId: string; notAfter: Date | null; createdAt: Date }>();
    // EACH DEVICE IS ACCUSED ONCE (ledger: {@link settleAccusations}). The state is permanent until
    // the owner reconnects, so the hourly run and every boot used to repeat the same names; now a
    // device is named when it first holds an expired package and leaves the ledger, with one LOG
    // line, when it stops (republished, or gone). The state is the ARM that named it, never a date
    // or a clock. Always settled, even with none, so a healed device is released.
    const named = staleFallbacks.map((r) => ({
      id: `${r.userId}/${r.deviceId}`,
      state:
        lastResortDeadline({ notAfter: r.notAfter, createdAt: new Date(r.createdAt) })?.reason ??
        'unknown',
      row: r,
    }));
    const { fresh, known } = await settleAccusations(
      this.keyPackageRepo.manager,
      REPORT_KINDS.expiredLastResort,
      named,
      this.logger,
      '[CRON] reclaimExpiredKeyPackages'
    );
    this.logger.debug(
      `[CRON] reclaimExpiredKeyPackages: ${fresh.length} fresh, ${known.length} known expired last-resort package(s)`
    );
    if (fresh.length === 0) return;
    // NAMED, not counted: the repair is per device and a total tells nobody which one to look at.
    // The cap is what keeps a bad day from being a log flood; the count above it says how bad.
    const total = await this.keyPackageRepo
      .createQueryBuilder('kp')
      .where(
        `(kp."notAfter" IS NOT NULL AND kp."notAfter" <= now())
         OR (kp."notAfter" IS NULL AND (kp."createdAt" AT TIME ZONE 'UTC') + interval '${KEY_PACKAGE_LIFETIME_DAYS} days' <= now())`
      )
      .getCount();
    this.logger.warn(
      `[CRON] reclaimExpiredKeyPackages: ${total} device(s) hold an EXPIRED last-resort package - ` +
        'every join addressed to one is refused until its owner reconnects and republishes. ' +
        `Newly named (${known.length} named earlier, unchanged): ` +
        fresh
          .map((f) => {
            // WHICH ARM NAMED IT, because the repair differs: a reported date is the package's
            // own, where a proven one is only the bound that outlived it.
            const d = lastResortDeadline({
              notAfter: f.row.notAfter,
              createdAt: new Date(f.row.createdAt),
            });
            return `${f.id}@${d ? `${d.reason}:${d.at.toISOString()}` : 'unknown'}`;
          })
          .join(' ')
    );
  }

  /**
   * Collects the groups that no longer have a row in `dm_groups` and still own something.
   *
   * TWO DISCOVERIES, ONE REPAIR, and it used to be two of each. A "ghost group" sweep joined two
   * membership tables and called {@link MessagingService.purgeOrphanGroups}; a separate Redis sweep
   * scanned `group:members:*` and, for a group absent from `dm_groups`, deleted THAT KEY BY HAND.
   * The second was a shorter answer to the same question, and it made the residue it left
   * undiscoverable: the `history:` stream stayed, and the key that had been the only way to reach
   * it was gone. Nothing would name that group again - no tombstone for the 90-day reaper, no
   * membership row for the ghost sweep, no key for the key sweep.
   *
   * Both halves now only FIND. `findOrphanGroupIds` asks every table in the allowlist, not the two
   * it used to name, and `scanGroupRedisKeyOwners` every key shape the purge deletes. What is done
   * about a group is decided in exactly one place, {@link MessagingService.purgeOrphanGroups},
   * which is also what the two request-driven callers use - so a frame fetch, a history read and
   * this cron repair an orphan identically.
   *
   * The Redis half returns OWNERS rather than orphans, live groups included: deciding presence
   * here would be a second copy of the purge's own read. They are handed over in chunks so one
   * `IN (...)` never carries the whole estate.
   *
   * Every 6 h - the tighter of the two cadences it replaces, because residue is only ever repaired
   * when somebody looks for it.
   */
  private async cleanupOrphanGroups() {
    const fromRows = await findOrphanGroupIds(this.groupRepo.manager);
    const fromRedis = await scanGroupRedisKeyOwners(this.redis, (line) => this.logger.warn(line));
    const candidates = [...new Set([...fromRows, ...fromRedis])];
    if (candidates.length === 0) return;

    let purged = 0;
    let failedChunks = 0;
    for (let i = 0; i < candidates.length; i += AppController.ORPHAN_PURGE_CHUNK) {
      const chunk = candidates.slice(i, i + AppController.ORPHAN_PURGE_CHUNK);
      // PER CHUNK: one chunk that throws is said and the next still runs, so a bad candidate can
      // never leave every real orphan after it unpurged.
      try {
        const { deliverable, tombstoned } = await this.messagingService.purgeOrphanGroups(chunk);
        purged += chunk.length - deliverable.size - tombstoned.size;
      } catch (e) {
        failedChunks++;
        this.logger.error(
          `[CRON] cleanupOrphanGroups: chunk of ${chunk.length} candidate(s) failed, continuing: ${String(e)}`
        );
      }
    }

    this.logger.log(
      `[CRON] cleanupOrphanGroups: ${candidates.length} candidate(s) ` +
        `(${fromRows.length} by row, ${fromRedis.size} by key), ${purged} absent and purged` +
        (failedChunks > 0 ? `, ${failedChunks} chunk(s) FAILED` : '')
    );
  }
}
