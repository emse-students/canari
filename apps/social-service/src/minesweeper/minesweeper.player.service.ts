import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { sameSideOfReviewCohort } from '../review-cohort';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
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

/** Wins whose replay is read per query of the drain: a bound on memory, never on the work (the drain goes on until none is left). */
const DRAIN_BATCH = 20;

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
  /** Players whose replays are being read now: one drain per player, a second read starts none. */
  private readonly draining = new Set<string>();

  constructor(
    @InjectRepository(MinesweeperScore) private readonly scores: Repository<MinesweeperScore>,
    private readonly minesweeper: MinesweeperService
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
    // The player's own read reads the replays of their older wins, in the background, for the next one.
    if (totals.counted < totals.won) this.drainFacts(userId);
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
      SELECT COUNT(*)::int AS won,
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
   * Starts reading the replays of the player's wins that carry no `flagsPlaced`. Detached on purpose: a thousand wins
   * must not hold the profile's answer, and the read that started it already shows how many wins its totals cover.
   * It ends because every pass either fills a row or adds it to `skipped`.
   */
  drainFacts(userId: string): void {
    if (this.draining.has(userId)) return;
    this.draining.add(userId);
    void this.drain(userId)
      .catch((err) =>
        this.logger.error(`minesweeper facts drain failed user=${userId}: ${String(err)}`)
      )
      .finally(() => this.draining.delete(userId));
  }

  /** Reads and stores the replay facts of the player's wins, {@link DRAIN_BATCH} at a time, until none is left to read. */
  async drain(userId: string): Promise<{ filled: number; skipped: number }> {
    const skipped = new Set<string>();
    let filled = 0;
    for (;;) {
      const rows = (await this.scores.query(
        `
        /* player:drain */
        SELECT s.id AS "scoreId", c.seed, c.width, c.height, c."mineCount", c."generatorVersion",
               r."packedMoves", r.moves
        FROM minesweeper_scores s
        JOIN minesweeper_challenges c ON c.id = s."challengeId"
        JOIN minesweeper_replays r ON r."scoreId" = s.id
        WHERE s."userId" = $1 AND s."flagsPlaced" IS NULL AND s.id <> ALL($2::uuid[])
        ORDER BY s."verifiedAt" DESC
        LIMIT ${DRAIN_BATCH}
        `,
        [userId, [...skipped]]
      )) as Array<{
        scoreId: string;
        seed: string;
        width: number;
        height: number;
        mineCount: number;
        generatorVersion: number;
        packedMoves: string | null;
        moves: MinesweeperMove[] | null;
      }>;
      if (rows.length === 0) break;
      for (const row of rows) {
        const moves = row.packedMoves ? unpackMoves(row.packedMoves) : row.moves;
        const facts = moves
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
        if (!facts) {
          // A win that no longer replays is a defect upstream: it stays unread, and says so.
          this.logger.error(`minesweeper facts unreadable score=${row.scoreId} user=${userId}`);
          skipped.add(row.scoreId);
          continue;
        }
        // The earlier facts are kept where they exist (the submit wrote them from the same replay).
        await this.scores.query(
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
        filled++;
        // Let the other requests in between two replays: one is a few hundred milliseconds of CPU.
        await new Promise<void>((done) => setImmediate(done));
      }
    }
    const line = `minesweeper facts drained user=${userId} filled=${filled} skipped=${skipped.size}`;
    // A pass that read nothing (every replay already read) is routine; one that stored or skipped a row is told.
    if (filled > 0 || skipped.size > 0) this.logger.log(line);
    else this.logger.debug(line);
    return { filled, skipped: skipped.size };
  }
}
