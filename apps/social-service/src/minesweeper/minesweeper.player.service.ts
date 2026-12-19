import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { sameSideOfReviewCohort } from '../review-cohort';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import { MinesweeperAchievementsService } from './minesweeper.achievements.service';
import { MinesweeperService } from './minesweeper.service';
import { unpackMoves } from './movePacking';
import type { MinesweeperMove } from './engine/game';
import {
  replayFacts,
  shapeProfile,
  totalsOf,
  type PlayerProfile,
  type TotalsRow,
} from './minesweeper.player';

/**
 * The ONE global lock of the facts drain (`pg_try_advisory_xact_lock`): whichever replica holds it replays, the others
 * skip their tick, so no two processes ever read the same row.
 */
const DRAIN_LOCK_KEY = 'minesweeper-facts-drain';

/**
 * A PLAYER'S MINESWEEPER PROFILE (owner, 2026-12-17; docs/wiki/decisions/2026-12-17/minesweeper-player-profile.md).
 *
 * Who may see a player is the RANKING's audience: not a banned player, not across the review cohort's boundary, and
 * not a player with no win (one shape for the three, so nothing tells them apart). A removed score or an erased account
 * is simply absent from the rows every figure is read from.
 */
@Injectable()
export class MinesweeperPlayerService {
  private readonly logger = new Logger(MinesweeperPlayerService.name);

  constructor(
    @InjectRepository(MinesweeperScore) private readonly scores: Repository<MinesweeperScore>,
    private readonly minesweeper: MinesweeperService,
    private readonly achievements: MinesweeperAchievementsService
  ) {}

  /** The profile of `userId` as `viewerId` may see it. */
  async profile(userId: string, viewerId: string): Promise<PlayerProfile> {
    const self = userId === viewerId;
    if (!self && !sameSideOfReviewCohort(viewerId, userId)) {
      this.logger.debug(`minesweeper profile hidden user=${userId} reason=cohort`);
      return { visible: false };
    }
    if (!self && (await this.minesweeper.isBanned(userId))) {
      this.logger.debug(`minesweeper profile hidden user=${userId} reason=ban`);
      return { visible: false };
    }
    const [record, totals] = await Promise.all([
      this.minesweeper.rankedRecord(userId),
      this.totals(userId),
    ]);
    if (!self && record.won === 0) {
      this.logger.debug(`minesweeper profile hidden user=${userId} reason=no_win`);
      return { visible: false };
    }
    if (!self) return shapeProfile(record, totalsOf(totals), false);
    const own = await this.minesweeper.stats(userId);
    return shapeProfile(record, totalsOf(totals), true, {
      played: own.played,
      lost: own.lost,
      winRate: own.winRate,
    });
  }

  /** ONE aggregate over the wins: board sizes from their challenges, the replay facts only where they are known. */
  private async totals(userId: string): Promise<TotalsRow> {
    const rows = (await this.scores.query(
      `
      /* player:totals */
      SELECT COUNT(*) FILTER (WHERE s."flagsPlaced" IS NOT NULL
                                 OR (s."factsUnreadable" IS NOT TRUE
                                     AND EXISTS (SELECT 1 FROM minesweeper_replays r WHERE r."scoreId" = s.id)))::int AS won,
             COUNT(*) FILTER (WHERE s."flagsPlaced" IS NOT NULL)::int AS counted,
             COALESCE(SUM(c."mineCount"), 0)::int AS mines,
             COALESCE(SUM(c.width * c.height - c."mineCount"), 0)::int AS cells,
             COALESCE(SUM(s."durationMs"), 0)::float8 AS "playMs",
             COALESCE(SUM(s."flagsPlaced"), 0)::int AS flags,
             COALESCE(SUM(s."guessCount") FILTER (WHERE s."flagsPlaced" IS NOT NULL), 0)::int AS guesses,
             COUNT(*) FILTER (WHERE s."flagsPlaced" IS NOT NULL AND s."flagActions" = 0)::int AS "noFlagWins",
             MAX(s."moveCount"::float8 * 1000 / NULLIF(s."durationMs", 0)) AS "fastestPace"
      FROM minesweeper_scores s
      JOIN minesweeper_challenges c ON c.id = s."challengeId"
      WHERE s."userId" = $1
      `,
      [userId]
    )) as Array<Record<string, number | string | null>>;
    const r = rows[0] ?? {};
    const n = (v: unknown) => Number(v ?? 0);
    return {
      won: n(r.won),
      counted: n(r.counted),
      mines: n(r.mines),
      cells: n(r.cells),
      playMs: n(r.playMs),
      flags: n(r.flags),
      guesses: n(r.guesses),
      noFlagWins: n(r.noFlagWins),
      fastestPace: r.fastestPace === null || r.fastestPace === undefined ? null : n(r.fastestPace),
    };
  }

  /**
   * One tick of the facts drain (the scheduler's, never a request's): reads the replays of up to `limit` wins, across
   * ALL players, that carry no `flagsPlaced`, OLDEST first, stores their facts, and then brings each player whose last
   * pending win it just read to the current state (`achievements.refresh`: the rank events of the standing now, then a full
   * reconcile), so an achievement an old win justifies is credited without the player doing anything. ONE global advisory lock makes it a
   * queue of concurrency one across replicas: a tick that does not get the lock does nothing.
   *
   * A win with no replay is never selected (it is not countable, and the profile says so). A replay that cannot be read
   * is marked `factsUnreadable` in the SAME transaction, so it is tried ONCE and reported once, never at every tick.
   * Between two replays the event loop is let through (`setImmediate`): one replay is a few hundred milliseconds.
   */
  async drainBatch(limit: number): Promise<{ filled: number; unreadable: number }> {
    const touched = new Set<string>();
    const result = await this.scores.manager.transaction(async (em) => {
      const [{ locked }] = (await em.query(
        `SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked`,
        [DRAIN_LOCK_KEY]
      )) as Array<{ locked: boolean }>;
      if (!locked) {
        this.logger.debug('minesweeper facts drain: another process holds the lock');
        return { filled: 0, unreadable: 0 };
      }
      const rows = (await em.query(
        `
        /* player:drain */
        SELECT s.id AS "scoreId", s."userId", c.seed, c.width, c.height, c."mineCount", c."generatorVersion",
               r."packedMoves", r.moves
        FROM minesweeper_scores s
        JOIN minesweeper_challenges c ON c.id = s."challengeId"
        JOIN minesweeper_replays r ON r."scoreId" = s.id
        WHERE s."flagsPlaced" IS NULL AND s."factsUnreadable" IS NOT TRUE
        ORDER BY s."verifiedAt" ASC
        LIMIT $1
        `,
        [limit]
      )) as Array<{
        scoreId: string;
        userId: string;
        seed: string;
        width: number;
        height: number;
        mineCount: number;
        generatorVersion: number;
        packedMoves: string | null;
        moves: MinesweeperMove[] | null;
      }>;
      let filled = 0;
      let unreadable = 0;
      for (const row of rows) {
        // ONE reason per unreadable win, one error line: a replay that throws, one that is no win, or a store that fails.
        let reason: string | null = null;
        let facts = null;
        try {
          const moves = row.packedMoves ? unpackMoves(row.packedMoves) : row.moves;
          facts = moves
            ? replayFacts(
                {
                  seed: row.seed,
                  width: row.width,
                  height: row.height,
                  mineCount: row.mineCount,
                  generatorVersion: row.generatorVersion,
                },
                moves.map((m) => ({ type: m.type, x: m.x, y: m.y }))
              )
            : null;
          if (!facts) reason = 'no longer replays to a win';
        } catch (err) {
          reason = `replay threw: ${String(err)}`;
        }
        if (facts) {
          try {
            // A savepoint per row: a failing store rolls back THIS row only, never the batch (which would be retried
            // and reported every tick for ever).
            await em.transaction(async (row_em) => {
              // The earlier facts are kept where they exist (the submit wrote them from the same replay).
              await row_em.query(
                `UPDATE minesweeper_scores SET
                   "flagsPlaced" = $2,
                   "guessCount" = COALESCE("guessCount", $3),
                   "flagActions" = COALESCE("flagActions", $4),
                   "wastedMoves" = COALESCE("wastedMoves", $5),
                   "wrongFlags" = COALESCE("wrongFlags", $6),
                   "allMinesFlagged" = COALESCE("allMinesFlagged", $7),
                   "hasEight" = COALESCE("hasEight", $8)
                 WHERE id = $1 AND "flagsPlaced" IS NULL`,
                [
                  row.scoreId,
                  facts.flagsPlaced,
                  facts.guessCount,
                  facts.flagActions,
                  facts.wastedMoves,
                  facts.wrongFlags,
                  facts.allMinesFlagged,
                  facts.hasEight,
                ]
              );
            });
            filled++;
          } catch (err) {
            reason = `facts could not be stored: ${String(err)}`;
          }
        }
        if (reason !== null) {
          // A win that cannot be read is a defect upstream: reported ONCE and never tried again.
          await em.query(`UPDATE minesweeper_scores SET "factsUnreadable" = true WHERE id = $1`, [
            row.scoreId,
          ]);
          this.logger.error(
            `minesweeper facts unreadable score=${row.scoreId} user=${row.userId}: ${reason}; marked, not retried`
          );
          unreadable++;
        }
        touched.add(row.userId);
        // Let the other requests in between two replays, whatever the replay's outcome.
        await new Promise<void>((done) => setImmediate(done));
      }
      const left = filled + unreadable === 0 ? 0 : await this.pendingCount(em);
      if (filled > 0 || unreadable > 0) {
        this.logger.log(
          `minesweeper facts drained filled=${filled} unreadable=${unreadable} pending=${left}${left === 0 ? ' (catch-up complete)' : ''}`
        );
      } else {
        this.logger.debug('minesweeper facts drain: nothing to read');
      }
      return { filled, unreadable };
    });
    // The lock is released and the facts are committed: the players whose older wins are now all read are brought up to date.
    for (const userId of touched) {
      if ((await this.pendingFor(userId)) === 0) await this.achievements.refresh(userId);
    }
    return result;
  }

  /** The wins still waiting for their facts, over all players (the partial index). */
  private async pendingCount(em: EntityManager): Promise<number> {
    const [r] = (await em.query(`/* player:pending */
      SELECT COUNT(*)::int AS n FROM minesweeper_scores s
      WHERE s."flagsPlaced" IS NULL AND s."factsUnreadable" IS NOT TRUE
        AND EXISTS (SELECT 1 FROM minesweeper_replays r WHERE r."scoreId" = s.id)`)) as Array<{
      n: number;
    }>;
    return r?.n ?? 0;
  }

  /** The wins of one player still waiting for their facts. */
  private async pendingFor(userId: string): Promise<number> {
    const [r] = (await this.scores.query(
      `/* player:pending-user */
      SELECT COUNT(*)::int AS n FROM minesweeper_scores s
      WHERE s."userId" = $1 AND s."flagsPlaced" IS NULL AND s."factsUnreadable" IS NOT TRUE
        AND EXISTS (SELECT 1 FROM minesweeper_replays r WHERE r."scoreId" = s.id)`,
      [userId]
    )) as Array<{ n: number }>;
    return r?.n ?? 0;
  }
}
