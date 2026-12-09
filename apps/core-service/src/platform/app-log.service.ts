import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  PayloadTooLargeException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { SWEEP_INTERVAL_MS } from '../auth/auth-sessions.service';
import { AppLogSubmission } from './entities/app-log-submission.entity';

/** The stable codes of a refused submission, carried in the body so the client types them. */
export const APP_LOG_ERROR_CODES = {
  /** 413: the text is over {@link APP_LOG_MAX_BYTES}; nothing is stored, nothing is truncated. */
  TOO_LARGE: 'APP_LOG_TOO_LARGE',
  /** 429: the account already sent {@link APP_LOG_DAILY_LIMIT} logs in the last 24 hours. */
  RATE_LIMITED: 'APP_LOG_RATE_LIMITED',
  /** 400: the body is not `{ text, version, platform }` of non-empty strings. */
  INVALID: 'APP_LOG_INVALID',
} as const;

/** The most a log may weigh, in UTF-8 bytes. The in-app log is ~2 MiB at most, header included. */
export const APP_LOG_MAX_BYTES = 4 * 1024 * 1024;
/** How many logs one account may send in a rolling 24 hours: counted from the table, not a timer. */
export const APP_LOG_DAILY_LIMIT = 5;
/** How long a log is kept (owner, 2026-12-09), then deleted by {@link AppLogRetentionService}. */
export const APP_LOG_RETENTION_DAYS = 30;
/** The most rows the admin list answers. */
export const APP_LOG_LIST_LIMIT = 200;

/** What the admin list shows of a log: everything but its text. */
export type AppLogSummary = {
  id: string;
  userId: string;
  appVersion: string;
  platform: string;
  sizeBytes: number;
  receivedAt: Date;
};

/** A parsed, validated submission. */
export type AppLogInput = { text: string; version: string; platform: string };

/** Validates the body by hand: a 400 `APP_LOG_INVALID` names nothing it was sent. */
export function parseAppLogInput(body: unknown): AppLogInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const ok = (v: unknown, max: number): v is string =>
    typeof v === 'string' && v.length > 0 && v.length <= max;
  if (!ok(b.text, APP_LOG_MAX_BYTES * 4) || !ok(b.version, 64) || !ok(b.platform, 32)) {
    throw new BadRequestException({
      code: APP_LOG_ERROR_CODES.INVALID,
      message: 'Expected { text, version, platform } as non-empty strings',
    });
  }
  return { text: b.text, version: b.version, platform: b.platform };
}

/** Stores the logs members send, lists and reads them for platform admins (docs/wiki/app-log-submission.md). */
@Injectable()
export class AppLogService {
  private readonly logger = new Logger(AppLogService.name);

  constructor(
    @InjectRepository(AppLogSubmission) private readonly repo: Repository<AppLogSubmission>,
    private readonly dataSource: DataSource
  ) {}

  /**
   * Stores one log. Over the cap: 413, never truncated. Over the daily count: 429. The count and the
   * insert share one transaction behind an advisory lock on the account, so two simultaneous sends
   * cannot both pass the check. The text itself is never logged.
   */
  async submit(userId: string, raw: unknown): Promise<{ id: string }> {
    const input = parseAppLogInput(raw);
    const sizeBytes = Buffer.byteLength(input.text, 'utf8');
    if (sizeBytes > APP_LOG_MAX_BYTES) {
      this.logger.warn(`[APP_LOG] refused: ${sizeBytes} bytes over the ${APP_LOG_MAX_BYTES} cap`);
      throw new PayloadTooLargeException({
        code: APP_LOG_ERROR_CODES.TOO_LARGE,
        message: 'The log is too large to send',
      });
    }
    const id = await this.dataSource.transaction(async (em) => {
      await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`app_log:${userId}`]);
      const rows = (await em.query(
        `SELECT count(*)::int AS n FROM app_log_submissions
          WHERE user_id = $1 AND received_at > now() - interval '24 hours'`,
        [userId]
      )) as { n: number }[];
      if (rows[0].n >= APP_LOG_DAILY_LIMIT) return null;
      const inserted = (await em.query(
        `INSERT INTO app_log_submissions (user_id, app_version, platform, size_bytes, body)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [userId, input.version, input.platform, sizeBytes, input.text]
      )) as { id: string }[];
      return inserted[0].id;
    });
    if (id === null) {
      this.logger.warn(
        `[APP_LOG] rate limited: the account already sent ${APP_LOG_DAILY_LIMIT} today`
      );
      throw new HttpException(
        { code: APP_LOG_ERROR_CODES.RATE_LIMITED, message: 'Too many logs sent today' },
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
    this.logger.log(
      `[APP_LOG] stored ${id}: ${sizeBytes} bytes, ${input.platform} ${input.version}`
    );
    return { id };
  }

  /** Newest first, without the text. Admin only (the controller's guard). */
  async list(): Promise<AppLogSummary[]> {
    return this.repo.find({
      select: {
        id: true,
        userId: true,
        appVersion: true,
        platform: true,
        sizeBytes: true,
        receivedAt: true,
      },
      order: { receivedAt: 'DESC' },
      take: APP_LOG_LIST_LIMIT,
    });
  }

  /** One log with its text; a 404 for an id that is gone (deleted by retention or erasure). */
  async get(id: string): Promise<AppLogSubmission> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row) throw new NotFoundException('No such log');
    return row;
  }
}

/**
 * Deletes every log older than {@link APP_LOG_RETENTION_DAYS}: the same hourly timer shape as the
 * other sweeps of this service. An ALLOWLIST by age on this one table - one statement, idempotent,
 * logged per run. A failure is logged and the next tick retries; the clock only moves the deletion.
 */
@Injectable()
export class AppLogRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AppLogRetentionService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly dataSource: DataSource) {}

  onModuleInit(): void {
    void this.deleteExpired();
    this.timer = setInterval(() => void this.deleteExpired(), SWEEP_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Deletes the expired logs; answers how many. Never throws. */
  async deleteExpired(): Promise<number> {
    try {
      const [, affected] = (await this.dataSource.query(
        `DELETE FROM app_log_submissions WHERE received_at < now() - make_interval(days => $1)`,
        [APP_LOG_RETENTION_DAYS]
      )) as [unknown, number];
      this.logger.log(
        `[APP_LOG] retention sweep: deleted ${affected} log(s) older than ${APP_LOG_RETENTION_DAYS} days`
      );
      return affected;
    } catch (e) {
      this.logger.error(
        `[APP_LOG] retention sweep failed: ${e instanceof Error ? e.message : String(e)}`
      );
      return 0;
    }
  }
}
