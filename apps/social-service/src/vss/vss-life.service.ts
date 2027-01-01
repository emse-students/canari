import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { VssActivityService } from './vss-activity';
import { VssChain, isRetiredChain } from './vss-chain';
import { type LifeRow, deletableIn, reminderDue, retentionRanOut } from './vss-life';
import { weekOf } from './vss.service';

/** Dossiers one pass looks at; a backlog is taken over several passes of the same run. */
export const SWEEP_BATCH = 200;
const BATCH = SWEEP_BATCH;

/** A dossier the sweep is looking at: only what it must act on. */
interface Candidate extends LifeRow {
  id: Buffer;
  dispositifId: string;
}

/** What one run did. */
export interface SweepResult {
  erased: number;
  reminded: number;
}

/**
 * THE MACHINE THAT ACTS ON THE LIFE OF A DOSSIER (docs/wiki/vss-reporting.md, "Life of a dossier"):
 * it destroys a dossier whose erase fell due or whose retention ran out, and sends the ONE reminder for
 * one left unread. Both are decided from the durable columns of migration 237, written in the same
 * transaction as the entry that decided them, and compared by WEEK against the current week: no clock
 * guess, so a run after a crash or a skipped day is the same run, and a repeated run finds nothing.
 *
 * NOTHING HERE NAMES A DOSSIER, A SCHEME OR A PATH IN A LOG: a failure is logged by its error name and
 * code alone, and a success at debug level (a log line has a time, and a dossier has only a week).
 */
@Injectable()
export class VssLifeService {
  private readonly logger = new Logger(VssLifeService.name);

  constructor(
    private readonly db: DataSource,
    private readonly activity: VssActivityService
  ) {}

  /** The whole run, separated so a test can call it without a scheduler. */
  async sweepOnce(now: Date = new Date()): Promise<SweepResult> {
    const week = weekOf(now);
    this.logger.debug('[VSS] life sweep starts');
    const erased = await this.eraseDue(week);
    const reminded = await this.remind(week);
    this.logger.debug(`[VSS] life sweep done: ${erased} erased, ${reminded} reminded`);
    return { erased, reminded };
  }

  /**
   * Deletes the dossiers the allowlist ({@link deletableIn}) permits. The candidates are read loosely and
   * judged again here, then deleted only if the row still shows what was judged (a cancel or a reopen
   * landing in between changes it and the DELETE matches nothing). Everything a dossier owns goes
   * with it: the foreign keys cascade (entries, readers, notes, files).
   */
  private async eraseDue(week: string): Promise<number> {
    let total = 0;
    // KEYSET PAGINATION on the id: every pass starts past the last row SEEN, so rows kept (not deletable,
    // or whose delete failed) at the front can never hide the ones behind them, and the run ends because
    // the key only moves forward.
    let after: Buffer = Buffer.alloc(0);
    for (;;) {
      const rows: Candidate[] = await this.db.query(
        `SELECT "id", "dispositifId", "state", "closedWeek"::text AS "closedWeek",
                "destroyWeek"::text AS "destroyWeek", "eraseDueWeek"::text AS "eraseDueWeek", "held"
           FROM vss_dossiers
          WHERE "id" > $3
            AND (("eraseDueWeek" IS NOT NULL AND "eraseDueWeek" <= $1::date AND NOT "held")
              OR ("destroyWeek" IS NOT NULL AND "destroyWeek" <= $1::date))
          ORDER BY "id" LIMIT $2`,
        [week, BATCH, after]
      );
      let done = 0;
      for (const row of rows) {
        after = row.id;
        try {
          if (!deletableIn(row, week)) {
            // The loose read named a dossier the allowlist does not permit: it is kept.
            this.logger.debug('[VSS] a candidate is not in a deletable state - kept');
            continue;
          }
          const n = await this.destroy(row, week);
          done += n;
        } catch (e) {
          const { name, code } = e as Error & { code?: string };
          this.logger.error(`[VSS] a dossier could not be erased: ${name} ${code ?? ''}`);
        }
      }
      total += done;
      if (rows.length < BATCH) break;
    }
    return total;
  }

  /**
   * Deletes one dossier and, in the same statement, writes its tombstone and one pending row per reader
   * device STILL IN POST. The scheme is locked FOR SHARE first and its chain read under that lock: a
   * chain write that removes a device takes the same lock FOR UPDATE, so it either commits before this
   * (and the chain read here already lacks the device) or waits until this commits (and its own release
   * then removes the row). Either order leaves no row for a device that is gone, whichever came first.
   * A CTE, so the driver answers rows whatever the statement (TypeORM answers a bare DELETE with a pair).
   */
  private async destroy(row: Candidate, week: string): Promise<number> {
    return this.db.transaction(async (m) => {
      await m.query('SELECT 1 FROM vss_dispositifs WHERE "id" = $1 FOR SHARE', [row.dispositifId]);
      const entries: { entry: Buffer }[] = await m.query(
        'SELECT "entry" FROM vss_chain_entries WHERE "dispositifId" = $1 ORDER BY "seq"',
        [row.dispositifId]
      );
      const chain = entries.map((e) => e.entry);
      let inPost: Buffer[] = [];
      if (isRetiredChain(chain)) {
        // The promise of destruction stands; no device of a classical scheme can be told anything.
        this.logger.warn('[VSS] a dossier of a classical scheme is erased with nobody to tell');
      } else {
        inPost = VssChain.stored(row.dispositifId.replaceAll('-', '').toLowerCase(), chain)
          .inPost()
          .map((device) => Buffer.from(device, 'hex'));
      }
      const [{ n }]: { n: number }[] = await m.query(
        `WITH gone AS (
           DELETE FROM vss_dossiers
            WHERE "id" = $1 AND "state" = $2 AND (NOT "held" OR $5::boolean)
              AND "eraseDueWeek" IS NOT DISTINCT FROM $3::date
              AND "destroyWeek" IS NOT DISTINCT FROM $4::date
            RETURNING "id", "dispositifId"),
         pending AS (
           SELECT g."id", g."dispositifId", r."device"
             FROM gone g JOIN vss_dossier_readers r ON r."dossierId" = g."id"
            WHERE r."device" = ANY($7)),
         tomb AS (
           INSERT INTO vss_dossier_tombstones ("dossierId", "dispositifId", "week")
           SELECT DISTINCT "id", "dispositifId", $6::date FROM pending
           ON CONFLICT DO NOTHING RETURNING 1),
         owed AS (
           INSERT INTO vss_dossier_tombstone_devices ("dossierId", "device", "generation")
           SELECT "id", "device", nextval('vss_forget_generation') FROM pending ON CONFLICT DO NOTHING RETURNING 1)
         SELECT count(*)::int AS n FROM gone`,
        [
          row.id,
          row.state,
          row.eraseDueWeek,
          row.destroyWeek,
          retentionRanOut(row, week),
          week,
          inPost,
        ]
      );
      return n;
    });
  }

  /**
   * The one reminder: a dossier still RECEIVED two weeks after its filing week is told, once, to the
   * scheme's salaried referent (the root at the chain's head), by the neutral activity push. The flag is
   * set by the same statement that selects the dossier, before the push, so it never repeats and two
   * replicas never both send it.
   */
  private async remind(week: string): Promise<number> {
    const chains = new Map<string, VssChain | null>();
    let reminded = 0;
    const rows: { id: Buffer; dispositifId: string; week: string }[] = await this.db.query(
      `SELECT "id", "dispositifId", "week"::text AS "week" FROM vss_dossiers
        WHERE "state" = 'received' AND NOT "reminded" AND "week" <= $1::date - 14
        ORDER BY "week", "id" LIMIT $2`,
      [week, BATCH]
    );
    for (const row of rows) {
      try {
        if (!reminderDue(row.week, week)) continue;
        const [flagged]: { dispositifId: string }[] = await this.db.query(
          `WITH flagged AS (
             UPDATE vss_dossiers SET "reminded" = true
              WHERE "id" = $1 AND "state" = 'received' AND NOT "reminded" RETURNING "dispositifId")
           SELECT "dispositifId" FROM flagged`,
          [row.id]
        );
        if (!flagged) continue;
        reminded += 1;
        const root = await this.rootOf(chains, flagged.dispositifId);
        if (root !== null) await this.activity.tell([root]);
      } catch (e) {
        const { name, code } = e as Error & { code?: string };
        this.logger.error(`[VSS] a reminder failed: ${name} ${code ?? ''}`);
      }
    }
    return reminded;
  }

  /** The account of the salaried referent at the chain's head, or null when the scheme has no chain. */
  private async rootOf(cache: Map<string, VssChain | null>, dispositif: string) {
    if (!cache.has(dispositif)) {
      const rows: { entry: Buffer }[] = await this.db.query(
        'SELECT "entry" FROM vss_chain_entries WHERE "dispositifId" = $1 ORDER BY "seq"',
        [dispositif]
      );
      cache.set(
        dispositif,
        rows.length === 0 || isRetiredChain(rows.map((r) => r.entry))
          ? null
          : VssChain.stored(
              dispositif.replaceAll('-', '').toLowerCase(),
              rows.map((r) => r.entry)
            )
      );
    }
    const chain = cache.get(dispositif);
    return chain ? chain.rootAt(chain.length) : null;
  }
}

/** Runs the sweep once a day, whatever `VSS_ENABLED` says: a promise of destruction does not depend on the switch. */
@Injectable()
export class VssLifeScheduler {
  private readonly logger = new Logger(VssLifeScheduler.name);
  private running = false;

  constructor(private readonly life: VssLifeService) {}

  /** Daily at 04:15, off the minutes the other retention jobs use. */
  @Cron('15 4 * * *')
  async run(): Promise<void> {
    if (this.running) {
      this.logger.warn('[VSS] the previous life sweep is still going - this tick is skipped');
      return;
    }
    this.running = true;
    try {
      await this.life.sweepOnce();
    } catch (e) {
      this.logger.error(`[VSS] the life sweep failed: ${(e as Error).name}`);
    } finally {
      this.running = false;
    }
  }
}
