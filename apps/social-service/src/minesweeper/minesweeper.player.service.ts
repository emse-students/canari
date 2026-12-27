import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { sameSideOfReviewCohort } from '../review-cohort';
import { minesweeperAreaRefusal } from '../common/minesweeper-refusal-codes';
import type { RecordMinesweeperLossDto } from './dto/record-minesweeper-loss.dto';
import { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import { MinesweeperAchievementsService } from './minesweeper.achievements.service';
import { MinesweeperService } from './minesweeper.service';
import { unpackMoves } from './movePacking';
import type { MinesweeperMove } from './engine/game';
import {
  replayFacts,
  shapeProfile,
  totalsOf,
  type OwnFigures,
  type PlayerProfile,
  type PlayerRecords,
  type TotalsRow,
} from './minesweeper.player';
import {
  NO_LOSSES,
  clearedPercent,
  lossFactsFault,
  medianOfBest,
  streaksOf,
  withLosses,
  type LossAggregate,
} from './minesweeper.figures';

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
    const outcomes = await this.minesweeper.startedOutcomes(userId);
    const streaks = streaksOf(outcomes);
    const records: PlayerRecords = {
      bestStreak: streaks.best,
      bestBbbvPerSec: await this.bestBbbvPerSec(userId),
    };
    // Another member's view is the wins' totals and the records, and nothing else: no summary is ever read for it.
    if (!self) return shapeProfile(record, totalsOf(totals), false, records);
    const own = await this.minesweeper.stats(userId);
    const losses = await this.lossAggregate(userId);
    return shapeProfile(
      record,
      withLosses(totalsOf(totals), losses),
      true,
      records,
      { played: own.played, lost: own.lost },
      await this.ownFigures(userId, streaks.current, losses)
    );
  }

  /** The best 3BV a second over the player's measured wins (a record: one more win cannot lower it). */
  private async bestBbbvPerSec(userId: string): Promise<number | null> {
    const [row] = (await this.scores.query(
      `/* player:best-bbbv */
      SELECT MAX(bbbv::float8 * 1000 / "durationMs") AS best FROM minesweeper_scores
      WHERE "userId" = $1 AND bbbv > 0 AND "durationMs" > 0`,
      [userId]
    )) as Array<{ best: number | string | null }>;
    return row?.best == null ? null : Math.round(Number(row.best) * 10) / 10;
  }

  /** The figures of the player's own screen: medians over the ten best, the cleanest win, the best loss. */
  private async ownFigures(
    userId: string,
    currentStreak: number,
    losses: LossAggregate
  ): Promise<OwnFigures> {
    this.logger.debug(`minesweeper own figures user=${userId}`);
    const [times, rates, clean] = await Promise.all([
      this.scores.query(
        `/* player:best-times */
        SELECT "durationMs" FROM minesweeper_scores WHERE "userId" = $1 ORDER BY "durationMs" ASC LIMIT 10`,
        [userId]
      ) as Promise<Array<{ durationMs: number }>>,
      this.scores.query(
        `/* player:best-rates */
        SELECT bbbv::float8 * 1000 / "durationMs" AS rate FROM minesweeper_scores
        WHERE "userId" = $1 AND bbbv > 0 AND "durationMs" > 0 ORDER BY rate DESC LIMIT 10`,
        [userId]
      ) as Promise<Array<{ rate: number | string }>>,
      this.scores.query(
        `/* player:cleanest */
        SELECT MAX(("moveCount" - "wastedMoves")::float8 / "moveCount") AS best FROM minesweeper_scores
        WHERE "userId" = $1 AND "wastedMoves" IS NOT NULL AND "moveCount" > 0`,
        [userId]
      ) as Promise<Array<{ best: number | string | null }>>,
    ]);
    const medianRate = medianOfBest(rates.map((r) => Number(r.rate)));
    const cleanest = clean[0]?.best;
    return {
      currentStreak,
      medianBestMs: medianOfBest(times.map((t) => Number(t.durationMs))),
      medianBestBbbvPerSec: medianRate === null ? null : Math.round(medianRate * 10) / 10,
      cleanestWinPercent: cleanest == null ? null : Math.round(Number(cleanest) * 100),
      bestLossClearedPercent: losses.bestClearedPercent,
    };
  }

  /** The sums over the player's own lost-game summaries; read for the player alone. */
  private async lossAggregate(userId: string): Promise<LossAggregate> {
    const [r] = (await this.scores.query(
      `/* player:loss-totals */
      SELECT COUNT(*)::int AS games,
             COALESCE(SUM("minesFound"), 0)::int AS mines,
             COALESCE(SUM("cellsOpened"), 0)::int AS cells,
             COALESCE(SUM("flagsPlaced"), 0)::int AS flags,
             COALESCE(SUM("durationMs"), 0)::float8 AS "playMs",
             MAX("clearedPercent")::int AS best
      FROM minesweeper_loss_summaries WHERE "userId" = $1`,
      [userId]
    )) as Array<Record<string, number | string | null>>;
    if (!r || Number(r.games) === 0) return NO_LOSSES;
    return {
      games: Number(r.games),
      mines: Number(r.mines),
      cells: Number(r.cells),
      flags: Number(r.flags),
      playMs: Number(r.playMs),
      bestClearedPercent: r.best === null ? null : Number(r.best),
    };
  }

  /**
   * Stores the summary of a ranked game the phone lost or left (owner, 2026-12-26). IDEMPOTENT on the challenge id: a
   * summary already held answers `recorded: false` before any other check. The challenge must be the caller's (404
   * otherwise, never confirmed to exist), started (a typed, retryable 409, as a declaration), and undecided: a won or
   * rejected one is refused. The facts are checked against the challenge's own board, and the share cleared is worked
   * out here, never trusted. Nothing here touches a rank or a score: a summary can only add to the player's own totals.
   */
  async recordLoss(userId: string, dto: RecordMinesweeperLossDto): Promise<{ recorded: boolean }> {
    this.logger.debug(`minesweeper loss summary user=${userId} challenge=${dto.challengeId}`);
    const em = this.scores.manager;
    const challenge = await em.findOne(MinesweeperChallenge, {
      where: { id: dto.challengeId },
      select: {
        id: true,
        userId: true,
        playedAt: true,
        status: true,
        width: true,
        height: true,
        mineCount: true,
      },
    });
    if (!challenge || challenge.userId !== userId) {
      this.logger.warn(`minesweeper loss summary refused: unknown challenge user=${userId}`);
      throw new NotFoundException(minesweeperAreaRefusal('MINESWEEPER_CHALLENGE_NOT_FOUND'));
    }
    const held = (await em.query(
      `SELECT 1 FROM minesweeper_loss_summaries WHERE "challengeId" = $1`,
      [challenge.id]
    )) as unknown[];
    if (held.length > 0) {
      this.logger.debug(`minesweeper loss summary already held user=${userId}`);
      return { recorded: false };
    }
    if (challenge.playedAt === null) {
      this.logger.warn(`minesweeper loss summary refused: not started user=${userId}`);
      throw new ConflictException({
        statusCode: 409,
        code: 'challenge_not_started',
        message: 'Challenge was never started',
      });
    }
    const won = await em.findOne(MinesweeperScore, {
      where: { challengeId: challenge.id },
      select: { id: true },
    });
    if (won || challenge.status === 'submitted' || challenge.status === 'rejected') {
      this.logger.warn(`minesweeper loss summary refused: game not lost user=${userId}`);
      throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_CHALLENGE_NOT_LOST'));
    }
    const fault = lossFactsFault(dto, challenge);
    if (fault !== null) {
      this.logger.warn(`minesweeper loss summary refused: ${fault} user=${userId}`);
      throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_LOSS_INVALID', fault));
    }
    const rows = (await em.query(
      `INSERT INTO minesweeper_loss_summaries
         ("challengeId", "userId", "durationMs", "cellsOpened", "minesFound", "flagsPlaced", "clearedPercent")
       SELECT $1::uuid, $2::varchar, $3::int, $4::int, $5::int, $6::int, $7::smallint
       WHERE NOT EXISTS (SELECT 1 FROM minesweeper_scores WHERE "challengeId" = $1)
       ON CONFLICT ("challengeId") DO NOTHING
       RETURNING "challengeId"`,
      [
        challenge.id,
        userId,
        dto.durationMs,
        dto.cellsOpened,
        dto.minesFound,
        dto.flagsPlaced,
        clearedPercent(dto.cellsOpened, challenge),
      ]
    )) as unknown[];
    this.logger.log(`minesweeper loss summary stored user=${userId} recorded=${rows.length > 0}`);
    return { recorded: rows.length > 0 };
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
        WHERE s.id IN (
          SELECT id FROM (
            (SELECT id, "verifiedAt" FROM minesweeper_scores
             WHERE "flagsPlaced" IS NULL AND "factsUnreadable" IS NOT TRUE ORDER BY "verifiedAt" ASC LIMIT $1)
            UNION
            (SELECT id, "verifiedAt" FROM minesweeper_scores
             WHERE "bbbv" IS NULL AND "factsUnreadable" IS NOT TRUE ORDER BY "verifiedAt" ASC LIMIT $1)
          ) pending ORDER BY "verifiedAt" ASC LIMIT $1
        )
        ORDER BY s."verifiedAt" ASC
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
                   "flagsPlaced" = COALESCE("flagsPlaced", $2),
                   "guessCount" = COALESCE("guessCount", $3),
                   "flagActions" = COALESCE("flagActions", $4),
                   "wastedMoves" = COALESCE("wastedMoves", $5),
                   "wrongFlags" = COALESCE("wrongFlags", $6),
                   "allMinesFlagged" = COALESCE("allMinesFlagged", $7),
                   "hasEight" = COALESCE("hasEight", $8),
                   "bbbv" = COALESCE("bbbv", $9)
                 WHERE id = $1`,
                [
                  row.scoreId,
                  facts.flagsPlaced,
                  facts.guessCount,
                  facts.flagActions,
                  facts.wastedMoves,
                  facts.wrongFlags,
                  facts.allMinesFlagged,
                  facts.hasEight,
                  // 0 = measured and unmeasurable (a one-move log): never NULL again, so the drain never rereads the win.
                  facts.bbbv ?? 0,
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
      SELECT COUNT(*)::int AS n FROM (
        SELECT s.id FROM minesweeper_scores s
        WHERE s."flagsPlaced" IS NULL AND s."factsUnreadable" IS NOT TRUE
          AND EXISTS (SELECT 1 FROM minesweeper_replays r WHERE r."scoreId" = s.id)
        UNION
        SELECT s.id FROM minesweeper_scores s
        WHERE s."bbbv" IS NULL AND s."factsUnreadable" IS NOT TRUE
          AND EXISTS (SELECT 1 FROM minesweeper_replays r WHERE r."scoreId" = s.id)
      ) pending`)) as Array<{
      n: number;
    }>;
    return r?.n ?? 0;
  }

  /** The wins of one player still waiting for their facts. */
  private async pendingFor(userId: string): Promise<number> {
    const [r] = (await this.scores.query(
      `/* player:pending-user */
      SELECT COUNT(*)::int AS n FROM (
        SELECT s.id FROM minesweeper_scores s
        WHERE s."userId" = $1 AND s."flagsPlaced" IS NULL AND s."factsUnreadable" IS NOT TRUE
          AND EXISTS (SELECT 1 FROM minesweeper_replays r WHERE r."scoreId" = s.id)
        UNION
        SELECT s.id FROM minesweeper_scores s
        WHERE s."userId" = $1 AND s."bbbv" IS NULL AND s."factsUnreadable" IS NOT TRUE
          AND EXISTS (SELECT 1 FROM minesweeper_replays r WHERE r."scoreId" = s.id)
      ) pending`,
      [userId]
    )) as Array<{ n: number }>;
    return r?.n ?? 0;
  }
}
