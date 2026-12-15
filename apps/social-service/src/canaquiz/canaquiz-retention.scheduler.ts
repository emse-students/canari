import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';

/** How many games one statement deletes. Each pass loops until nothing is due. */
const BATCH = 100;

const TAG = '[CANAQUIZ_RETENTION]';

/**
 * HOW LONG A GAME'S DATA IS KEPT: 30 days after the game ended (owner decision of the CanaQuiz
 * entry, slice 4), as one constant nobody adjusts. A game that never finished (abandoned in the
 * lobby, or left open) is counted from its creation. The Art. 30 register row C41 and the privacy
 * policy state the same number.
 */
export const CANAQUIZ_GAME_RETENTION = '30 days';

/**
 * Deletes finished or abandoned games past {@link CANAQUIZ_GAME_RETENTION}. Their players (guests
 * included, a pseudonym and nothing else) and answers go with them: the foreign keys cascade, which
 * the integration spec asserts.
 *
 * DETERMINISTIC: the predicate is over durable columns (`finishedAt`, else `createdAt`) judged on the
 * DATABASE's clock, read once per run, so a run after a crash, a skipped day or a second replica
 * deletes exactly the rows past the window at that instant and a repeated run finds nothing.
 * Runs daily and once at boot (the sweep must not depend on the process staying up through 03:30),
 * whatever `CANAQUIZ_ENABLED` says: the retention is a promise to the people who played, independent
 * of the switch, and with the switch off the tables are empty and the run costs one query.
 */
@Injectable()
export class CanaquizRetentionScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(CanaquizRetentionScheduler.name);
  private running = false;

  constructor(private readonly dataSource: DataSource) {}

  /**
   * Once at boot. Migrations run AFTER the containers start, so the tables may not exist yet: the
   * failure is logged and the daily run (or the next boot) retries; it never takes the process down.
   */
  async onApplicationBootstrap(): Promise<void> {
    this.logger.log(`${TAG} boot sweep`);
    await this.purgeExpired();
  }

  /** Daily at 03:30, off the minutes the other GC jobs use. */
  @Cron('30 3 * * *')
  async purgeExpired(): Promise<void> {
    if (this.running) {
      this.logger.warn(`${TAG} the previous run is still going - this tick is skipped`);
      return;
    }
    this.running = true;
    try {
      await this.purgeOnce();
    } catch (e) {
      this.logger.error(`${TAG} run failed - retried at the next tick or boot`, e);
    } finally {
      this.running = false;
    }
  }

  /**
   * The whole run, separated so a test can call it without a scheduler.
   *
   * @param at The instant to judge at; omitted, the database's `NOW()`.
   * @returns The number of games deleted.
   */
  async purgeOnce(at?: Date): Promise<number> {
    const now = at ?? (await this.databaseNow());
    this.logger.debug(`${TAG} judging at ${now.toISOString()}`);
    let total = 0;
    for (;;) {
      const [{ n }] = (await this.dataSource.query(
        `WITH gone AS (
           DELETE FROM quiz_games WHERE id IN (
             SELECT id FROM quiz_games
              WHERE COALESCE("finishedAt", "createdAt") <= $1::timestamptz - $2::interval
              LIMIT $3)
           RETURNING id)
         SELECT count(*)::int AS n FROM gone`,
        [now, CANAQUIZ_GAME_RETENTION, BATCH]
      )) as Array<{ n: number }>;
      total += n;
      if (n < BATCH) break;
    }
    if (total > 0) {
      this.logger.log(
        `${TAG} ${total} game(s) deleted with their players and answers (older than ${CANAQUIZ_GAME_RETENTION})`
      );
    }
    return total;
  }

  /** The database's clock, the one every retention predicate in this service reads. */
  private async databaseNow(): Promise<Date> {
    const [{ now }] = (await this.dataSource.query('SELECT NOW() AS now')) as Array<{
      now: Date | string;
    }>;
    return new Date(now);
  }
}
