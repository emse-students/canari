import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { drainOnSigterm } from '../drain-on-sigterm';
import {
  avatarAccessTally,
  type AvatarAccessCount,
  type AvatarAccessTally,
} from './avatar-access-tally';
import { refusesUnsignedAvatars } from './avatar-access';

/** How often the in-memory tally is added to the table: the most a crash can lose. */
export const AVATAR_ACCESS_FLUSH_MS = 60_000;

/**
 * Adds this process's avatar tally to `avatar_access_daily` (migration 052) every
 * {@link AVATAR_ACCESS_FLUSH_MS} and at shutdown (`drainOnSigterm`'s `beforeExit`). CORRECTNESS IS
 * THE ADDITIVE ROW, NOT THE TIMER: the timer only bounds how much a killed process can lose (at most
 * one interval of one replica); a flush that fails puts its rows back and the next one retries them.
 * A write that committed but whose acknowledgement was lost would be retried and counted twice:
 * negligible against a 1 % gate, and not claimed away.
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
    this.logger.log(
      `[AVATAR] unsigned requests are ${refusesUnsignedAvatars() ? 'refused' : 'accepted'} (AVATAR_REFUSE_UNSIGNED)`
    );
    this.logger.log(`[AVATAR_COUNT] flushing every ${AVATAR_ACCESS_FLUSH_MS} ms`);
    this.timer = setInterval(() => void this.flush(), AVATAR_ACCESS_FLUSH_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Writes the tally; answers how many classes were written. Never throws; one write at a time. A
   * caller arriving while a write is in flight waits for it, then writes what was recorded after
   * that write's drain (once: a failing database must not make this loop), so the shutdown flush
   * leaves nothing behind that the last requests added.
   */
  async flush(): Promise<number> {
    let written = 0;
    if (this.flushing) written += await this.flushing;
    if (this.tally.pending > 0 || !written) written += await this.start();
    return written;
  }

  /** Starts a write unless one is in flight (then joins it). */
  private start(): Promise<number> {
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
      // Back into the tally for the next flush (see the class note on a lost acknowledgement).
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

/**
 * The shutdown wiring of `main.ts`: on SIGTERM, once the last request is answered
 * (`drainOnSigterm`'s `beforeExit`), the avatar tally is written. Its own function so a spec can
 * prove the wiring: without it the last interval of every deploy is lost.
 */
export function flushAvatarCountOnSigterm(
  server: Parameters<typeof drainOnSigterm>[0],
  service: () => Pick<AvatarAccessDailyService, 'flush'>,
  exit?: Parameters<typeof drainOnSigterm>[1],
  signals?: Parameters<typeof drainOnSigterm>[2]
): void {
  drainOnSigterm(server, exit, signals, async () => {
    await service().flush();
  });
}
