import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  avatarAccessTally,
  type AvatarAccessCount,
  type AvatarAccessTally,
} from './avatar-access-tally';

/** How often the in-memory tally is added to the table: the most a crash can lose. */
export const AVATAR_ACCESS_FLUSH_MS = 60_000;

/**
 * Adds this process's avatar tally to `avatar_access_daily` (migration 052) every
 * {@link AVATAR_ACCESS_FLUSH_MS} and at shutdown (`drainOnSigterm`'s `beforeExit`). CORRECTNESS IS
 * THE ADDITIVE ROW, NOT THE TIMER: the timer only bounds how much a killed process can lose (at most
 * one interval of one replica); a flush that fails puts its rows back and the next one retries them.
 */
@Injectable()
export class AvatarAccessDailyService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AvatarAccessDailyService.name);
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<number> | null = null;

  constructor(
    private readonly dataSource: DataSource,
    @Optional() private readonly tally: AvatarAccessTally = avatarAccessTally
  ) {}

  onModuleInit(): void {
    this.logger.log(`[AVATAR_COUNT] flushing every ${AVATAR_ACCESS_FLUSH_MS} ms`);
    this.timer = setInterval(() => void this.flush(), AVATAR_ACCESS_FLUSH_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Writes the tally; answers how many classes were written. Never throws; one flush at a time. */
  flush(): Promise<number> {
    if (this.flushing) return this.flushing;
    this.flushing = this.run().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async run(): Promise<number> {
    const rows = this.tally.drain();
    if (!rows.length) return 0;
    try {
      await this.write(rows);
      this.logger.debug(`[AVATAR_COUNT] flushed ${rows.length} class(es)`);
      return rows.length;
    } catch (e) {
      // Not lost: back into the tally for the next flush.
      this.tally.restore(rows);
      this.logger.error(
        `[AVATAR_COUNT] flush failed, ${rows.length} class(es) kept for the next one: ` +
          (e instanceof Error ? e.message : String(e))
      );
      return 0;
    }
  }

  /** One multi-row additive upsert, in one statement (atomic). */
  private async write(rows: AvatarAccessCount[]): Promise<void> {
    const values: string[] = [];
    const params: unknown[] = [];
    rows.forEach((r, i) => {
      const b = i * 5;
      values.push(`($${b + 1}::date, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}::bigint)`);
      params.push(r.day, r.access, r.via, r.origin, r.count);
    });
    await this.dataSource.query(
      `INSERT INTO avatar_access_daily (day, access, via, origin, count)
       VALUES ${values.join(', ')}
       ON CONFLICT (day, access, via, origin)
       DO UPDATE SET count = avatar_access_daily.count + EXCLUDED.count`,
      params
    );
  }
}
