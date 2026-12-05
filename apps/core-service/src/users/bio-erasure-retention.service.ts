import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { SWEEP_INTERVAL_MS } from '../auth/auth-sessions.service';

/**
 * How long the ERASED TEXT of a bio is kept for a wrongful erasure to be put back (lead, 2026-11-30,
 * the reversible option: a fixed window, not a platform setting). After it the text is blanked and the
 * accountability row (actor, role, reason, date) stays as long as the target's account.
 */
export const BIO_ERASED_TEXT_RETENTION_DAYS = 90;

/**
 * The sweep that blanks `bio_erasures."erasedBio"` once its window has passed - the same hourly timer
 * shape as the session and restore-credential sweeps of this service.
 *
 * A TIME-BASED PURGE KEYED ON THE COLUMN THE POLICY NAMES (`erasedAt`), idempotent (a blanked row no
 * longer matches), and one statement, so a failure is logged and the next tick retries. It never reads
 * a clock for correctness: a late or repeated run only moves the blanking, never loses an accountability row.
 */
@Injectable()
export class BioErasureRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BioErasureRetentionService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly dataSource: DataSource) {}

  onModuleInit(): void {
    void this.blankExpired();
    this.timer = setInterval(() => void this.blankExpired(), SWEEP_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Blanks every erased text older than the window; answers how many it blanked. Never throws. */
  async blankExpired(): Promise<number> {
    try {
      const [, affected] = (await this.dataSource.query(
        `UPDATE bio_erasures SET "erasedBio" = ''
          WHERE "erasedBio" <> '' AND "erasedAt" < now() - make_interval(days => $1)`,
        [BIO_ERASED_TEXT_RETENTION_DAYS]
      )) as [unknown, number];
      if (affected > 0) {
        this.logger.log(
          `[BIO_ERASURE] blanked ${affected} erased text(s) older than ${BIO_ERASED_TEXT_RETENTION_DAYS} days`
        );
      }
      return affected;
    } catch (e) {
      this.logger.error(
        `[BIO_ERASURE] retention sweep failed: ${e instanceof Error ? e.message : String(e)}`
      );
      return 0;
    }
  }
}
