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
import { secretText, type AchievementLocale } from './minesweeper.achievements.texts';

/** One achievement as the API lists it: only what was EARNED, never a loss. */
export interface EarnedAchievement extends AchievementKey {
  earnedAt: string;
  /** True for a secret one: the client marks it "secret" once earned. */
  secret: boolean;
  /** The name and the criterion of an EARNED secret one, in the caller's locale: they live on the server only. */
  label?: string;
  criterion?: string;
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
   * Takes the player's advisory lock for the rest of the transaction `em` runs in (`pg_advisory_xact_lock`, released
   * at commit or rollback). EVERY writer of a player's achievements takes it first - the award after a win and a
   * moderator's removal of a score - so two of them never interleave: without it a reconcile that read the scores
   * before a removal committed could insert, after it, a row crediting the removed score (a foreign-key violation or a
   * stale credit), or two concurrent reconciles could each delete what the other had just inserted. Re-taking it in the
   * same transaction is free (Postgres counts the holds).
   */
  async lockPlayer(userId: string, em: EntityManager): Promise<void> {
    this.logger.debug(`minesweeper achievements lock user=${userId}`);
    await em.query(`SELECT pg_advisory_xact_lock(hashtext('minesweeper-ach:' || $1))`, [userId]);
  }

  /**
   * Runs `fn` holding the player's lock: inside `manager`'s transaction when given (a score removal is its own
   * transaction), else in a new one.
   */
  private async withPlayerLock<T>(
    userId: string,
    manager: EntityManager | undefined,
    fn: (em: EntityManager) => Promise<T>
  ): Promise<T> {
    if (manager) {
      await this.lockPlayer(userId, manager);
      return fn(manager);
    }
    return this.achievements.manager.transaction(async (em) => {
      await this.lockPlayer(userId, em);
      return fn(em);
    });
  }

  /**
   * Brings the player's derived achievements in line with their surviving wins, holding the player's lock and inside
   * `manager`'s transaction when given. Returns the keys newly inserted.
   */
  async reconcile(userId: string, manager?: EntityManager): Promise<AchievementKey[]> {
    return this.withPlayerLock(userId, manager, (em) => this.reconcileIn(userId, em));
  }

  /** The body of {@link reconcile}: the caller already holds the player's lock. */
  private async reconcileIn(userId: string, em: EntityManager): Promise<AchievementKey[]> {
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
    const heldByKey = new Map(
      held.map((h) => [achievementKey({ id: h.achievement as never, tier: h.tier }), h])
    );
    const wanted = new Set(derived.map(achievementKey));

    const unlocked: AchievementKey[] = [];
    for (const d of derived) {
      const have = heldByKey.get(achievementKey(d));
      if (have) {
        // Its credited score was removed (the foreign key set it NULL) but another win still justifies it: the
        // achievement keeps its `earnedAt`, only the credit moves to the win that now holds it up.
        if (have.scoreId === null) {
          await em.query(
            `UPDATE minesweeper_achievements SET "scoreId" = $4 WHERE "userId" = $1 AND achievement = $2 AND tier = $3`,
            [userId, d.id, d.tier, d.scoreId]
          );
          this.logger.log(
            `minesweeper achievement re-credited user=${userId} id=${d.id} tier=${d.tier} score=${d.scoreId}`
          );
        }
        continue;
      }
      const rows = (await em.query(
        `INSERT INTO minesweeper_achievements ("userId", achievement, tier, "scoreId")
         VALUES ($1, $2, $3, $4) ON CONFLICT ("userId", achievement, tier) DO NOTHING
         RETURNING achievement`,
        [userId, d.id, d.tier, d.scoreId]
      )) as unknown[];
      if (rows.length > 0) unlocked.push({ id: d.id, tier: d.tier });
    }
    for (const h of held) {
      // promo_first is an event of its moment: never derived, and kept only while its own score exists (the
      // foreign key sets it NULL when that score is removed, and a NULL one is revoked here).
      const isEvent = h.achievement === 'promo_first';
      const key = achievementKey({ id: h.achievement as never, tier: h.tier });
      if (isEvent ? h.scoreId !== null : wanted.has(key)) continue;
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
   * "Premier de la promo": the player's BEST time at the moment of this win (its `verifiedAt`, so a resubmit that
   * is judged later is judged on the standing of the win, not of the retry) is strictly the best of their promo,
   * among at least {@link PROMO_FIRST_MIN_PLAYERS} ranked players (banned players and the other side of the review
   * cohort do not count, as in every ranking). The credit goes to the player's best score of that moment, not to the
   * newest win. A caller who is not among the ranked players (banned, other side) earns nothing. Returns whether it
   * was newly inserted.
   *
   * It stays an EVENT: a later unban of a rival, or the removal or restoration of a faster rival score, does not
   * grant or revoke it afterwards. Accepted because it records a moment ("you were first when you won"), re-deriving
   * it would let a moderation act on someone else take a badge from a player who did nothing, and the only thing that
   * ends it is the removal of its own score (the foreign key; `reconcile` then deletes the row).
   */
  private async awardPromoFirst(
    userId: string,
    scoreId: string,
    em: EntityManager
  ): Promise<boolean> {
    const rows = (await em.query(
      `
      WITH me AS (SELECT promo FROM users WHERE id = $1 AND promo IS NOT NULL),
      win AS (SELECT "verifiedAt" AS at FROM minesweeper_scores WHERE id = $2 AND "userId" = $1),
      bests AS (
        SELECT s."userId" AS uid, MIN(s."durationMs") AS best
        FROM minesweeper_scores s
        JOIN users u ON u.id = s."userId"
        WHERE u.promo = (SELECT promo FROM me)
          AND s."verifiedAt" <= (SELECT at FROM win)
          AND NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = s."userId")
          AND ${sameSideAsSql(userId, 's."userId"')}
        GROUP BY s."userId"
      ),
      mine AS (
        SELECT id FROM minesweeper_scores
        WHERE "userId" = $1 AND "verifiedAt" <= (SELECT at FROM win)
        ORDER BY "durationMs" ASC, "verifiedAt" ASC LIMIT 1
      )
      SELECT (SELECT id FROM mine) AS best_score_id,
             (SELECT COUNT(*)::int FROM bests) AS players,
             (SELECT COUNT(*)::int FROM bests o
               WHERE o.uid <> $1 AND o.best <= (SELECT best FROM bests WHERE uid = $1)) AS not_behind
      WHERE EXISTS (SELECT 1 FROM me) AND EXISTS (SELECT 1 FROM win)
        AND EXISTS (SELECT 1 FROM bests WHERE uid = $1)
      `,
      [userId, scoreId]
    )) as Array<{
      best_score_id: string | null;
      players: number | string;
      not_behind: number | string;
    }>;
    const row = rows[0];
    if (
      !row ||
      !row.best_score_id ||
      Number(row.players) < PROMO_FIRST_MIN_PLAYERS ||
      Number(row.not_behind) > 0
    ) {
      this.logger.debug(`minesweeper promo_first not earned user=${userId} score=${scoreId}`);
      return false;
    }
    const inserted = (await em.query(
      `INSERT INTO minesweeper_achievements ("userId", achievement, tier, "scoreId")
       VALUES ($1, 'promo_first', 0, $2) ON CONFLICT ("userId", achievement, tier) DO NOTHING
       RETURNING achievement`,
      [userId, row.best_score_id]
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
      // ONE transaction under the player's lock: a removal cannot land between the read and the write.
      return await this.withPlayerLock(userId, undefined, async (em) => {
        const unlocked = await this.reconcileIn(userId, em);
        if (await this.awardPromoFirst(userId, scoreId, em))
          unlocked.push({ id: 'promo_first', tier: 0 });
        return unlocked;
      });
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
  async view(
    userId: string,
    viewerId?: string,
    locale: AchievementLocale = 'fr'
  ): Promise<AchievementsView> {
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
    const earned: EarnedAchievement[] = rows.map((r) => {
      const secret = isSecretAchievement(r.achievement);
      // A secret's text leaves the server only now that it is earned (and only in the caller's locale).
      const text = secret ? secretText(r.achievement, locale) : null;
      return {
        id: r.achievement as AchievementKey['id'],
        tier: r.tier,
        earnedAt: r.earnedAt.toISOString(),
        secret,
        ...text,
      };
    });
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
