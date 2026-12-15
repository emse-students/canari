import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import { sameSideOfReviewCohort } from '../review-cohort';
import { sameSideAsSql } from './minesweeper.cohort-sql';
import { MinesweeperAchievement } from './entities/minesweeper-achievement.entity';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import {
  PROMO_FIRST_MIN_PLAYERS,
  SECRET_ACHIEVEMENT_IDS,
  achievementKey,
  derivedAchievements,
  isSecretAchievement,
  type AchievementKey,
} from './minesweeper.achievements';

/** One achievement as the API lists it: only what was EARNED, never a loss. */
export interface EarnedAchievement extends AchievementKey {
  earnedAt: string;
  /** True for a secret one: the client marks it "secret" once earned. */
  secret: boolean;
}

/**
 * What a client may learn of a player's achievements: the earned ones in full, and only a COUNT of the secret ones
 * still locked (owner, 2026-12-15): a locked secret's name and criterion never leave the server.
 */
export interface AchievementsView {
  earned: EarnedAchievement[];
  lockedSecrets: number;
}

/** The score columns the judge reads. */
const FACT_COLUMNS = [
  'id',
  'durationMs',
  'verifiedAt',
  'witnessed',
  'guessCount',
  'flagActions',
  'wastedMoves',
] as const;

/**
 * THE AWARD, from durable state. Every achievement but "Premier de la promo" is a pure function of the player's
 * surviving verified wins (`derivedAchievements`), so `reconcile` can run any number of times: a missing row is
 * inserted (the primary key makes a second insert a no-op), a row no surviving win justifies is deleted. That is
 * what makes a removed score revoke exactly what only it earned, and a retry or a crash between the win and the award
 * heal on the next call. Nothing here ever refuses or fails a win: see {@link judgeNewWin}.
 */
@Injectable()
export class MinesweeperAchievementsService {
  private readonly logger = new Logger(MinesweeperAchievementsService.name);

  constructor(
    @InjectRepository(MinesweeperAchievement)
    private readonly achievements: Repository<MinesweeperAchievement>
  ) {}

  /**
   * Brings the player's derived achievements in line with their surviving wins, inside `manager`'s transaction when
   * given (a score removal revokes in the SAME transaction as the delete). Returns the keys newly inserted.
   */
  async reconcile(userId: string, manager?: EntityManager): Promise<AchievementKey[]> {
    const em = manager ?? this.achievements.manager;
    this.logger.debug(`minesweeper achievements reconcile user=${userId}`);
    const scores = await em.find(MinesweeperScore, {
      where: { userId },
      select: Object.fromEntries(FACT_COLUMNS.map((c) => [c, true])),
    });
    const derived = derivedAchievements(
      scores.map((s) => ({
        scoreId: s.id,
        durationMs: s.durationMs,
        verifiedAt: s.verifiedAt,
        witnessed: s.witnessed,
        guessCount: s.guessCount,
        flagActions: s.flagActions,
        wastedMoves: s.wastedMoves,
      }))
    );
    const held = await em.find(MinesweeperAchievement, { where: { userId } });
    const heldKeys = new Set(
      held.map((h) => achievementKey({ id: h.achievement as never, tier: h.tier }))
    );
    const wanted = new Set(derived.map(achievementKey));

    const unlocked: AchievementKey[] = [];
    for (const d of derived) {
      if (heldKeys.has(achievementKey(d))) continue;
      const rows = (await em.query(
        `INSERT INTO minesweeper_achievements ("userId", achievement, tier, "scoreId")
         VALUES ($1, $2, $3, $4) ON CONFLICT ("userId", achievement, tier) DO NOTHING
         RETURNING achievement`,
        [userId, d.id, d.tier, d.scoreId]
      )) as unknown[];
      if (rows.length > 0) unlocked.push({ id: d.id, tier: d.tier });
    }
    for (const h of held) {
      // promo_first is an event of its moment, kept by its score's foreign key and never derived.
      if (h.achievement === 'promo_first') continue;
      if (wanted.has(achievementKey({ id: h.achievement as never, tier: h.tier }))) continue;
      await em.query(
        `DELETE FROM minesweeper_achievements WHERE "userId" = $1 AND achievement = $2 AND tier = $3`,
        [userId, h.achievement, h.tier]
      );
      this.logger.warn(
        `minesweeper achievement revoked user=${userId} id=${h.achievement} tier=${h.tier}: no surviving win justifies it`
      );
    }
    if (unlocked.length > 0) {
      this.logger.log(
        `minesweeper achievements unlocked user=${userId} ${unlocked.map(achievementKey).join(',')}`
      );
    }
    return unlocked;
  }

  /**
   * "Premier de la promo": at the moment of this win the player holds the best time of their promo, strictly,
   * among at least {@link PROMO_FIRST_MIN_PLAYERS} ranked players (banned players and the other side of the review
   * cohort do not count, as in every ranking). Returns whether it was newly inserted.
   */
  async awardPromoFirst(userId: string, scoreId: string): Promise<boolean> {
    const rows = (await this.achievements.manager.query(
      `
      WITH me AS (SELECT promo FROM users WHERE id = $1 AND promo IS NOT NULL),
      bests AS (
        SELECT s."userId" AS uid, MIN(s."durationMs") AS best
        FROM minesweeper_scores s
        JOIN users u ON u.id = s."userId"
        WHERE u.promo = (SELECT promo FROM me)
          AND NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = s."userId")
          AND ${sameSideAsSql(userId, 's."userId"')}
        GROUP BY s."userId"
      )
      SELECT (SELECT COUNT(*)::int FROM bests) AS players,
             (SELECT COUNT(*)::int FROM bests o
               WHERE o.uid <> $1 AND o.best <= (SELECT best FROM bests WHERE uid = $1)) AS not_behind
      WHERE EXISTS (SELECT 1 FROM me)
      `,
      [userId]
    )) as Array<{ players: number | string; not_behind: number | string }>;
    const row = rows[0];
    if (!row || Number(row.players) < PROMO_FIRST_MIN_PLAYERS || Number(row.not_behind) > 0) {
      this.logger.debug(`minesweeper promo_first not earned user=${userId} score=${scoreId}`);
      return false;
    }
    const inserted = (await this.achievements.manager.query(
      `INSERT INTO minesweeper_achievements ("userId", achievement, tier, "scoreId")
       VALUES ($1, 'promo_first', 0, $2) ON CONFLICT ("userId", achievement, tier) DO NOTHING
       RETURNING achievement`,
      [userId, scoreId]
    )) as unknown[];
    return inserted.length > 0;
  }

  /**
   * The award after a freshly stored win. NEVER throws: the win is already recorded and a failure here must not
   * turn it into an error for the player; it is logged at error and the next reconcile heals it. An empty list is
   * then the honest answer ("nothing announced"), never an invented one.
   */
  async judgeNewWin(userId: string, scoreId: string): Promise<AchievementKey[]> {
    try {
      const unlocked = await this.reconcile(userId);
      if (await this.awardPromoFirst(userId, scoreId))
        unlocked.push({ id: 'promo_first', tier: 0 });
      return unlocked;
    } catch (err) {
      this.logger.error(
        `minesweeper achievements judge failed user=${userId} score=${scoreId}: ${err instanceof Error ? err.message : String(err)}`
      );
      return [];
    }
  }

  /**
   * What the API shows of a player. A banned player, or one across the review cohort's boundary from a viewer,
   * shows nothing earned (the rows are kept: an unban restores them, as for the scores). The locked-secret count is
   * the whole catalogue then, as for a player who has earned nothing.
   */
  async view(userId: string, viewerId?: string): Promise<AchievementsView> {
    const hidden =
      (viewerId !== undefined && !sameSideOfReviewCohort(viewerId, userId)) ||
      (await this.isBanned(userId));
    if (hidden) {
      this.logger.debug(`minesweeper achievements hidden user=${userId}`);
      return { earned: [], lockedSecrets: SECRET_ACHIEVEMENT_IDS.length };
    }
    const rows = await this.achievements.find({
      where: { userId },
      order: { earnedAt: 'ASC' },
    });
    const earned = rows.map((r) => ({
      id: r.achievement as AchievementKey['id'],
      tier: r.tier,
      earnedAt: r.earnedAt.toISOString(),
      secret: isSecretAchievement(r.achievement),
    }));
    const earnedSecrets = new Set(earned.filter((e) => e.secret).map((e) => e.id as string));
    return { earned, lockedSecrets: SECRET_ACHIEVEMENT_IDS.length - earnedSecrets.size };
  }

  private async isBanned(userId: string): Promise<boolean> {
    const rows = (await this.achievements.manager.query(
      `SELECT 1 FROM minesweeper_bans WHERE "userId" = $1 LIMIT 1`,
      [userId]
    )) as unknown[];
    return rows.length > 0;
  }
}
