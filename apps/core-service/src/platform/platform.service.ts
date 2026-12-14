import axios from 'axios';
import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import {
  MEDIA_MAX_MB,
  PlatformConfig,
  type CallAnswerUnlockMode,
  type CallRelay,
  type CallsMode,
  type CheckpointSkipMode,
  type GroupCallsMode,
  type LivesMode,
  type LiveReplaysMode,
  type MailMode,
  type PushMode,
} from './entities/platform-config.entity';
import { PlatformConfigChange } from './entities/platform-config-change.entity';
import { decodeJournalCursor, encodeJournalCursor } from '../users/admin-flag-journal';
import { UpdatePlatformConfigDto } from './dto/update-platform-config.dto';
import { RETENTION_SETTINGS, type RetentionDays } from './retention';
import {
  notifyMediaRetentionChanged,
  readMediaRetentionHeld,
  retentionAppliedState,
  type MediaHeldRetention,
  type MediaRefusalReason,
  type MediaRetentionReport,
  type RetentionAppliedState,
} from './retention-notice';
import { compareSemver } from './semver';
import { deployedVersion } from './deployed-version';
import { describeHttpError } from '../common/http-error-log';
import {
  internalSocialRequestConfig,
  providerActivatedUrl,
} from '../payment/social-internal-client';
import type { PaymentProviderId } from '../payment/payment-provider.interface';

/** Whether media-service stamps the durations the platform holds, for the admin page. */
export type RetentionApplied = {
  state: RetentionAppliedState;
  /** Why media-service answered without its durations (`state: 'refused'`), or null. */
  refusal: { status: number; reason: MediaRefusalReason } | null;
  configured: MediaHeldRetention;
  /** What media-service holds, null before its first read or when it did not say. */
  media: MediaHeldRetention | null;
  /** When media-service read what it holds (ISO), or null. */
  mediaReadAt: string | null;
};

export type PlatformConfigPublic = {
  maintenanceEnabled: boolean;
  maintenanceMessage: string | null;
  minClientVersion: string;
  paymentProvider: PaymentProviderId;
  callsMode: CallsMode;
  livesMode: LivesMode;
  pushMode: PushMode;
  checkpointSkipMode: CheckpointSkipMode;
  callAnswerUnlockMode: CallAnswerUnlockMode;
  liveReplaysMode: LiveReplaysMode;
  mailMode: MailMode;
  groupCallsMode: GroupCallsMode;
  callRelay: CallRelay;
  mediaMaxMb: number;
} & RetentionDays;

/**
 * Typed codes in the body of the platform-admin refusals, so the admin screen maps a refusal by
 * CODE and never by its English prose.
 *
 * `WITHHELD_RELEASE_INCOMPLETE` (502): the payment provider IS saved, but social-service did not
 * release every withheld product. The body also carries the saved `config`, so the screen can show
 * the truth rather than "nothing was saved", and the dedicated release action repeats the sweep.
 * `PAYMENTS_DISABLED` (400): the release action was asked while the provider is `disabled`.
 */
export const PLATFORM_ERROR_CODES = {
  WITHHELD_RELEASE_INCOMPLETE: 'WITHHELD_RELEASE_INCOMPLETE',
  PAYMENTS_DISABLED: 'PAYMENTS_DISABLED',
} as const;

/** One journal row as the route serves it: ids only, values as text, the time at microsecond precision. */
export interface PlatformConfigJournalRow {
  id: string;
  actorId: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  at: string;
}

/** One page, newest first, and the cursor of the next one (`null` on the last). */
export interface PlatformConfigJournalPage {
  rows: PlatformConfigJournalRow[];
  next: string | null;
}

/** How many withheld products social-service put on sale, and how many associations it missed. */
export type WithheldReleaseResult = { released: number; failed: number };

/** Same budget as the sibling core -> social-service calls (see payment/webhook.controller.ts). */
const SOCIAL_RELEASE_TIMEOUT_MS = 15_000;

const DEFAULT_ROW: PlatformConfig = {
  id: 1,
  maintenanceEnabled: false,
  maintenanceMessage: null,
  minClientVersion: '0.0.0',
  paymentProvider: 'disabled',
  callsMode: 'off',
  livesMode: 'off',
  pushMode: 'full',
  checkpointSkipMode: 'off',
  callAnswerUnlockMode: 'off',
  liveReplaysMode: 'off',
  mailMode: 'off',
  groupCallsMode: 'off',
  callRelay: 'none',
  mediaMaxMb: MEDIA_MAX_MB.default,
  lydiaContractAnniversary: null,
  lydiaContract: null,
  ...retentionDefaults(),
};

/** Every retention setting at the value its column is created with (migration 025). */
function retentionDefaults(): RetentionDays {
  return Object.fromEntries(
    RETENTION_SETTINGS.map((setting) => [setting.key, setting.defaultDays])
  ) as RetentionDays;
}

/** Reads and updates the singleton platform configuration row in PostgreSQL. */
@Injectable()
export class PlatformService implements OnModuleInit {
  private readonly logger = new Logger(PlatformService.name);

  constructor(
    @InjectRepository(PlatformConfig)
    private readonly repo: Repository<PlatformConfig>,
    private readonly dataSource: DataSource
  ) {}

  /** Ensures the singleton config row exists on service startup. */
  async onModuleInit(): Promise<void> {
    await this.ensureDefaults();
  }

  /** Creates the default row when missing (id=1). */
  async ensureDefaults(): Promise<void> {
    const existing = await this.repo.findOne({ where: { id: 1 } });
    if (existing) return;
    this.logger.debug('Creating default platform_config row');
    await this.repo.save({ ...DEFAULT_ROW });
  }

  /**
   * The read every concurrent {@link getConfig} caller joins - ONE in flight, never a TTL cache: it is
   * dropped the moment it settles, and a config write drops it too, so no caller IN THIS PROCESS
   * that arrives after a write returned joins a read that started before it. Another replica is not
   * told: it may answer a pre-write value for the time of one query it started before the write.
   */
  private configInFlight: Promise<PlatformConfigPublic> | null = null;

  /**
   * The last retention-applied state this process LOGGED (`state` plus what distinguishes it), so a
   * page view logs only a CHANGE - an admin reloading the page while media-service is behind writes
   * one line, not one per load. Null before the first check.
   */
  private lastRetentionApplied: string | null = null;

  /**
   * Whether media-service stamps new conversation files with the durations the platform holds -
   * compared from the columns and what media-service reports holding, never remembered here, so a
   * lost notice is SEEN on the admin page until it is re-sent (docs/wiki/retention-settings.md).
   */
  async retentionApplied(): Promise<RetentionApplied> {
    const row = await this.repo.findOneOrFail({ where: { id: 1 } });
    const configured = {
      chatReelDays: row.retentionChatReelDays,
      idleFileDays: row.retentionIdleFileDays,
    };
    const media = await readMediaRetentionHeld();
    const state = retentionAppliedState(configured, media);
    this.logRetentionAppliedChange(state, configured, media);
    return {
      state,
      refusal: media.kind === 'refused' ? { status: media.status, reason: media.reason } : null,
      configured,
      media: media.kind === 'held' ? media.held : null,
      mediaReadAt: media.kind === 'held' ? media.readAt : null,
    };
  }

  /** One line per CHANGE of the retention-applied state, at the level its new state deserves. */
  private logRetentionAppliedChange(
    state: RetentionAppliedState,
    configured: MediaHeldRetention,
    media: MediaRetentionReport
  ): void {
    const detail =
      media.kind === 'held'
        ? media.held
          ? `media holds ${media.held.chatReelDays} / ${media.held.idleFileDays}`
          : 'media holds nothing yet'
        : media.kind === 'refused'
          ? `media answered ${media.status} (${media.reason})`
          : `media unreachable (${media.cause})`;
    const key = `${state}:${detail}`;
    if (key === this.lastRetentionApplied) return;
    const previous = this.lastRetentionApplied;
    this.lastRetentionApplied = key;
    const line = `[RETENTION] retention applied to files: ${state} - configured chat reels ${configured.chatReelDays} / idle files ${configured.idleFileDays} days, ${detail}`;
    if (state === 'applied') {
      if (previous !== null) this.logger.log(line);
      return;
    }
    this.logger.warn(line);
  }

  /** Sends the notice again (the admin's "Renvoyer"), then answers the state it left. */
  async resendRetentionNotice(by: string): Promise<RetentionApplied> {
    this.logger.log(`[RETENTION] notice to media-service re-sent by=${by}`);
    await notifyMediaRetentionChanged(this.logger);
    return this.retentionApplied();
  }

  /**
   * Returns current platform settings for public version endpoint and auth guards.
   *
   * Every `/api/auth/verify` asks it (the maintenance check), so it is ONE query when the row exists
   * (it always does after the first boot) - `ensureDefaults` runs only when that read finds none -
   * and concurrent callers share one read (`configInFlight`), the answer being the same for all.
   */
  getConfig(): Promise<PlatformConfigPublic> {
    if (this.configInFlight) return this.configInFlight;
    const read = this.readConfig().finally(() => {
      if (this.configInFlight === read) this.configInFlight = null;
    });
    this.configInFlight = read;
    return read;
  }

  /** One read of the row; the default row is written only when none exists yet. */
  private async readConfig(): Promise<PlatformConfigPublic> {
    const row = await this.repo.findOne({ where: { id: 1 } });
    if (row) return toPublic(row);
    this.logger.debug('getConfig: no platform_config row yet - writing the defaults');
    await this.ensureDefaults();
    return toPublic(await this.repo.findOneOrFail({ where: { id: 1 } }));
  }

  /**
   * Applies a partial update from a global admin and returns the new config. `actor` is the
   * administrator's user id: the switches that can shut every client out (the min-version raise
   * and the calls and lives kill switches) name who moved them, shortened to 8 characters like the other audit
   * lines - enough to find the account, not a full id copied into every log line.
   */
  async updateConfig(dto: UpdatePlatformConfigDto, actor: string): Promise<PlatformConfigPublic> {
    const by = actor.slice(0, 8);
    await this.ensureDefaults();
    // Read for the guards and the "from -> to" lines only. What is written is the columns this
    // request names, as ONE `UPDATE` of the row - never a save of the row read: a save writes back
    // every column another administrator changed since this read, a kill switch included.
    const row = await this.repo.findOneOrFail({ where: { id: 1 } });
    const changes: QueryDeepPartialEntity<PlatformConfig> = {};

    if (dto.maintenanceEnabled !== undefined) {
      changes.maintenanceEnabled = dto.maintenanceEnabled;
    }
    if (dto.maintenanceMessage !== undefined) {
      const trimmed = dto.maintenanceMessage?.trim() ?? '';
      changes.maintenanceMessage = trimmed.length > 0 ? trimmed : null;
    }
    if (dto.minClientVersion !== undefined) {
      const wanted = dto.minClientVersion.trim();
      // A CEILING ON THE ONE CONTROL THAT CAN LOCK OUT EVERY CLIENT AT ONCE.
      //
      // The DTO already refuses anything that is not `major.minor.patch`, so the value reaching here
      // is well-formed - and well-formed is not the same as possible. `1.14.0` for `0.14.0` is a
      // single keystroke and demands a client newer than any that has ever been built, which no user
      // can satisfy by updating. Nothing checked it: v0.14.0's raise locked out every iOS user the
      // App Store had not reached (see docs/wiki/legacy-compatibility.md).
      //
      // WHAT THIS CATCHES AND WHAT IT CANNOT. Above the deployed version is always wrong, so it is
      // refused. AT or below is accepted, which does NOT make it safe - the real hazard is a raise
      // above what the app stores have actually shipped, and no server can see App Store review
      // state. This is a typo guard on a platform-wide switch, not a substitute for the shipping
      // order that page describes.
      const deployed = deployedVersion();
      if (deployed === null) {
        // ACCUSING, NOT INFORMATIONAL: the guard did not run, and the next lockout will be the first
        // anyone hears of it. Allowing is still right - an administrator asked for this explicitly,
        // and refusing every raise because a file could not be read would be a read failure
        // masquerading as a policy.
        this.logger.warn(
          `minClientVersion set to ${wanted} WITHOUT the deployed-version bound - package.json ` +
            `could not be read, so nothing verified that a client able to satisfy it exists`
        );
      } else if (compareSemver(wanted, deployed) > 0) {
        throw new BadRequestException(
          `minClientVersion ${wanted} is above this server's own version ${deployed}: no client ` +
            `that can satisfy it has been built, so every client would be locked out.`
        );
      }
      // THE RAISE ITSELF IS WORTH A LINE, and it used to share a `debug` with the payment provider.
      // Every client's access turns on this value; a change to it should not need log level tuning
      // to be found afterwards.
      if (wanted !== row.minClientVersion) {
        this.logger.warn(
          `minClientVersion ${row.minClientVersion} -> ${wanted} (deployed ${deployed ?? 'unknown'}) by=${by}`
        );
      }
      changes.minClientVersion = wanted;
    }
    if (dto.paymentProvider !== undefined) {
      changes.paymentProvider = dto.paymentProvider;
    }
    if (dto.callsMode !== undefined) {
      // THE KILL SWITCH MOVING IS WORTH A LINE OF ITS OWN, at warn like the min-version raise: every
      // call on the estate turns on it, and "who closed calls, when" must be in the log without
      // debug logging having been on.
      if (dto.callsMode !== row.callsMode) {
        this.logger.warn(`callsMode ${row.callsMode} -> ${dto.callsMode} by=${by}`);
      }
      changes.callsMode = dto.callsMode;
    }
    if (dto.livesMode !== undefined) {
      // Same reason as the calls switch: every live on the estate turns on it, so who opened or
      // closed lives, and when, is a warn line rather than a debug one.
      if (dto.livesMode !== row.livesMode) {
        this.logger.warn(`livesMode ${row.livesMode} -> ${dto.livesMode} by=${by}`);
      }
      changes.livesMode = dto.livesMode;
    }
    if (dto.pushMode !== undefined) {
      // What Google and Apple are told about every conversation on the estate turns on it, so who
      // moved it, and when, is a warn line - the register and the privacy policy follow its state.
      if (dto.pushMode !== row.pushMode) {
        this.logger.warn(`pushMode ${row.pushMode} -> ${dto.pushMode} by=${by}`);
      }
      changes.pushMode = dto.pushMode;
    }
    if (dto.checkpointSkipMode !== undefined) {
      // How durable every client's MLS state is between two checkpoints turns on it, so who moved
      // it, and when, is a warn line like the other switches.
      if (dto.checkpointSkipMode !== row.checkpointSkipMode) {
        this.logger.warn(
          `checkpointSkipMode ${row.checkpointSkipMode} -> ${dto.checkpointSkipMode} by=${by}`
        );
      }
      changes.checkpointSkipMode = dto.checkpointSkipMode;
    }
    if (dto.callAnswerUnlockMode !== undefined) {
      // Whether a call answered on the native ring joins before the app lock is passed turns on it -
      // what the lock means on every phone - so who moved it, and when, is a warn line.
      if (dto.callAnswerUnlockMode !== row.callAnswerUnlockMode) {
        this.logger.warn(
          `callAnswerUnlockMode ${row.callAnswerUnlockMode} -> ${dto.callAnswerUnlockMode} by=${by}`
        );
      }
      changes.callAnswerUnlockMode = dto.callAnswerUnlockMode;
    }
    if (dto.liveReplaysMode !== undefined) {
      // Whether the lives started from now on are kept three days turns on it - a retention the
      // register and the privacy policy describe - so who moved it, and when, is a warn line.
      if (dto.liveReplaysMode !== row.liveReplaysMode) {
        this.logger.warn(
          `liveReplaysMode ${row.liveReplaysMode} -> ${dto.liveReplaysMode} by=${by}`
        );
      }
      changes.liveReplaysMode = dto.liveReplaysMode;
    }
    if (dto.mailMode !== undefined) {
      // Whether the Mail tab appears for students and staff - who moved it, and when, is a warn line.
      if (dto.mailMode !== row.mailMode) {
        this.logger.warn(`mailMode ${row.mailMode} -> ${dto.mailMode} by=${by}`);
      }
      changes.mailMode = dto.mailMode;
    }
    if (dto.groupCallsMode !== undefined) {
      // Whether a group conversation may start a call - a peer-to-peer mesh that shows members'
      // network addresses to each other - so who moved it, and when, is a warn line like callsMode's.
      if (dto.groupCallsMode !== row.groupCallsMode) {
        this.logger.warn(`groupCallsMode ${row.groupCallsMode} -> ${dto.groupCallsMode} by=${by}`);
      }
      changes.groupCallsMode = dto.groupCallsMode;
    }
    if (dto.callRelay !== undefined) {
      // Which relay carries a group call - with `call-service`, every group call's media crosses our
      // server (encrypted end to end) - so who moved it, and when, is a warn line like callsMode's.
      if (dto.callRelay !== row.callRelay) {
        this.logger.warn(`callRelay ${row.callRelay} -> ${dto.callRelay} by=${by}`);
      }
      changes.callRelay = dto.callRelay;
    }
    if (dto.mediaMaxMb !== undefined) {
      // The ceiling of every upload on the estate (posts, messages, documents) turns on it, and the
      // load on the server with it, so who moved it, and when, is a warn line.
      if (dto.mediaMaxMb !== row.mediaMaxMb) {
        this.logger.warn(`mediaMaxMb ${row.mediaMaxMb} -> ${dto.mediaMaxMb} by=${by}`);
      }
      changes.mediaMaxMb = dto.mediaMaxMb;
    }
    let retentionMoved = false;
    for (const setting of RETENTION_SETTINGS) {
      const wanted = dto[setting.key];
      if (wanted === undefined) continue;
      // How long members' content is kept turns on it - a duration the register and the privacy
      // policy state - so who moved it, and when, is a warn line. It applies to content created from
      // now on: each service stamps the expiry of a new item from the value in force.
      if (wanted !== row[setting.key]) {
        this.logger.warn(`${setting.key} ${row[setting.key]} -> ${wanted} days by=${by}`);
        retentionMoved = true;
      }
      changes[setting.key] = wanted;
    }

    if (Object.keys(changes).length > 0) {
      // ONE transaction: the column UPDATE and a journal row per field that REALLY changed, so a
      // row of `platform_config_changes` exists exactly when a value moved (migration 045). The
      // "from" is read under a row lock inside the transaction, never from the read above: two
      // administrators racing would otherwise both journal the same "from".
      const journalled = await this.dataSource.transaction(async (manager) => {
        const before = await manager.findOneOrFail(PlatformConfig, {
          where: { id: 1 },
          lock: { mode: 'pessimistic_write' },
        });
        const updated = await manager.update(PlatformConfig, { id: 1 }, changes);
        if (updated.affected !== 1) {
          // `ensureDefaults` made the row above, and nothing deletes it: a miss is a broken estate.
          this.logger.error(
            `Platform config update found no row affected=${updated.affected ?? 'unknown'}`
          );
          throw new Error('platform_config row missing');
        }
        const moved = diffConfigChanges(before, changes);
        if (moved.length > 0) {
          await manager.insert(
            PlatformConfigChange,
            moved.map((change) => ({ actorId: actor, ...change }))
          );
        }
        return moved.length;
      });
      this.logger.debug(
        `[PLATFORM_CONFIG] journal rows=${journalled} fields=${Object.keys(changes).join(',')} by=${by}`
      );
    }
    // A read started before this write may still be in flight: no later caller may join it.
    this.configInFlight = null;
    const saved = await this.repo.findOneOrFail({ where: { id: 1 } });
    this.logger.debug(
      `Platform config updated fields=${Object.keys(changes).join(',') || 'none'} maintenance=${saved.maintenanceEnabled} minClient=${saved.minClientVersion} paymentProvider=${saved.paymentProvider} callsMode=${saved.callsMode} livesMode=${saved.livesMode} pushMode=${saved.pushMode} checkpointSkipMode=${saved.checkpointSkipMode} callAnswerUnlockMode=${saved.callAnswerUnlockMode} liveReplaysMode=${saved.liveReplaysMode} mailMode=${saved.mailMode} groupCallsMode=${saved.groupCallsMode} callRelay=${saved.callRelay} mediaMaxMb=${saved.mediaMaxMb} retention=${RETENTION_SETTINGS.map((setting) => `${setting.key}:${saved[setting.key]}`).join(',')}`
    );
    // Media-service HOLDS the durations it stamps (it has no database): told after the save, it
    // re-reads them. Best-effort and logged; the save stands either way.
    if (retentionMoved) await notifyMediaRetentionChanged(this.logger);
    if (dto.paymentProvider !== undefined) {
      if (dto.paymentProvider === 'disabled') {
        this.logger.warn(`paymentProvider -> disabled by=${by}`);
      } else {
        this.logger.warn(`paymentProvider -> ${dto.paymentProvider} by=${by}`);
        // EVERY PATCH THAT SETS AN ACTIVE PROVIDER ASKS, NOT ONLY A CHANGE: the release is idempotent.
        // A failure here is NOT repeated through this form (it only sends what changed, so a reload
        // sends no provider at all): `releaseWithheldProducts` is the explicit retry.
        await this.sweepWithheldProducts(toPublic(saved));
      }
    }
    return toPublic(saved);
  }

  /**
   * One page of the journal of platform setting changes, newest first, ordered and paged on
   * `(at, id)` like the admin-flag journal: a page costs the same at any depth and a row written
   * meanwhile never shifts the next one. `limit` defaults to 50, at most 200; `cursor` is the
   * previous page's `next`. The time is read as text at microsecond precision.
   */
  async listConfigChanges(
    opts: { limit?: number; cursor?: string } = {}
  ): Promise<PlatformConfigJournalPage> {
    const take = Math.min(Math.max(Math.trunc(opts.limit ?? 50) || 50, 1), 200);
    const after = opts.cursor ? decodeJournalCursor(opts.cursor) : null;
    this.logger.debug(`[PLATFORM_CONFIG] journal read take=${take} paged=${after !== null}`);
    const params: unknown[] = [take + 1];
    let where = '';
    if (after) {
      params.push(after.at, after.id);
      where = 'WHERE ("at", id) < ($2::timestamptz, $3::uuid)';
    }
    const found: PlatformConfigJournalRow[] = await this.dataSource.query(
      `SELECT id, "actorId", "field", "oldValue", "newValue",
              to_char("at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "at"
         FROM platform_config_changes ${where}
        ORDER BY "at" DESC, id DESC
        LIMIT $1`,
      params
    );
    const rows = found.slice(0, take);
    const last = rows[rows.length - 1];
    return {
      rows,
      next: found.length > take && last ? encodeJournalCursor({ at: last.at, id: last.id }) : null,
    };
  }

  /**
   * The administrator's explicit, idempotent "release withheld products" action: the retry for a
   * sweep that failed after the provider was saved, which never depends on the settings form's
   * diff. Refused with `PAYMENTS_DISABLED` while payments are off - nothing could be released then.
   */
  async releaseWithheldProducts(actor: string): Promise<WithheldReleaseResult> {
    const by = actor.slice(0, 8);
    const config = await this.getConfig();
    if (config.paymentProvider === 'disabled') {
      this.logger.warn(`withheld-products release refused: payments are disabled by=${by}`);
      throw new BadRequestException({
        statusCode: 400,
        code: PLATFORM_ERROR_CODES.PAYMENTS_DISABLED,
        message: 'Payments are disabled platform-wide; nothing can be released.',
      });
    }
    this.logger.warn(
      `withheld-products release asked by=${by} (provider=${config.paymentProvider})`
    );
    return this.sweepWithheldProducts(config);
  }

  /**
   * Tells social-service payments are on, so the boutique products withheld while they were
   * disabled go on sale (an event at the point the state changes, not a timer). Runs AFTER the save,
   * because social-service re-reads the provider from `payments/provider`. A failure is surfaced to
   * the administrator rather than swallowed, as a 502 carrying `WITHHELD_RELEASE_INCOMPLETE` and the
   * saved `config`: the provider IS switched, the release is what is missing.
   */
  private async sweepWithheldProducts(
    config: PlatformConfigPublic
  ): Promise<WithheldReleaseResult> {
    let result: WithheldReleaseResult;
    try {
      const { data } = await axios.post<WithheldReleaseResult>(providerActivatedUrl(), undefined, {
        ...internalSocialRequestConfig(),
        timeout: SOCIAL_RELEASE_TIMEOUT_MS,
      });
      this.logger.log(
        `provider activated: social-service released=${data.released} failed=${data.failed}`
      );
      if (data.failed > 0) {
        throw new Error(`${data.failed} association(s) could not be released`);
      }
      result = data;
    } catch (err: unknown) {
      this.logger.error(
        `provider active but the withheld products were NOT all released: ${describeHttpError(err)}`
      );
      throw new BadGatewayException({
        statusCode: 502,
        code: PLATFORM_ERROR_CODES.WITHHELD_RELEASE_INCOMPLETE,
        message:
          'Payment provider saved, but withheld products could not all be released; use the release action to retry.',
        config,
      });
    }
    return result;
  }

  /** True when maintenance is on and the caller is not a global admin. */
  isAccessBlockedByMaintenance(config: PlatformConfigPublic, isGlobalAdmin: boolean): boolean {
    return config.maintenanceEnabled && !isGlobalAdmin;
  }
}

/**
 * The fields of `changes` whose value differs from the row as it stood: the journal's rows. A field
 * sent with the value it already holds is not a change and writes nothing. Values are kept as text
 * (`null` stays `null`), so one column holds a switch, a number and a message alike.
 */
export function diffConfigChanges(
  before: PlatformConfig,
  changes: QueryDeepPartialEntity<PlatformConfig>
): { field: string; oldValue: string | null; newValue: string | null }[] {
  const asText = (value: unknown): string | null =>
    value === null || value === undefined ? null : String(value);
  const moved: { field: string; oldValue: string | null; newValue: string | null }[] = [];
  for (const [field, next] of Object.entries(changes)) {
    const oldValue = asText((before as unknown as Record<string, unknown>)[field]);
    const newValue = asText(next);
    if (oldValue !== newValue) moved.push({ field, oldValue, newValue });
  }
  return moved;
}

function toPublic(row: PlatformConfig): PlatformConfigPublic {
  return {
    maintenanceEnabled: row.maintenanceEnabled,
    maintenanceMessage: row.maintenanceMessage,
    minClientVersion: row.minClientVersion,
    paymentProvider: row.paymentProvider,
    callsMode: row.callsMode,
    livesMode: row.livesMode,
    pushMode: row.pushMode,
    checkpointSkipMode: row.checkpointSkipMode,
    callAnswerUnlockMode: row.callAnswerUnlockMode,
    liveReplaysMode: row.liveReplaysMode,
    mailMode: row.mailMode,
    groupCallsMode: row.groupCallsMode,
    callRelay: row.callRelay,
    mediaMaxMb: row.mediaMaxMb,
    retentionReelDays: row.retentionReelDays,
    retentionLiveReplayDays: row.retentionLiveReplayDays,
    retentionChatReelDays: row.retentionChatReelDays,
    retentionIdleFileDays: row.retentionIdleFileDays,
  };
}
