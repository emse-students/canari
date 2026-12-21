import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import { sameSideOfReviewCohort } from '../review-cohort';
import { sameSideAsSql } from './minesweeper.cohort-sql';
import { MinesweeperAchievement } from './entities/minesweeper-achievement.entity';
import { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import {
  CATALOGUE,
  DECLARABLE_IDS,
  DECLARABLE_WITHOUT_CHALLENGE,
  LOSS_CAUSE_IDS,
  PROMO_FIRST_MIN_PLAYERS,
  SECRET_ACHIEVEMENT_IDS,
  TOPGUN_RANK,
  achievementDef,
  achievementKey,
  derivedAchievements,
  isSecretAchievement,
  type AchievementKey,
  type LossFacts,
  type WinFacts,
} from './minesweeper.achievements';
import { secretText, type AchievementLocale } from './minesweeper.achievements.texts';
import { minesweeperAreaRefusal } from '../common/minesweeper-refusal-codes';

/** One achievement as the API lists it: only what was EARNED, never a loss. */
export interface EarnedAchievement extends AchievementKey {
  earnedAt: string;
  /** True for a secret one: the client marks it "secret" once earned. */
  secret: boolean;
  /** The name and the picture of an EARNED secret one: they live on the server only. */
  label?: string;
  art?: string;
}

/**
 * What a client may learn of a player's achievements: the earned ones in full, and only a COUNT of the secret ones
 * still locked: a locked secret's name and art never leave the server. `total` is the size of the catalogue.
 */
export interface AchievementsView {
  earned: EarnedAchievement[];
  lockedSecrets: number;
  total: number;
}

/** The score columns the judge reads. */
const FACT_COLUMNS = [
  'id',
  'challengeId',
  'durationMs',
  'verifiedAt',
  'witnessed',
  'guessCount',
  'flagActions',
  'wastedMoves',
  'wrongFlags',
  'allMinesFlagged',
  'hasEight',
] as const;

/** One game the catch-up leaves out of what it credits (it stays a boundary): the award that follows announces what that game alone earned. */
interface GameScope {
  scoreId?: string;
  challengeId?: string;
}

/** The standing of one player at the moment of one win, in a scope (the whole ranking, or their promo). */
interface Standing {
  best_score_id: string | null;
  players: number | string;
  ahead: number | string;
  not_behind: number | string;
}

/**
 * THE AWARD, from durable state (`docs/wiki/frontend/modules/minesweeper.md`, "Achievements"). The `win`, `history`
 * and `meta` achievements are pure functions of the player's surviving rows (`derivedAchievements`), so `reconcile`
 * can run any number of times: a missing row is inserted (the primary key makes a second insert a no-op), a row no
 * surviving win or game justifies is deleted. The `event` ones (a rank, a record) are awarded where the standing is
 * known, at the win; the `declared` ones when the phone says so and the server finds the game. Nothing here ever
 * refuses or fails a win: see {@link judgeNewWin}.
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
   * at commit or rollback). EVERY writer of a player's achievements takes it first - the award after a win, a
   * declaration and a moderator's removal of a score - so two of them never interleave: without it a reconcile that
   * read the scores before a removal committed could insert, after it, a row crediting the removed score (a
   * foreign-key violation or a stale credit), or two concurrent reconciles could each delete what the other had just
   * inserted. Re-taking it in the same transaction is free (Postgres counts the holds).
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
   * Brings the player's derived achievements in line with their surviving wins and games, holding the player's lock
   * and inside `manager`'s transaction when given. Returns the keys newly inserted.
   */
  async reconcile(userId: string, manager?: EntityManager): Promise<AchievementKey[]> {
    return this.withPlayerLock(userId, manager, (em) => this.reconcileIn(userId, em));
  }

  /**
   * Credits, SILENTLY, what the player's earlier games already justified and no row holds yet (a win that predates
   * the achievements, the first read after the release). Called before a game's own award, with that game left out
   * of the facts, so the award that follows announces only what THAT game earned. Inserts only: a revocation waits
   * for a real reconcile. Idempotent (the primary key), and the keys it inserts are never returned.
   */
  private async catchUpIn(userId: string, em: EntityManager, game: GameScope): Promise<void> {
    const caught = await this.reconcileIn(userId, em, { game, insertOnly: true });
    if (caught.length > 0) {
      this.logger.log(
        `minesweeper achievements caught up silently user=${userId} ${caught.map(achievementKey).join(',')}`
      );
    }
  }

  /**
   * Settles a player's derived achievements on their own read, under their lock, so a win that predates the
   * achievements is credited the first time the player opens the game or the profile, whatever they play next.
   * NEVER throws: a failure is logged at error and the read answers with what is stored.
   */
  async settle(userId: string): Promise<void> {
    try {
      await this.withPlayerLock(userId, undefined, async (em) => {
        await this.awardCurrentEventsIn(userId, em);
        await this.catchUpIn(userId, em, {});
      });
    } catch (err) {
      this.logger.error(
        `minesweeper achievements settle failed user=${userId}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /**
   * The player's achievements brought to the CURRENT state, with their revocations, under their lock: the rank events
   * their standing NOW justifies ({@link awardCurrentEventsIn}), then a full reconcile. What the facts drain runs for a
   * player once the replays of their older wins are read. SILENT BY TYPE (owner, 2026-12-18): it returns nothing, so no
   * caller can announce what a catch-up credited; only a game's own award (`judgeNewWin`, `declare`) returns keys.
   * NEVER throws (logged at error, the next read heals it).
   */
  async refresh(userId: string): Promise<void> {
    try {
      await this.withPlayerLock(userId, undefined, async (em) => {
        await this.awardCurrentEventsIn(userId, em);
        await this.reconcileIn(userId, em);
      });
    } catch (err) {
      this.logger.error(
        `minesweeper achievements refresh failed user=${userId}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /**
   * The rank events a player earned WITHOUT a new win: they are in the top {@link TOPGUN_RANK}, first overall or first of
   * their promo NOW (judged on every score stored, the DATABASE's present), and "I'll be back" from their own history
   * (a win strictly faster than every one before it). Each is credited to the score that holds it up (the player's best,
   * or for "back" the earliest win that beat the earlier ones), inserted silently, never revoked because somebody
   * else passed the player later (an event is a moment, a badge is never taken for another person's act) and revoked
   * only with its own credited score, as every event. Idempotent: the primary key.
   */
  private async awardCurrentEventsIn(userId: string, em: EntityManager): Promise<AchievementKey[]> {
    const mine = (await em.query(
      `/* ach:current-best */
       SELECT id FROM minesweeper_scores WHERE "userId" = $1 ORDER BY "durationMs" ASC, "verifiedAt" ASC LIMIT 1`,
      [userId]
    )) as Array<{ id: string }>;
    if (mine.length === 0) return [];
    const bestId = mine[0].id;
    const inserted: AchievementKey[] = [];
    const award = async (id: string, credit: string): Promise<void> => {
      if (await this.insert(em, userId, id, 0, credit)) inserted.push({ id, tier: 0 });
    };
    const overall = await this.standingAt(em, userId, bestId, 'overall', true);
    if (overall?.best_score_id) {
      if (Number(overall.ahead) < TOPGUN_RANK) await award('topgun', overall.best_score_id);
      if (Number(overall.players) >= PROMO_FIRST_MIN_PLAYERS && Number(overall.not_behind) === 0)
        await award('king', overall.best_score_id);
    }
    const promo = await this.standingAt(em, userId, bestId, 'promo', true);
    if (
      promo?.best_score_id &&
      Number(promo.players) >= PROMO_FIRST_MIN_PLAYERS &&
      Number(promo.not_behind) === 0
    )
      await award('highlander', promo.best_score_id);
    const back = (await em.query(
      `/* ach:current-back */
       SELECT w.id FROM minesweeper_scores w
       WHERE w."userId" = $1
         AND w."durationMs" < (SELECT MIN(p."durationMs") FROM minesweeper_scores p
                               WHERE p."userId" = $1 AND p."verifiedAt" < w."verifiedAt")
       ORDER BY w."verifiedAt" ASC LIMIT 1`,
      [userId]
    )) as Array<{ id: string }>;
    if (back.length > 0) await award('back', back[0].id);
    if (inserted.length > 0) {
      this.logger.log(
        `minesweeper rank events from the current standing user=${userId} ${inserted.map((k) => k.id).join(',')}`
      );
    }
    return inserted;
  }

  /** The wins and the lost games of a player, as the judge reads them (`game`: one game left out). */
  private async factsOf(
    userId: string,
    em: EntityManager,
    game: GameScope = {}
  ): Promise<{ wins: WinFacts[]; losses: LossFacts[] }> {
    const allScores = await em.find(MinesweeperScore, {
      where: { userId },
      select: Object.fromEntries(FACT_COLUMNS.map((c) => [c, true])),
    });
    const scores = allScores;
    const allChallenges = await em.find(MinesweeperChallenge, {
      where: { userId },
      select: { id: true, playedAt: true, status: true },
    });
    const challenges = allChallenges;
    const playedAt = new Map(challenges.map((c) => [c.id, c.playedAt]));
    const wonChallenges = new Set(scores.map((s) => s.challengeId));
    const wins: WinFacts[] = scores.map((s) => ({
      scoreId: s.id,
      durationMs: s.durationMs,
      verifiedAt: s.verifiedAt,
      // The first dig the server heard; a build that never reports it falls back to the end minus the duration.
      startedAt: playedAt.get(s.challengeId) ?? new Date(s.verifiedAt.getTime() - s.durationMs),
      witnessed: s.witnessed,
      guessCount: s.guessCount,
      flagActions: s.flagActions,
      wastedMoves: s.wastedMoves,
      wrongFlags: s.wrongFlags,
      allMinesFlagged: s.allMinesFlagged,
      hasEight: s.hasEight,
      // Left out of what it credits, kept as a boundary of the spans and runs (see `WinFacts.excluded`).
      excluded: s.id === game.scoreId,
    }));
    // A LOSS is a challenge whose first dig the server heard and that never became a win (abandons count); a
    // rejected one is a refused cheat, never a loss. A build that never reports starts has no loss to count.
    const losses: LossFacts[] = challenges
      .filter(
        (c) =>
          c.playedAt !== null &&
          c.status !== 'submitted' &&
          c.status !== 'rejected' &&
          !wonChallenges.has(c.id)
      )
      .map((c) => ({ startedAt: c.playedAt as Date, excluded: c.id === game.challengeId }));
    return { wins, losses };
  }

  /**
   * The body of {@link reconcile}: the caller already holds the player's lock. `game` leaves one game out of the
   * facts and `insertOnly` skips the revocations: together they are the silent catch-up of {@link catchUpIn}.
   */
  private async reconcileIn(
    userId: string,
    em: EntityManager,
    opts: { game?: GameScope; insertOnly?: boolean } = {}
  ): Promise<AchievementKey[]> {
    this.logger.debug(
      `minesweeper achievements reconcile user=${userId}${opts.insertOnly ? ' (insert only)' : ''}`
    );
    const { wins, losses } = await this.factsOf(userId, em, opts.game);
    const held = await em.find(MinesweeperAchievement, { where: { userId } });
    const heldByKey = new Map(
      held.map((h) => [achievementKey({ id: h.achievement, tier: h.tier }), h])
    );
    // The events and the declarations a meta achievement counts: they cannot be derived, only held.
    const standing = new Set(
      held
        .filter((h) => {
          const kind = achievementDef(h.achievement)?.kind;
          return (kind === 'event' && h.scoreId !== null) || kind === 'declared';
        })
        .map((h) => achievementKey({ id: h.achievement, tier: h.tier }))
    );
    const metaRow = heldByKey.get(achievementKey({ id: 'anypct', tier: 0 }));
    // The catalogue's epochs matter only to a player who holds the meta (see `derivedAchievements`).
    const addedAt = new Map<string, Date>();
    if (metaRow) {
      const epochs = (await em.query(
        `SELECT achievement, "addedAt" FROM minesweeper_catalogue_epochs`
      )) as Array<{ achievement: string; addedAt: Date }>;
      for (const e of epochs) addedAt.set(e.achievement, new Date(e.addedAt));
    }
    const derived = derivedAchievements(
      wins,
      losses,
      new Date(),
      standing,
      metaRow ? new Date(metaRow.earnedAt) : null,
      addedAt
    );
    const wanted = new Set(derived.map(achievementKey));

    const unlocked: AchievementKey[] = [];
    for (const d of derived) {
      const have = heldByKey.get(achievementKey(d));
      if (have) {
        // Its credited score was removed (the foreign key set it NULL) but another win still justifies it: the
        // achievement keeps its `earnedAt`, only the credit moves to the win that now holds it up.
        if (have.scoreId === null && d.scoreId !== null) {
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
      // A credit that comes from a score is dated by that score: a win of October credited today reads October.
      const at =
        d.scoreId === null ? null : (wins.find((w) => w.scoreId === d.scoreId)?.verifiedAt ?? null);
      if (await this.insert(em, userId, d.id, d.tier, d.scoreId, at)) {
        unlocked.push({ id: d.id, tier: d.tier });
      }
    }
    for (const h of opts.insertOnly ? [] : held) {
      const kind = achievementDef(h.achievement)?.kind;
      if (kind === undefined) {
        this.logger.warn(
          `minesweeper achievement unknown to this build user=${userId} id=${h.achievement}: left alone`
        );
        continue;
      }
      const key = achievementKey({ id: h.achievement, tier: h.tier });
      // An event is the standing of its moment: kept while its own score exists (the foreign key sets it NULL when
      // that score is removed, and a NULL one is revoked here). A declaration is never revoked.
      if (kind === 'declared' || (kind === 'event' ? h.scoreId !== null : wanted.has(key)))
        continue;
      await em.query(
        `DELETE FROM minesweeper_achievements WHERE "userId" = $1 AND achievement = $2 AND tier = $3`,
        [userId, h.achievement, h.tier]
      );
      this.logger.warn(
        `minesweeper achievement revoked user=${userId} id=${h.achievement} tier=${h.tier}: nothing surviving justifies it`
      );
    }
    if (unlocked.length > 0) {
      this.logger.log(
        `minesweeper achievements unlocked user=${userId} ${unlocked.map(achievementKey).join(',')}`
      );
    }
    return unlocked;
  }

  /** Inserts one row; the primary key makes a second insert a no-op. Returns whether it was new. */
  private async insert(
    em: EntityManager,
    userId: string,
    id: string,
    tier: number,
    scoreId: string | null,
    earnedAt: Date | null = null
  ): Promise<boolean> {
    const rows = (await em.query(
      `INSERT INTO minesweeper_achievements ("userId", achievement, tier, "scoreId", "earnedAt")
       VALUES ($1, $2, $3, $4, COALESCE($5, now())) ON CONFLICT ("userId", achievement, tier) DO NOTHING
       RETURNING achievement`,
      [userId, id, tier, scoreId, earnedAt]
    )) as unknown[];
    return rows.length > 0;
  }

  /**
   * The standing of `userId` at the moment of the win `scoreId` (its `verifiedAt`, so a resubmit judged later is
   * judged on the standing of the win, not of the retry): every ranked player's best time up to that moment, in the
   * whole ranking or in the player's promo (banned players and the other side of the review cohort do not count, as
   * in every ranking). `ahead` is the players strictly faster, `not_behind` the others at least as fast. Null when
   * the player is not among them (banned, other side, no promo for the promo scope).
   */
  private async standingAt(
    em: EntityManager,
    userId: string,
    scoreId: string,
    scope: 'overall' | 'promo',
    current = false
  ): Promise<Standing | null> {
    const promo = scope === 'promo';
    const rows = (await em.query(
      `
      /* ach:${scope} */
      WITH ${promo ? 'me AS (SELECT promo FROM users WHERE id = $1 AND promo IS NOT NULL),' : ''}
      win AS (SELECT ${current ? 'now()' : 's0."verifiedAt"'} AS at FROM minesweeper_scores s0 WHERE s0.id = $2 AND s0."userId" = $1),
      bests AS (
        SELECT s."userId" AS uid, MIN(s."durationMs") AS best
        FROM minesweeper_scores s
        ${promo ? 'JOIN users u ON u.id = s."userId"' : ''}
        WHERE ${promo ? 'u.promo = (SELECT promo FROM me) AND' : ''}
          s."verifiedAt" <= (SELECT at FROM win)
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
               WHERE o.uid <> $1 AND o.best < (SELECT best FROM bests WHERE uid = $1)) AS ahead,
             (SELECT COUNT(*)::int FROM bests o
               WHERE o.uid <> $1 AND o.best <= (SELECT best FROM bests WHERE uid = $1)) AS not_behind
      WHERE ${promo ? 'EXISTS (SELECT 1 FROM me) AND' : ''} EXISTS (SELECT 1 FROM win)
        AND EXISTS (SELECT 1 FROM bests WHERE uid = $1)
      `,
      [userId, scoreId]
    )) as Standing[];
    return rows[0] ?? null;
  }

  /**
   * The EVENTS of one win, awarded where the standing is known: "I'll be back" (this win beats the player's own
   * best before it), "Top Gun" (in the first {@link TOPGUN_RANK} of the general ranking), "Il ne peut en rester qu'un"
   * (first of the promo among at least {@link PROMO_FIRST_MIN_PLAYERS}) and "Je suis le roi du monde" (first overall,
   * same minimum). They stay EVENTS: a later unban of a rival, or the removal or restoration of a faster rival
   * score, never grants or revokes one afterwards. Accepted because each records a moment ("you were first when you
   * won"); re-deriving would let a moderation act on someone else take a badge from a player who did nothing. The only
   * thing that ends one is the removal of its own score (the foreign key; `reconcile` then deletes the row).
   * Returns the keys newly inserted.
   */
  private async awardEvents(
    userId: string,
    scoreId: string,
    em: EntityManager
  ): Promise<AchievementKey[]> {
    const out: AchievementKey[] = [];
    const award = async (id: string, credit: string): Promise<void> => {
      if (await this.insert(em, userId, id, 0, credit)) out.push({ id, tier: 0 });
    };
    const beaten = (await em.query(
      `/* ach:back */
       SELECT s.id FROM minesweeper_scores s
       WHERE s.id = $2 AND s."userId" = $1
         AND EXISTS (SELECT 1 FROM minesweeper_scores p WHERE p."userId" = $1 AND p."verifiedAt" < s."verifiedAt")
         AND s."durationMs" < (SELECT MIN(p."durationMs") FROM minesweeper_scores p
                               WHERE p."userId" = $1 AND p."verifiedAt" < s."verifiedAt")`,
      [userId, scoreId]
    )) as unknown[];
    if (beaten.length > 0) await award('back', scoreId);

    // "You'll be back": this win is the player's new best AND takes the place back from a rival who had passed them.
    // "Had passed" is read from the stored scores (their `verifiedAt`), not from a rank log: at some earlier instant
    // the player's best was strictly ahead of the rival's, then a later score of the rival beat the player's best,
    // and now this win beats the rival's best. Strict everywhere (an equal time passes nobody), behind from the start
    // counts for nothing, a banned rival or one on the other side of the review cohort is no rival, and a removed
    // score is simply not a row. One bounded query: the rivals are the players who scored before this win.
    const repassed = (await em.query(
      `/* ach:youllbeback */
       SELECT w.id FROM minesweeper_scores w
       WHERE w.id = $2 AND w."userId" = $1
         AND w."durationMs" < (SELECT MIN(p."durationMs") FROM minesweeper_scores p
                               WHERE p."userId" = $1 AND p."verifiedAt" < w."verifiedAt")
         AND EXISTS (
           SELECT 1 FROM (
             SELECT DISTINCT s."userId" AS rid FROM minesweeper_scores s
             WHERE s."userId" <> $1 AND s."verifiedAt" <= w."verifiedAt"
               AND NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = s."userId")
               AND ${sameSideAsSql(userId, 's."userId"')}
           ) rv
           WHERE w."durationMs" < (SELECT MIN(x."durationMs") FROM minesweeper_scores x
                                   WHERE x."userId" = rv.rid AND x."verifiedAt" <= w."verifiedAt")
             AND EXISTS (
               SELECT 1 FROM minesweeper_scores r
               WHERE r."userId" = rv.rid AND r."verifiedAt" < w."verifiedAt"
                 AND r."durationMs" < (SELECT MIN(p."durationMs") FROM minesweeper_scores p
                                       WHERE p."userId" = $1 AND p."verifiedAt" < r."verifiedAt")
                 AND EXISTS (
                   SELECT 1 FROM minesweeper_scores pu
                   WHERE pu."userId" IN ($1, rv.rid) AND pu."verifiedAt" < r."verifiedAt"
                     AND (SELECT MIN(p."durationMs") FROM minesweeper_scores p
                          WHERE p."userId" = $1 AND p."verifiedAt" <= pu."verifiedAt")
                       < (SELECT MIN(x."durationMs") FROM minesweeper_scores x
                          WHERE x."userId" = rv.rid AND x."verifiedAt" <= pu."verifiedAt")
                 )
             )
         )`,
      [userId, scoreId]
    )) as unknown[];
    if (repassed.length > 0) await award('youllbeback', scoreId);

    const overall = await this.standingAt(em, userId, scoreId, 'overall');
    // "Top Gun" and "Il ne peut en rester qu'un" reward a win that IS the player's best at that moment: a slower win
    // after a better one is no moment of glory.
    if (overall?.best_score_id) {
      if (overall.best_score_id === scoreId && Number(overall.ahead) < TOPGUN_RANK)
        await award('topgun', overall.best_score_id);
      if (Number(overall.players) >= PROMO_FIRST_MIN_PLAYERS && Number(overall.not_behind) === 0)
        await award('king', overall.best_score_id);
    }
    const promo = await this.standingAt(em, userId, scoreId, 'promo');
    if (
      promo?.best_score_id === scoreId &&
      Number(promo.players) >= PROMO_FIRST_MIN_PLAYERS &&
      Number(promo.not_behind) === 0
    )
      await award('highlander', promo.best_score_id);
    if (out.length === 0) {
      this.logger.debug(`minesweeper rank events none user=${userId} score=${scoreId}`);
    }
    return out;
  }

  /**
   * The award after a freshly stored win. NEVER throws: the win is already recorded and a failure here must not
   * turn it into an error for the player; it is logged at error and the next reconcile heals it. An empty list is
   * then the honest answer ("nothing announced"), never an invented one.
   */
  async judgeNewWin(userId: string, scoreId: string): Promise<AchievementKey[]> {
    try {
      // ONE transaction under the player's lock: a removal cannot land between the read and the write. The events
      // come first so the meta achievements (every tier at gold, every other one) see them.
      return await this.withPlayerLock(userId, undefined, async (em) => {
        // What the player's EARLIER games already justified is credited first and silently: the banner names only
        // what this game earned.
        await this.catchUpIn(userId, em, { scoreId });
        const events = await this.awardEvents(userId, scoreId, em);
        const unlocked = await this.reconcileIn(userId, em);
        return [...events, ...unlocked];
      });
    } catch (err) {
      this.logger.error(
        `minesweeper achievements judge failed user=${userId} score=${scoreId}: ${err instanceof Error ? err.message : String(err)}`
      );
      return [];
    }
  }

  /**
   * An achievement the PHONE declares: a lost game's cause (the second click was a mine, one safe cell was left, the
   * anti-cheat trap fired), a hundred taps on one cell, the old Settings entry, the tutorial. The server cannot see
   * these (only a won game reaches it), so it checks what it can: the id is declarable, and the ranked challenge named
   * exists, is the caller's and was STARTED (the server heard its first dig); for a LOSS cause ({@link LOSS_CAUSE_IDS})
   * it must also be undecided: a challenge already submitted, rejected or won is refused. An id already held
   * answers at once, before any other read or any lock (a loop of declares costs one query). The tutorial and the Settings entry
   * happen outside a game and need no challenge. Nobody gains anything by faking these (a badge, no rank).
   * Returns the keys newly inserted, the meta ones included. Throws a 400 for an undeclarable id or a missing
   * challenge, a 404 for a challenge that is not the caller's (not confirmed to exist).
   */
  async declare(userId: string, id: string, challengeId?: string): Promise<AchievementKey[]> {
    this.logger.debug(`minesweeper achievement declare user=${userId} id=${id}`);
    if (!DECLARABLE_IDS.includes(id)) {
      this.logger.warn(`minesweeper declare refused: not declarable user=${userId} id=${id}`);
      throw new BadRequestException(
        minesweeperAreaRefusal('MINESWEEPER_ACHIEVEMENT_NOT_DECLARABLE')
      );
    }
    const already = await this.achievements.find({
      where: { userId, achievement: id },
      select: { achievement: true },
      take: 1,
    });
    if (already.length > 0) {
      this.logger.debug(`minesweeper declare skipped: already held user=${userId} id=${id}`);
      return [];
    }
    if (!DECLARABLE_WITHOUT_CHALLENGE.includes(id)) {
      if (!challengeId) {
        this.logger.warn(`minesweeper declare refused: no challenge user=${userId} id=${id}`);
        throw new BadRequestException(
          minesweeperAreaRefusal('MINESWEEPER_RANKED_CHALLENGE_REQUIRED')
        );
      }
      const challenge = await this.achievements.manager.findOne(MinesweeperChallenge, {
        where: { id: challengeId },
        select: { id: true, userId: true, playedAt: true, status: true },
      });
      if (!challenge || challenge.userId !== userId) {
        this.logger.warn(`minesweeper declare refused: unknown challenge user=${userId} id=${id}`);
        throw new NotFoundException(minesweeperAreaRefusal('MINESWEEPER_CHALLENGE_NOT_FOUND'));
      }
      if (challenge.playedAt === null) {
        this.logger.warn(`minesweeper declare refused: not started user=${userId} id=${id}`);
        // A TYPED, RETRYABLE answer (409 + code): the first-dig ping that sets `playedAt` is fire-and-forget and may
        // land AFTER this declaration, so the client keeps the debt on this code instead of dropping it as a verdict.
        throw new ConflictException({
          statusCode: 409,
          code: 'challenge_not_started',
          message: 'Challenge was never started',
        });
      }
      if (LOSS_CAUSE_IDS.includes(id)) {
        const won = await this.achievements.manager.findOne(MinesweeperScore, {
          where: { challengeId },
          select: { id: true },
        });
        if (won || challenge.status === 'submitted' || challenge.status === 'rejected') {
          this.logger.warn(`minesweeper declare refused: game not lost user=${userId} id=${id}`);
          throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_CHALLENGE_NOT_LOST'));
        }
      }
    }
    return this.withPlayerLock(userId, undefined, async (em) => {
      // Older credits first, silently, with the declared game left out (it may be the tenth loss it announces).
      await this.catchUpIn(userId, em, { challengeId });
      const unlocked: AchievementKey[] = [];
      if (await this.insert(em, userId, id, 0, null)) unlocked.push({ id, tier: 0 });
      return [...unlocked, ...(await this.reconcileIn(userId, em))];
    });
  }

  /**
   * What the API shows of a player. A banned player, or one across the review cohort's boundary from a viewer,
   * shows nothing earned (the rows are kept: an unban restores them, as for the scores). The locked-secret count is
   * the whole catalogue then, as for a player who has earned nothing.
   */
  async view(
    userId: string,
    viewerId?: string,
    locale: AchievementLocale = 'fr',
    settle = false
  ): Promise<AchievementsView> {
    const total = CATALOGUE.length;
    const hidden =
      (viewerId !== undefined && !sameSideOfReviewCohort(viewerId, userId)) ||
      (await this.isBanned(userId));
    if (hidden) {
      this.logger.debug(`minesweeper achievements hidden user=${userId}`);
      return { earned: [], lockedSecrets: SECRET_ACHIEVEMENT_IDS.length, total };
    }
    // The player's OWN read credits what their older wins justify before it answers (see `settle`).
    if (settle) await this.settle(userId);
    const rows = await this.achievements.find({
      where: { userId },
      order: { earnedAt: 'ASC' },
    });
    const earned: EarnedAchievement[] = rows.map((r) => {
      const secret = isSecretAchievement(r.achievement);
      // A secret's name and picture leave the server only now that it is earned (the name in the caller's locale).
      const text = secret ? secretText(r.achievement, locale) : null;
      return {
        id: r.achievement,
        tier: r.tier,
        earnedAt: r.earnedAt.toISOString(),
        secret,
        ...text,
      };
    });
    const earnedSecrets = new Set(earned.filter((e) => e.secret).map((e) => e.id));
    return { earned, lockedSecrets: SECRET_ACHIEVEMENT_IDS.length - earnedSecrets.size, total };
  }

  private async isBanned(userId: string): Promise<boolean> {
    const rows = (await this.achievements.manager.query(
      `SELECT 1 FROM minesweeper_bans WHERE "userId" = $1 LIMIT 1`,
      [userId]
    )) as unknown[];
    return rows.length > 0;
  }
}
