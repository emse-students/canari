import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { Repository } from 'typeorm';
import { clientVersionAtLeast, clientVersionCore } from '../common/client-version';
import { isUniqueViolation } from '../common/pg-errors';
import { sameSideOfReviewCohort } from '../review-cohort';
import { sameSideAsSql } from './minesweeper.cohort-sql';
import { SubmitMinesweeperDto } from './dto/submit-minesweeper.dto';
import { MinesweeperBan } from './entities/minesweeper-ban.entity';
import { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import { MinesweeperReplay } from './entities/minesweeper-replay.entity';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import { MinesweeperAchievementsService } from './minesweeper.achievements.service';
import type { AchievementLocale } from './minesweeper.achievements.texts';
import {
  allMinesFlagged,
  createAchievementTally,
  observeAchievementMove,
} from './minesweeper.achievements';
import { packMoves, unpackMoves } from './movePacking';
import {
  PROFILE_MIN_MOVES,
  gameFeatures,
  gapsOf,
  histogramCounts,
  ksDistance,
  profileEdges,
  rankAmong,
  shares,
  spreadOf,
  thinned,
  type GameFeatures,
} from './minesweeper.profile';
import {
  cheatVerdict,
  createCheatWatch,
  doubleTapShare,
  gamePace,
  gamePaceFault,
  gapStatsFault,
  gapStatsOf,
  leapFault,
  paceFault,
  rhythmFault,
  sustainedPaceFault,
  travelSlope,
  watchReveal,
} from './cheat';
import { createMoveTally, flagTapShare, tallyMove } from './minesweeper.composition';
import { threeBv } from './minesweeper.figures';
import {
  gapShape,
  implausiblePace,
  medianGapMs,
  travelRho,
  gapTailShare,
  timingsFault,
  witnessedStart,
  type TimedMove,
} from './minesweeper.timings';
import { pointerTells, WARN_TELLS } from './pointer-signals';
import { journalModerationAct } from '../moderation/moderation-journal';
import {
  REJECTION_WINDOW_MS,
  REPEATED_REJECTIONS,
  reviewReasons,
  type ReviewReason,
} from './minesweeper.review';
import {
  CHALLENGE as BOARD_CONFIG,
  LATEST_GENERATOR_VERSION,
  verifySolve,
  type GeneratorVersion,
  type MinesweeperMove,
} from './engine/game';
import { minesweeperAreaRefusal } from '../common/minesweeper-refusal-codes';

/** HTTP 426: Nest's `HttpStatus` has no name for it. */
const UPGRADE_REQUIRED = 426;

/** Challenge board must be cleared in at least this long (blocks 0ms cheats). */
const MIN_DURATION_MS = 8_000;
/** Open challenges expire after this window. */
const CHALLENGE_TTL_MS = 2 * 60 * 60 * 1000;
/** Claimed time may exceed server elapsed by at most this (clock / ms jitter). */
const CLIENT_CLOCK_SKEW_MS = 1_500;
/** Challenges without a score a user may be issued in an hour before it is logged as board shopping. */
const MAX_ISSUED_PER_HOUR = 10;
const ISSUE_WINDOW_MS = 60 * 60 * 1000;
/**
 * The first build whose unstarted boards mean something: it reports a first dig (#4326, `1.8.4`) and
 * names itself on the issue. A build below it (or one that names nothing) is never judged.
 */
const FIRST_BUILD_JUDGED_BY_STARTS = '1.8.4';
/**
 * `stats` counts an `open` challenge issued BEFORE this instant as played: until then every challenge
 * was issued at the first dig (no spare), so an old `open` row WAS a started game. The deploy of the
 * spare challenge, as a fixed date so the history of the stats never moves.
 */
const STATS_STARTED_CUTOFF = '2026-12-01T00:00:00Z';
const LEADERBOARD_LIMIT = 25;
/** How many of a player's latest wins `stats` returns. */
const RECENT_WINS_LIMIT = 20;

/** Statuses a submit may verify: `rejected` and `submitted` are final. */
const SUBMITTABLE: ReadonlyArray<string> = ['open', 'played', 'expired'];

/** Ranked Minesweeper: issue seeds, verify solves by replay, store best times. */
/**
 * The generator a new ranked challenge is issued with, or null when this client cannot be ranked.
 *
 * RANKED IS OPEN ONLY TO A CLIENT THAT CAN MAKE THE LATEST GENERATOR (owner, 2026-11-13). A time is
 * only comparable with another on a board of the same difficulty: letting a build that makes the
 * older, easier boards into the same ranking would hand it faster times for less reasoning. A client
 * that names nothing - every build before versions - is therefore refused, not served the old one.
 * It still plays: the screen falls back to an unranked game.
 */
export function issuedGeneratorVersion(requested: number | undefined): GeneratorVersion | null {
  if (requested === undefined || requested < LATEST_GENERATOR_VERSION) return null;
  return LATEST_GENERATOR_VERSION;
}

/** A submit once the controller has unpacked the log: what the service verifies. */
export type VerifiedSubmit = Omit<SubmitMinesweeperDto, 'packedMoves'>;

@Injectable()
export class MinesweeperService {
  private readonly logger = new Logger(MinesweeperService.name);

  constructor(
    @InjectRepository(MinesweeperChallenge)
    private readonly challenges: Repository<MinesweeperChallenge>,
    @InjectRepository(MinesweeperScore)
    private readonly scores: Repository<MinesweeperScore>,
    @InjectRepository(MinesweeperBan)
    private readonly bans: Repository<MinesweeperBan>,
    @InjectRepository(MinesweeperReplay)
    private readonly replays: Repository<MinesweeperReplay>,
    private readonly achievements: MinesweeperAchievementsService
  ) {}

  /** Whether a global admin has banned this user from the ranked game. */
  async isBanned(userId: string): Promise<boolean> {
    return (await this.bans.count({ where: { userId } })) > 0;
  }

  /** The ranked game is closed to a banned user: no challenge, and no submit of one opened before. */
  private async assertNotBanned(userId: string): Promise<void> {
    if (await this.isBanned(userId)) {
      this.logger.warn(`minesweeper refused: banned user=${userId}`);
      throw new ForbiddenException(minesweeperAreaRefusal('MINESWEEPER_BANNED'));
    }
  }

  /**
   * The client reports the first dig of a challenge: `open` / `expired` become `played` (idempotent;
   * a submit implies it). A CONDITIONAL UPDATE, so it can never overwrite `submitted` or `rejected`
   * whatever raced it.
   */
  async markStarted(userId: string, challengeId: string) {
    const challenge = await this.challenges.findOne({ where: { id: challengeId } });
    // Not found and not yours read the same: a challenge of another account is not confirmed to exist.
    if (!challenge || challenge.userId !== userId) {
      throw new NotFoundException(minesweeperAreaRefusal('MINESWEEPER_CHALLENGE_NOT_FOUND'));
    }
    await this.challenges.query(
      `UPDATE minesweeper_challenges SET status = 'played'
       WHERE id = $1 AND "userId" = $2 AND status IN ('open', 'expired')`,
      [challengeId, userId]
    );
    // WHEN THE SERVER HEARD THE GAME BEGIN: kept the first time only, so a repeated report (a retry, a
    // second device) never moves it later. It is the anchor `witnessedStart` measures a win against.
    await this.challenges.query(
      `UPDATE minesweeper_challenges SET "playedAt" = now()
       WHERE id = $1 AND "userId" = $2 AND "playedAt" IS NULL`,
      [challengeId, userId]
    );
    this.logger.debug(`minesweeper challenge started reported user=${userId} id=${challengeId}`);
    return {
      status:
        challenge.status === 'open' || challenge.status === 'expired' ? 'played' : challenge.status,
    };
  }

  /**
   * BOARD SHOPPING IS VISIBLE, NOT BOUNDED (owner, 2026-11-30: a win is never lost, so no challenge is
   * ever voided or refused for its age): WARN when this user has been issued more than
   * `MAX_ISSUED_PER_HOUR` challenges in the last hour that were NEVER STARTED (`open` / `expired`, no
   * score). An honest client starts every challenge it is issued except the one spare it holds, so a
   * lost game (`played`) never counts: only boards fetched and not played, which is what shopping
   * looks like.
   *
   * ONLY A BUILD THAT REPORTS STARTS CAN BE JUDGED BY THEM (measured on production, 2026-12-02: 373
   * warnings a day from 4 players, one at 239 in an hour, on builds before `1.8.4`). A build before
   * the first-dig report (#4326) plays every game on a fresh challenge it never marks `played`, so an
   * honest player looks exactly like a shopper. Such a build is told apart by what it says of itself:
   * it names its build on the issue (`X-Canari-Client-Version`) only from the build that also reports
   * starts, so an absent or older version is not judged at all. Its rows still sit in the count a
   * judged build reads (no column says who issued a row), which can bring a crossing forward or, when
   * they overshoot, mask it; that is the documented residue, not a clock.
   *
   * ONE WARNING PER EPISODE, DECIDED BY THE TABLE, never a clock or a memory: the line is written by the
   * issue that CROSSES the limit (the count is exactly one above it). The save and the count run in ONE
   * transaction serialised per user (`pg_advisory_xact_lock`), so two concurrent issues cannot both read
   * the count after both saved: exactly one sees `MAX_ISSUED_PER_HOUR + 1`. Fifty more unstarted boards
   * add nothing, and an episode that ends (the player starts boards again) and begins anew crosses it
   * again. The hour is a window for a signal, not a timer anything depends on.
   */
  private async saveIssued(
    row: MinesweeperChallenge,
    userId: string,
    now: Date,
    clientVersion: string | undefined
  ): Promise<void> {
    if (clientVersionAtLeast(clientVersion, FIRST_BUILD_JUDGED_BY_STARTS) !== true) {
      await this.challenges.save(row);
      return;
    }
    const since = new Date(now.getTime() - ISSUE_WINDOW_MS);
    const issued = await this.challenges.manager.transaction(async (em) => {
      await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`minesweeper-issue:${userId}`]);
      await em.save(MinesweeperChallenge, row);
      const rows = (await em.query(
        `SELECT COUNT(*)::int AS n FROM minesweeper_challenges c
         WHERE c."userId" = $1 AND c."startedAt" > $2 AND c.status IN ('open', 'expired')
           AND NOT EXISTS (SELECT 1 FROM minesweeper_scores s WHERE s."challengeId" = c.id)`,
        [userId, since]
      )) as Array<{ n: number | string }>;
      return Number(rows[0]?.n ?? 0);
    });
    if (issued === MAX_ISSUED_PER_HOUR + 1) {
      this.logger.warn(
        `minesweeper many unstarted challenges issued user=${userId} last_hour=${issued} build=${clientVersionCore(clientVersion)}`
      );
    }
  }

  /**
   * Issues a ranked challenge, never voiding an earlier one (a held spare of another device must stay
   * playable). `startedAt` is the ISSUE time: a client may hold the challenge before playing it. A
   * client that cannot make the latest generator is refused (`426`, `generator_update_required`).
   */
  async startChallenge(userId: string, maxGeneratorVersion?: number, clientVersion?: string) {
    await this.assertNotBanned(userId);
    // Before anything is expired: a refused client keeps the challenge it already holds.
    const generatorVersion = issuedGeneratorVersion(maxGeneratorVersion);
    if (generatorVersion === null) {
      this.logger.warn(
        `minesweeper refused: generator_update_required user=${userId} requested=${maxGeneratorVersion ?? 'none'} latest=${LATEST_GENERATOR_VERSION}`
      );
      throw new HttpException(
        {
          statusCode: UPGRADE_REQUIRED,
          code: 'generator_update_required',
          message: 'This app version cannot play ranked Minesweeper: update it',
          latestGeneratorVersion: LATEST_GENERATOR_VERSION,
        },
        UPGRADE_REQUIRED
      );
    }
    const now = new Date();

    const seed = randomBytes(16).toString('hex');
    const row = this.challenges.create({
      userId,
      seed,
      generatorVersion,
      width: BOARD_CONFIG.width,
      height: BOARD_CONFIG.height,
      mineCount: BOARD_CONFIG.mineCount,
      startedAt: now,
      expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS),
      status: 'open',
    });
    await this.saveIssued(row, userId, now, clientVersion);
    this.logger.log(
      `minesweeper challenge started user=${userId} id=${row.id} generator=${generatorVersion}`
    );

    return {
      challengeId: row.id,
      seed: row.seed,
      generatorVersion: row.generatorVersion,
      config: {
        width: row.width,
        height: row.height,
        mineCount: row.mineCount,
      },
      startedAt: row.startedAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      serverNow: now.toISOString(),
    };
  }

  /**
   * Stores a challenge as rejected and says so when this account keeps being refused. A forger tuning a
   * script against the thresholds is refused again and again, and each refusal is otherwise one line among
   * thousands: the third inside a day is a line of its own, which a moderator can search for.
   */
  private async rejectChallenge(challenge: MinesweeperChallenge, userId: string): Promise<void> {
    challenge.status = 'rejected';
    await this.challenges.save(challenge);
    const since = new Date(Date.now() - REJECTION_WINDOW_MS);
    const counts = await this.rejectionsSince([userId], since);
    const refused = counts.get(userId) ?? 0;
    if (refused >= REPEATED_REJECTIONS) {
      this.logger.warn(
        `minesweeper repeated rejections user=${userId} refused_last_24h=${refused}`
      );
    }
  }

  /** Refused challenges per account since `since`: an issue time, as the challenge keeps no other. */
  private async rejectionsSince(userIds: string[], since: Date): Promise<Map<string, number>> {
    const rows = (await this.challenges.query(
      `SELECT "userId", COUNT(*)::int AS n FROM minesweeper_challenges
       WHERE "userId" = ANY($1) AND status = 'rejected' AND "startedAt" > $2
       GROUP BY "userId"`,
      [userIds, since]
    )) as Array<{ userId?: string; n?: number | string }>;
    const out = new Map<string, number>();
    for (const r of rows) if (r?.userId) out.set(r.userId, Number(r.n ?? 0));
    return out;
  }

  /**
   * Verifies a claimed clear: regenerates the board from the challenge seed, replays the moves, checks
   * the timings, and records the CLAIMED duration when valid.
   *
   * A WIN IS NEVER LOST TO A CLOCK (owner, 2026-11-30: ranked Minesweeper is playable offline). The
   * server's elapsed time is no evidence of how long a game took - the challenge may be a spare
   * issued in advance, and the win may arrive hours later - so the scored time is the claimed one, and
   * the checks that still mean something remain: the replay, the timings, the minimum, and a claim
   * never longer than the time since issue. A challenge is submittable while `open` or `expired`
   * (a label a later start or the clock gives it: it refuses nothing); only `rejected` and
   * `submitted` are final.
   */
  async submit(userId: string, challengeId: string, dto: VerifiedSubmit) {
    await this.assertNotBanned(userId);
    const challenge = await this.challenges.findOne({ where: { id: challengeId } });
    if (!challenge)
      throw new NotFoundException(minesweeperAreaRefusal('MINESWEEPER_CHALLENGE_NOT_FOUND'));
    if (challenge.userId !== userId)
      throw new ForbiddenException(minesweeperAreaRefusal('MINESWEEPER_CHALLENGE_NOT_YOURS'));
    if (challenge.status === 'submitted') {
      // A RETRY OF A SUBMIT WHOSE ANSWER WAS LOST: the first one landed, so the client's durable copy
      // is still waiting for an answer. It gets the stored score back, in the same shape, and
      // converges. Only the owner reaches this line (checked above). A `submitted` challenge with NO
      // score (written by a build that marked it before storing the score) is verified like an open
      // one: the win is not lost to a half-written state.
      const replayed = await this.answerResubmit(userId, challenge, dto);
      if (replayed) return replayed;
      this.logger.warn(
        `minesweeper submitted challenge holds no score, verifying again user=${userId} id=${challengeId}`
      );
    } else if (!SUBMITTABLE.includes(challenge.status)) {
      throw new BadRequestException(
        minesweeperAreaRefusal('MINESWEEPER_CHALLENGE_NOT_OPEN', `Challenge is ${challenge.status}`)
      );
    }

    const now = new Date();
    const serverDurationMs = now.getTime() - challenge.startedAt.getTime();
    if (dto.claimedDurationMs < MIN_DURATION_MS) {
      await this.rejectChallenge(challenge, userId);
      this.logger.warn(
        `minesweeper reject too_fast user=${userId} id=${challengeId} claimed=${dto.claimedDurationMs}`
      );
      throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_SOLVE_TOO_FAST'));
    }

    // Reject claims that beat the server clock by more than tiny skew (impossible play).
    if (dto.claimedDurationMs > serverDurationMs + CLIENT_CLOCK_SKEW_MS) {
      await this.rejectChallenge(challenge, userId);
      throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_DURATION_EXCEEDS_ELAPSED'));
    }

    // The timestamps must describe ONE game of the length claimed. Checked before the replay: it is the
    // cheaper test, and a log that fails it is no record of a game whatever the board says.
    const fault = timingsFault(dto.moves, dto.claimedDurationMs);
    if (fault !== null) {
      await this.rejectChallenge(challenge, userId);
      this.logger.warn(
        `minesweeper reject ${fault} user=${userId} id=${challengeId} claimed=${dto.claimedDurationMs} last=${dto.moves[dto.moves.length - 1]?.t ?? 'none'}`
      );
      throw new BadRequestException(
        minesweeperAreaRefusal(
          'MINESWEEPER_MOVE_TIMINGS_MISMATCH',
          `Move timings do not match the game: ${fault}`
        )
      );
    }

    // A pace, hops between distant regions, or a rhythm no hand makes, that no hand holds (`cheat.ts`, owner 2026-12-02): a loop opening
    // the board from the console. Checked before the replay, which is the expensive part, and refused
    // whatever the board says.
    const rhythm = rhythmFault(dto.moves);
    const times = dto.moves.map((m) => m.t);
    // Read from a copy the server built, an array by construction: the loop over it is bounded by what
    // `map` produced, never by a `length` the request could name (CodeQL js/loop-bound-injection).
    const pairs = gapStatsOf(dto.moves.map((m) => ({ x: m.x, y: m.y, t: m.t })));
    const pairFault = gapStatsFault(pairs);
    const handFault = paceFault(times)
      ? 'impossible_pace'
      : sustainedPaceFault(times)
        ? 'impossible_sustained_pace'
        : leapFault(dto.moves)
          ? 'impossible_leaps'
          : gamePaceFault(times)
            ? 'impossible_game_pace'
            : rhythm
              ? `impossible_${rhythm}`
              : pairFault
                ? `impossible_${pairFault}`
                : null;
    const pace = gamePace(times);
    if (handFault) {
      await this.rejectChallenge(challenge, userId);
      // The numbers a reader needs to judge a refusal, the thin-margin slope above all (owner, 2026-12-11).
      const share = doubleTapShare(pairs);
      const line = travelSlope(pairs);
      this.logger.warn(
        `minesweeper reject ${handFault} user=${userId} id=${challengeId} moves=${dto.moves.length} claimed=${dto.claimedDurationMs} pace=${pace === null ? 'none' : pace.toFixed(2)} double_taps=${pairs.doubleTaps}/${pairs.gaps} share=${share === null ? 'none' : share.toFixed(4)} slope=${line === null ? 'none' : line.slope.toFixed(1)} intercept=${line === null ? 'none' : line.intercept.toFixed(1)}`
      );
      throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_SOLVE_IMPLAUSIBLE'));
    }

    const moves: MinesweeperMove[] = dto.moves.map((m) => ({
      type: m.type,
      x: m.x,
      y: m.y,
    }));

    // A version this server does not know cannot be replayed, and replaying it with another would
    // judge an honest solve on a board the player never saw.
    if (
      !Number.isInteger(challenge.generatorVersion) ||
      challenge.generatorVersion < 1 ||
      challenge.generatorVersion > LATEST_GENERATOR_VERSION
    ) {
      // NOT stored as rejected: a server rolled back past a generator would otherwise turn every honest
      // in-flight solve into a permanent loss, and the roll-forward could not retry it.
      this.logger.error(
        `minesweeper refuse unknown_generator user=${userId} id=${challengeId} generator=${challenge.generatorVersion}`
      );
      // 503, retryable: the client keeps its entry until a build that knows this generator answers.
      throw new ServiceUnavailableException(
        minesweeperAreaRefusal('MINESWEEPER_GENERATOR_UNKNOWN')
      );
    }

    const watch = createCheatWatch();
    const tally = createMoveTally();
    const achievementTally = createAchievementTally();
    const facts = { bbbv: null as number | null };
    const result = verifySolve(
      challenge.seed,
      moves,
      {
        width: challenge.width,
        height: challenge.height,
        mineCount: challenge.mineCount,
      },
      challenge.generatorVersion as GeneratorVersion,
      // Each reveal is judged on the board as the player saw it: a guess that survives adds its odds (a chord's
      // opened cells included), and every move is tallied for what a hand does besides opening cells.
      (board, move) => {
        // The board is whole once the first move has placed the mines: measured on the board the second move sees.
        if (facts.bbbv === null && board.minesPlaced) facts.bbbv = threeBv(board);
        tallyMove(tally, board, move);
        observeAchievementMove(achievementTally, board, move);
        if (move.type === 'reveal') watchReveal(watch, board, move.y * board.width + move.x);
      }
    );

    if (result.generation?.fellBack) {
      // Generator 2 found no layout its solver can clear, so this board may have needed a guess: it is
      // accepted, and this line is the only way to learn how often (the client logs it too).
      this.logger.warn(
        `minesweeper generation fell back user=${userId} id=${challengeId} generator=${challenge.generatorVersion} score=${result.generation.score}`
      );
    }

    if (!result.ok) {
      await this.rejectChallenge(challenge, userId);
      this.logger.warn(
        `minesweeper reject replay user=${userId} id=${challengeId} reason=${result.reason}`
      );
      throw new BadRequestException(
        minesweeperAreaRefusal(
          'MINESWEEPER_SOLVE_REJECTED',
          `Solve verification failed: ${result.reason ?? 'invalid'}`
        )
      );
    }

    // A win that survived more guesses than luck allows (`cheat.ts`): one chance in a million of an honest game.
    if (cheatVerdict(watch) === 'odds') {
      await this.rejectChallenge(challenge, userId);
      this.logger.warn(
        `minesweeper reject cheat_odds user=${userId} id=${challengeId} guesses=${watch.guesses} odds=${Math.exp(watch.logOdds).toExponential(2)}`
      );
      throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_SOLVE_IMPLAUSIBLE'));
    }

    const durationMs = dto.claimedDurationMs;
    const gapMs = serverDurationMs - durationMs;
    const witnessed = witnessedStart(challenge.playedAt ?? null, now, durationMs);
    if (now.getTime() > challenge.expiresAt.getTime()) {
      // Accepted, and visible: a win delivered after the challenge's window. Real age only - never
      // the `expired` label, which a later start gives to every normal game's challenge.
      this.logger.warn(
        `minesweeper late submit accepted user=${userId} id=${challengeId} gap=${gapMs}ms`
      );
    }
    await this.warnImplausiblePace(userId, challengeId, dto.moves, durationMs);

    // Snapshot standing before insert so we can report ranks gained.
    const previousBest = await this.getPersonalBest(userId);
    const previousRank = previousBest
      ? await this.rankForDurationMs(previousBest.durationMs)
      : null;

    challenge.status = 'submitted';
    const score = this.scores.create({
      challengeId: challenge.id,
      userId,
      durationMs,
      moveCount: moves.length,
      verifiedAt: now,
      witnessed,
      honestOdds: Math.exp(watch.logOdds),
      domTampered: dto.domTampered ?? null,
      travelRho: travelRho(dto.moves),
      gapTail: gapTailShare(dto.moves),
      gamePace: pace,
      medianGapMs: medianGapMs(dto.moves),
      gapShape: gapShape(dto.moves),
      flagTapShare: flagTapShare(tally),
      pointerType: dto.pointerType ?? null,
      deviceClass: dto.deviceClass ?? null,
      guessCount: watch.guesses,
      flagActions: achievementTally.flagActions,
      flagsPlaced: achievementTally.flagsPlaced,
      wastedMoves: achievementTally.wastedMoves,
      wrongFlags: achievementTally.wrongFlags,
      allMinesFlagged: allMinesFlagged(achievementTally),
      hasEight: achievementTally.hasEight,
      // 0 = unmeasurable (a one-move log); NULL stays "not read yet" for the drain.
      bbbv: facts.bbbv ?? 0,
    });
    // ONE TRANSACTION: the status and the score land together or not at all, so a failed save leaves
    // the challenge submittable for the retry instead of `submitted` with no score.
    try {
      await this.challenges.manager.transaction(async (em) => {
        await em.save(MinesweeperChallenge, challenge);
        await em.save(MinesweeperScore, score);
        // A summary of this challenge (a device that left the game while another won it) would count the game twice
        // in the player's own totals: the win replaces it, decided by the row, in the same transaction.
        await em.query(`DELETE FROM minesweeper_loss_summaries WHERE "challengeId" = $1`, [
          challenge.id,
        ]);
      });
    } catch (err) {
      // Two devices racing the same win: the unique index on `challengeId` let one in. The loser
      // gets the stored score - an idempotent answer, never a 500.
      if (isUniqueViolation(err)) {
        const stored = await this.answerResubmit(userId, challenge, dto);
        if (stored) return stored;
      }
      throw err;
    }
    await this.keepReplay(score.id, dto.moves);
    // Announced on the end-of-game screen only (owner, 2026-12-15); never fails the win.
    const achievements = await this.achievements.judgeNewWin(userId, score.id);
    const pointerTellList = pointerTells(dto.pointerSignals);
    if (pointerTellList.length > 0) {
      const line = `minesweeper pointer tells user=${userId} id=${challengeId} tells=${pointerTellList.join(',')} signals=${JSON.stringify(dto.pointerSignals)}`;
      // Observe-only: it never changes the verdict, a moderator reads it (`pointer-signals.ts`).
      if (pointerTellList.length >= WARN_TELLS) this.logger.warn(line);
      else this.logger.log(line);
    }
    this.logger.log(
      `minesweeper score ok user=${userId} id=${challengeId} scored=${durationMs} server=${serverDurationMs} claimed=${dto.claimedDurationMs} gap=${gapMs}ms moves=${moves.length} witnessed=${witnessed} pointer=${dto.pointerType ?? 'none'} device=${dto.deviceClass ?? 'none'} pointer_tells=${pointerTellList.length}`
    );

    const personalBestMs = previousBest
      ? Math.min(previousBest.durationMs, durationMs)
      : durationMs;
    const isPersonalBest = !previousBest || durationMs < previousBest.durationMs;
    const rank = await this.rankForDurationMs(personalBestMs);
    const ranksGained = previousRank != null && rank < previousRank ? previousRank - rank : 0;

    return {
      accepted: true,
      durationMs,
      serverDurationMs,
      moveCount: moves.length,
      personalBestMs,
      isPersonalBest,
      rank,
      previousRank,
      ranksGained,
      achievements,
    };
  }

  /**
   * WARN, never refuse, when a verified win's pace looks inhuman (`implausiblePace`): with the server
   * clock no longer bounding a game, this line is how a moderator sees what that costs.
   */
  private async warnImplausiblePace(
    userId: string,
    challengeId: string,
    moves: ReadonlyArray<TimedMove>,
    durationMs: number
  ): Promise<void> {
    const record = await this.scores.findOne({ where: {}, order: { durationMs: 'ASC' } });
    const reasons = implausiblePace(moves, durationMs, record?.durationMs ?? null);
    if (reasons.length === 0) return;
    this.logger.warn(
      `minesweeper implausible pace user=${userId} id=${challengeId} duration=${durationMs} reasons=${reasons.join(',')}`
    );
  }

  /**
   * The answer to a second submit of a challenge already `submitted`: the score stored for it, in the
   * shape of the first answer. `null` when no score is kept (an admin removed it): the caller then
   * refuses as before. Nothing is recomputed from the new request - the log is not replayed again -
   * and the standing is today's (`previousRank` null, `ranksGained` 0: a retry gains nothing).
   */
  private async answerResubmit(
    userId: string,
    challenge: MinesweeperChallenge,
    dto: VerifiedSubmit
  ) {
    const score = await this.scores.findOne({ where: { challengeId: challenge.id, userId } });
    if (!score) return null;
    // The log is never compared move by move, but a different claimed length is not a retry of the
    // same game: it is said, and the stored score is still the answer.
    const differs =
      dto.claimedDurationMs === score.durationMs
        ? ''
        : ` DIFFERENT claimed=${dto.claimedDurationMs} stored=${score.durationMs}`;
    this.logger.warn(
      `minesweeper resubmit of a submitted challenge user=${userId} id=${challenge.id} - answered with the stored score${differs}`
    );
    const best = (await this.getPersonalBest(userId)) ?? score;
    return {
      accepted: true,
      durationMs: score.durationMs,
      moveCount: score.moveCount,
      personalBestMs: best.durationMs,
      isPersonalBest: best.id === score.id,
      rank: await this.rankForDurationMs(best.durationMs),
      previousRank: null,
      ranksGained: 0,
      // A retry whose answer was lost also heals an award the first call could not make.
      achievements: await this.achievements.judgeNewWin(userId, score.id),
    };
  }

  /**
   * The timed log of a stored replay. A packed one is unpacked; a row an older image wrote between migration
   * 204 and this build has only the jsonb log, which is returned as it is and logged, because it means an old
   * image was still writing.
   */
  private replayMoves(replay: MinesweeperReplay): TimedMove[] {
    if (replay.packedMoves) {
      const moves = unpackMoves(replay.packedMoves);
      if (moves) return moves;
      this.logger.error(
        `minesweeper replay unreadable score=${replay.scoreId}: packedMoves does not unpack`
      );
      throw new InternalServerErrorException(
        minesweeperAreaRefusal('MINESWEEPER_REPLAY_UNREADABLE')
      );
    }
    this.logger.warn(`minesweeper replay read from the pre-204 jsonb log score=${replay.scoreId}`);
    return replay.moves ?? [];
  }

  /**
   * Keeps the timed log of a verified win for a moderator's replay. The win is already recorded, so a
   * failure here must not turn an honest solve into an error for the player: it is logged loudly (a
   * score with no replay cannot be checked) and the submit goes on.
   */
  private async keepReplay(scoreId: string, moves: ReadonlyArray<TimedMove>): Promise<void> {
    try {
      await this.replays.save(
        this.replays.create({
          scoreId,
          packedMoves: packMoves(moves),
          moves: null,
        })
      );
    } catch (err) {
      this.logger.error(`minesweeper replay not stored score=${scoreId}: ${String(err)}`);
    }
  }

  /**
   * One page of verified clears (best time per user), `offset` places down, plus the `total` number
   * of ranked players so a client knows when the last page is reached. Display names from the
   * shared `users` table.
   *
   * `promo` narrows the board to one entry year (owner, 2026-11-10: a ranking per promo). The promo
   * is `users.promo` - the cursus' entry year, the one column populated in production - so only an
   * account WITH a cursus can appear in a promo ranking; ranks are then counted inside that promo.
   */
  async leaderboard(
    limit = LEADERBOARD_LIMIT,
    viewerId?: string,
    offset = 0,
    promo?: number,
    isAdmin = false
  ) {
    const capped = Math.min(Math.max(limit, 1), 50);
    const start = Math.max(Math.trunc(offset) || 0, 0);
    const rows: Array<{
      scoreId: string;
      userId: string;
      durationMs: number;
      moveCount: number;
      verifiedAt: Date;
      witnessed: boolean | null;
      honestOdds: number | null;
      domTampered: boolean | null;
      travelRho: number | null;
      gapTail: number | null;
      gamePace: number | null;
      medianGapMs: number | null;
      gapShape: number | null;
      flagTapShare: number | null;
    }> = await this.scores.query(
      `
      SELECT DISTINCT ON (s."userId")
        s.id AS "scoreId",
        s."userId" AS "userId",
        s."durationMs" AS "durationMs",
        s."moveCount" AS "moveCount",
        s."verifiedAt" AS "verifiedAt",
        s.witnessed AS witnessed,
        s."honestOdds" AS "honestOdds",
        s."domTampered" AS "domTampered",
        s."travelRho" AS "travelRho",
        s."gapTail" AS "gapTail",
        s."gamePace" AS "gamePace",
        s."medianGapMs" AS "medianGapMs",
        s."gapShape" AS "gapShape",
        s."flagTapShare" AS "flagTapShare"
      FROM minesweeper_scores s
      WHERE NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = s."userId")
        AND ${sameSideAsSql(viewerId, 's."userId"')}
        ${promo === undefined ? '' : 'AND EXISTS (SELECT 1 FROM users pu WHERE pu.id = s."userId" AND pu.promo = $1)'}
      ORDER BY s."userId", s."durationMs" ASC, s."verifiedAt" ASC
      `,
      promo === undefined ? [] : [promo]
    );

    rows.sort(
      (a, b) => a.durationMs - b.durationMs || a.verifiedAt.getTime() - b.verifiedAt.getTime()
    );
    const top = rows.slice(start, start + capped);
    const userIds = top.map((r) => r.userId);
    const nameById = new Map<string, string>();
    if (userIds.length > 0) {
      const users: Array<{ id: string; displayName: string | null }> = await this.scores.query(
        `SELECT id, "displayName" FROM users WHERE id = ANY($1)`,
        [userIds]
      );
      for (const u of users) {
        nameById.set(u.id, u.displayName?.trim() || u.id);
      }
    }

    // WHAT A MODERATOR IS ASKED TO READ (`minesweeper.review.ts`): only a global admin is told, and only
    // for the top places, so the refusals are counted for the players of this page only when asked.
    const refused =
      isAdmin && userIds.length > 0
        ? await this.rejectionsSince(userIds, new Date(Date.now() - REJECTION_WINDOW_MS))
        : new Map<string, number>();
    const reviewOf = (r: (typeof top)[number], rank: number): ReviewReason[] =>
      reviewReasons({
        rank,
        witnessed: r.witnessed ?? null,
        honestOdds: r.honestOdds ?? null,
        domTampered: r.domTampered ?? null,
        travelRho: r.travelRho ?? null,
        gapTail: r.gapTail ?? null,
        gamePace: r.gamePace ?? null,
        medianGapMs: r.medianGapMs ?? null,
        gapShape: r.gapShape ?? null,
        flagTapShare: r.flagTapShare ?? null,
        rejections: refused.get(r.userId) ?? 0,
      });

    return {
      total: rows.length,
      entries: top.map((r, i) => ({
        rank: start + i + 1,
        // The row to remove: a global admin's "remove this score" names it (`removeScore`).
        scoreId: r.scoreId,
        userId: r.userId,
        displayName: nameById.get(r.userId) ?? r.userId,
        durationMs: r.durationMs,
        moveCount: r.moveCount,
        verifiedAt: new Date(r.verifiedAt).toISOString(),
        ...(isAdmin ? { review: reviewOf(r, start + i + 1) } : {}),
      })),
    };
  }

  /**
   * The promos that have a ranking: each entry year with its number of ranked players (newest
   * first), and `mine`, the caller's own promo (null without a cursus) so the page opens on it.
   * Banned players and the other side of the review cohort are left out, as on the board itself.
   */
  async promos(viewerId: string) {
    const rows: Array<{ promo: number | string; players: number | string }> =
      await this.scores.query(
        `
      SELECT u.promo AS promo, COUNT(DISTINCT s."userId")::int AS players
      FROM minesweeper_scores s
      JOIN users u ON u.id = s."userId"
      WHERE u.promo IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = s."userId")
        AND ${sameSideAsSql(viewerId, 's."userId"')}
      GROUP BY u.promo
      ORDER BY u.promo DESC
      `
      );
    const own: Array<{ promo: number | string | null }> = await this.scores.query(
      `SELECT promo FROM users WHERE id = $1 LIMIT 1`,
      [viewerId]
    );
    const mine = own[0]?.promo == null ? null : Number(own[0].promo);
    this.logger.log(`minesweeper promos listed user=${viewerId} count=${rows.length}`);
    return {
      promos: rows.map((r) => ({ promo: Number(r.promo), players: Number(r.players) })),
      mine,
    };
  }

  async getPersonalBest(userId: string): Promise<MinesweeperScore | null> {
    return this.scores.findOne({
      where: { userId },
      order: { durationMs: 'ASC', verifiedAt: 'ASC' },
    });
  }

  /**
   * Rank among distinct players: 1 + count of users with a strictly better (lower) PB.
   * Equal times share the same rank band (tied players all get the same number).
   */
  async rankForDurationMs(durationMs: number, playerId?: string): Promise<number> {
    const rows: Array<{ cnt: string | number }> = await this.scores.query(
      `
      WITH bests AS (
        SELECT MIN(s."durationMs") AS best
        FROM minesweeper_scores s
        WHERE NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = s."userId")
          AND ${sameSideAsSql(playerId, 's."userId"')}
        GROUP BY s."userId"
      )
      SELECT COUNT(*)::int AS cnt FROM bests WHERE best < $1
      `,
      [durationMs]
    );
    return Number(rows[0]?.cnt ?? 0) + 1;
  }

  /**
   * Standing for a user who has at least one verified score; null otherwise - and null to a viewer
   * on the other side of the review cohort's boundary (`review-cohort.ts`), as for a non-player.
   * The rank is among the players on the user's own side.
   */
  async userStanding(userId: string, viewerId?: string) {
    if (viewerId !== undefined && !sameSideOfReviewCohort(viewerId, userId)) return null;
    // A banned player has no standing: a profile badge must not show a rank they were removed from.
    if (await this.isBanned(userId)) return null;
    const best = await this.getPersonalBest(userId);
    if (!best) return null;
    const rank = await this.rankForDurationMs(best.durationMs, userId);
    return {
      personalBestMs: best.durationMs,
      moveCount: best.moveCount,
      verifiedAt: best.verifiedAt.toISOString(),
      rank,
    };
  }

  /**
   * The ranked challenges of an account that were STARTED, as `stats` counts them: `played`, `submitted`, `rejected`,
   * the legacy `expired`, and an `open` row issued before `STATS_STARTED_CUTOFF` - never an unplayed spare.
   */
  private async startedChallenges(userId: string): Promise<number> {
    const rows = (await this.challenges.query(
      `SELECT COUNT(*)::int AS played FROM minesweeper_challenges
       WHERE "userId" = $1
         AND (status IN ('played', 'submitted', 'rejected', 'expired')
              OR (status = 'open' AND "startedAt" < $2))`,
      [userId, STATS_STARTED_CUTOFF]
    )) as Array<{ played: number | string }>;
    return Number(rows[0]?.played ?? 0);
  }

  /**
   * The outcome of every STARTED ranked game of an account, oldest first, true for a win: what a streak is read from.
   * The same started set as `startedChallenges` (an unplayed spare is no game). Only the booleans leave the database, so
   * the streaks never carry a lost game's content, and a long history costs one narrow read.
   */
  async startedOutcomes(userId: string): Promise<boolean[]> {
    this.logger.debug(`minesweeper started outcomes user=${userId}`);
    const rows = (await this.challenges.query(
      `SELECT (status = 'submitted') AS won FROM minesweeper_challenges
       WHERE "userId" = $1
         AND (status IN ('played', 'submitted', 'rejected', 'expired')
              OR (status = 'open' AND "startedAt" < $2))
       ORDER BY "startedAt" ASC, id ASC`,
      [userId, STATS_STARTED_CUTOFF]
    )) as Array<{ won: boolean }>;
    return rows.map((r) => r.won === true);
  }

  /**
   * The caller's own ranked record. Only RANKED games are known to the server: a casual game never
   * opens a challenge, so "played" is the challenges ACTUALLY STARTED (`played`, `submitted`,
   * `rejected`, the legacy `expired`, and the `open` rows issued before `STATS_STARTED_CUTOFF`, which
   * were started games: the history does not move) - never an unplayed spare - and "won" their stored scores; the difference is every ranked
   * game that was lost, abandoned or rejected.
   */
  async stats(userId: string) {
    const [startedCount, record] = await Promise.all([
      this.startedChallenges(userId),
      this.rankedRecord(userId),
    ]);
    const won = record.won;
    // A score always has its challenge, but never trust that for a ratio: won cannot exceed played.
    const played = Math.max(startedCount, won);
    return {
      played,
      lost: played - won,
      ...record,
    };
  }

  /**
   * What a player ACHIEVED, and nothing about what they lost: their wins, best time, ranks, first win and latest wins.
   * The part of `stats` that other members may see (the player profile); `stats` adds the games played, lost and the
   * rate, which only the player is shown.
   */
  async rankedRecord(userId: string) {
    const [aggregateRows, recent, standing, firstMs, bestRank, promoStanding] = await Promise.all([
      this.scores.query(
        `
        SELECT COUNT(*)::int AS won,
               MIN("durationMs")::int AS best
        FROM minesweeper_scores
        WHERE "userId" = $1
        `,
        [userId]
      ) as Promise<Array<{ won: number | string; best: number | null }>>,
      this.scores.query(
        `
        SELECT id AS "scoreId", "durationMs", "moveCount", "verifiedAt"
        FROM minesweeper_scores
        WHERE "userId" = $1
        ORDER BY "verifiedAt" DESC
        LIMIT ${RECENT_WINS_LIMIT}
        `,
        [userId]
      ) as Promise<
        Array<{ scoreId: string; durationMs: number; moveCount: number; verifiedAt: Date }>
      >,
      this.me(userId),
      this.firstWinMs(userId),
      this.bestRankEver(userId),
      this.promoRankOf(userId),
    ]);

    const won = Number(aggregateRows[0]?.won ?? 0);
    const aggregate = aggregateRows[0];
    return {
      won,
      bestMs: won > 0 ? (aggregate?.best ?? null) : null,
      rank: standing.rank,
      firstMs,
      bestRank,
      promo: promoStanding?.promo ?? null,
      promoRank: promoStanding?.rank ?? null,
      recent: recent.map((r) => ({
        scoreId: r.scoreId,
        durationMs: r.durationMs,
        moveCount: r.moveCount,
        verifiedAt: new Date(r.verifiedAt).toISOString(),
      })),
    };
  }

  /**
   * The player's rank among the ranked players of THEIR promo (`users.promo`, as the per-promo board counts it: banned
   * players out, same side of the review cohort, each player's best time), for the stats screen's promo tile. Null
   * without a best time or without a promo (an account with no cursus is in no promo ranking).
   */
  private async promoRankOf(userId: string): Promise<{ promo: number; rank: number } | null> {
    this.logger.debug(`minesweeper promo rank user=${userId}`);
    const rows = (await this.scores.query(
      `
      /* stats:promorank */
      SELECT u.promo AS promo,
             1 + (
               SELECT COUNT(*)::int FROM (
                 SELECT MIN(s."durationMs") AS best
                 FROM minesweeper_scores s
                 JOIN users pu ON pu.id = s."userId"
                 WHERE pu.promo = u.promo
                   AND NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = s."userId")
                   AND ${sameSideAsSql(userId, 's."userId"')}
                 GROUP BY s."userId"
               ) bests WHERE bests.best < (SELECT MIN("durationMs") FROM minesweeper_scores WHERE "userId" = $1)
             ) AS rank
      FROM users u
      WHERE u.id = $1 AND u.promo IS NOT NULL
        AND EXISTS (SELECT 1 FROM minesweeper_scores WHERE "userId" = $1)
      `,
      [userId]
    )) as Array<{ promo: number | string; rank: number | string }>;
    if (rows.length === 0) return null;
    return { promo: Number(rows[0].promo), rank: Number(rows[0].rank) };
  }

  /** The duration of the player's FIRST ranked win (the stats screen's "gain since your start"), or null. */
  private async firstWinMs(userId: string): Promise<number | null> {
    const rows = (await this.scores.query(
      `SELECT "durationMs" FROM minesweeper_scores WHERE "userId" = $1 ORDER BY "verifiedAt" ASC LIMIT 1 /* stats:first */`,
      [userId]
    )) as Array<{ durationMs: number }>;
    return rows[0]?.durationMs ?? null;
  }

  /**
   * The best overall rank the player ever held: for each win that set a personal best, the rank that time would have
   * had among the best times of the others AT THAT MOMENT (later removals are not replayed). Null without a win.
   * Same side of the review cohort and no banned player, as `rankForDurationMs`.
   */
  private async bestRankEver(userId: string): Promise<number | null> {
    this.logger.debug(`minesweeper best rank ever user=${userId}`);
    const rows = (await this.scores.query(
      `
      /* stats:bestrank */
      SELECT MIN(r.rank)::int AS best
      FROM (
        SELECT s."durationMs", s."verifiedAt"
        FROM minesweeper_scores s
        WHERE s."userId" = $1
          AND s."durationMs" = (
            SELECT MIN(p."durationMs") FROM minesweeper_scores p
            WHERE p."userId" = $1 AND p."verifiedAt" <= s."verifiedAt")
      ) imp
      CROSS JOIN LATERAL (
        SELECT 1 + COUNT(*) AS rank FROM (
          SELECT MIN(o."durationMs") AS best
          FROM minesweeper_scores o
          WHERE o."userId" <> $1
            AND o."verifiedAt" <= imp."verifiedAt"
            AND NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = o."userId")
            AND ${sameSideAsSql(userId, 'o."userId"')}
          GROUP BY o."userId"
        ) bests WHERE bests.best < imp."durationMs"
      ) r
      `,
      [userId]
    )) as Array<{ best: number | null }>;
    return rows[0]?.best ?? null;
  }

  /** The caller's own achievements: earned ones, and the count of locked secrets. */
  ownAchievements(userId: string, locale?: AchievementLocale) {
    return this.achievements.view(userId, undefined, locale, true);
  }

  /**
   * An achievement the phone declares (a lost game's cause, the tutorial...): see
   * `MinesweeperAchievementsService.declare`. A banned player cannot earn one.
   */
  async declareAchievement(userId: string, id: string, challengeId?: string) {
    await this.assertNotBanned(userId);
    const unlocked = await this.achievements.declare(userId, id, challengeId);
    return { achievements: unlocked };
  }

  /** A player's achievements as a viewer sees them (hidden for a banned player or across the review cohort). */
  userAchievements(userId: string, viewerId: string, locale?: AchievementLocale) {
    return this.achievements.view(userId, viewerId, locale);
  }

  async me(userId: string) {
    const standing = await this.userStanding(userId);
    if (!standing) {
      return { personalBestMs: null as number | null, rank: null as number | null };
    }
    return standing;
  }

  // ---------------------------------------------------------------------------------------------
  // Moderation (global admins; the controller holds the guard)
  // ---------------------------------------------------------------------------------------------

  /**
   * Removes ONE verified score - a cheat the replay let through, an offensive name's time.
   * The player keeps their other scores, so their next best (if any) takes the place of this one.
   */
  async removeScore(scoreId: string, adminId: string) {
    const score = await this.scores.findOne({ where: { id: scoreId } });
    if (!score) throw new NotFoundException(minesweeperAreaRefusal('MINESWEEPER_SCORE_NOT_FOUND'));
    // The platform admin's act, journaled in the delete's transaction (decision 13).
    await this.scores.manager.transaction(async (m) => {
      await journalModerationAct(m, {
        act: 'game_score_removed',
        capacity: 'platform',
        actorId: adminId,
        target: { kind: 'game_score', id: scoreId, playerId: score.userId },
      });
      // The player's achievement lock BEFORE the delete: an award reading the scores cannot interleave with it.
      await this.achievements.lockPlayer(score.userId, m);
      await m.delete(MinesweeperScore, { id: scoreId });
      // What only this win justified is revoked (or re-credited to another win) in the same transaction. A savepoint
      // isolates it: a failure here is logged and the next reconcile heals it, but never undoes the removal.
      try {
        await m.transaction((sp) => this.achievements.reconcile(score.userId, sp));
      } catch (err) {
        this.logger.error(
          `minesweeper achievements reconcile failed after removal score=${scoreId} user=${score.userId}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    });
    this.logger.warn(
      `minesweeper score removed id=${scoreId} user=${score.userId} ms=${score.durationMs} by=${adminId}`
    );
    return { removed: true, userId: score.userId, durationMs: score.durationMs };
  }

  /**
   * THE PROFILE OF ONE GAME AGAINST THE OTHERS (global admin, owner 2026-12-09): the gaps between its moves as a
   * histogram on a log axis shared with two references - the same player's other games and everybody else's - the
   * features of its rhythm with where each stands among the others' games, and the Kolmogorov-Smirnov distance to
   * each reference. EVIDENCE a moderator reads next to the replay, never a verdict (`minesweeper.profile.ts`). It
   * unpacks every stored replay, so it is an admin's occasional read, not a page every member loads. 404 for a score
   * with no stored replay.
   */
  async profile(scoreId: string, adminId: string) {
    const score = await this.scores.findOne({ where: { id: scoreId } });
    if (!score) throw new NotFoundException(minesweeperAreaRefusal('MINESWEEPER_SCORE_NOT_FOUND'));
    const rows: Array<{
      scoreId: string;
      userId: string;
      packedMoves: string | null;
      moves: TimedMove[] | null;
      travelRho: number | null;
      gapTail: number | null;
    }> = await this.scores.query(
      `SELECT r."scoreId" AS "scoreId", s."userId" AS "userId", r."packedMoves" AS "packedMoves", r.moves AS moves,
              s."travelRho" AS "travelRho", s."gapTail" AS "gapTail"
       FROM minesweeper_replays r JOIN minesweeper_scores s ON s.id = r."scoreId"`
    );
    const decode = (r: {
      packedMoves: string | null;
      moves: TimedMove[] | null;
    }): TimedMove[] | null => (r.packedMoves ? unpackMoves(r.packedMoves) : r.moves);
    const mine = rows.find((r) => r.scoreId === scoreId);
    const moves = mine ? decode(mine) : null;
    if (!mine || !moves)
      throw new NotFoundException(minesweeperAreaRefusal('MINESWEEPER_REPLAY_NOT_KEPT'));

    const edges = profileEdges();
    const gaps = gapsOf(moves);
    type Reference = {
      games: number;
      counts: number[];
      gaps: number[];
      features: GameFeatures[];
      travelRho: number[];
      gapTail: number[];
    };
    const reference = (): Reference => ({
      games: 0,
      counts: Array.from({ length: edges.length - 1 }, () => 0),
      gaps: [],
      features: [],
      travelRho: [],
      gapTail: [],
    });
    const own = reference();
    const others = reference();
    let unreadable = 0;
    for (const r of rows) {
      if (r.scoreId === scoreId) continue;
      const other = decode(r);
      if (!other) {
        unreadable++;
        continue;
      }
      const into = r.userId === score.userId ? own : others;
      into.games++;
      const g = gapsOf(other);
      const counts = histogramCounts(g, edges);
      counts.forEach((c, i) => (into.counts[i] += c));
      into.gaps.push(...g);
      const f = gameFeatures(other);
      if (f) into.features.push(f);
      if (r.travelRho !== null) into.travelRho.push(r.travelRho);
      if (r.gapTail !== null) into.gapTail.push(r.gapTail);
    }
    if (unreadable > 0) {
      this.logger.warn(
        `minesweeper profile skipped ${unreadable} unreadable stored replay(s) score=${scoreId}`
      );
    }

    const mineFeatures = gameFeatures(moves);
    const metric = (
      key: string,
      value: number | null,
      pool: number[],
      ownPool: number[]
    ): {
      key: string;
      value: number | null;
      others: ReturnType<typeof spreadOf>;
      own: ReturnType<typeof spreadOf>;
      rank: number | null;
    } => ({
      key,
      value,
      others: spreadOf(pool),
      own: spreadOf(ownPool),
      rank: value === null ? null : rankAmong(pool, value),
    });
    const featureKeys = ['medianGapMs', 'p95GapMs', 'longShare', 'fastShare', 'peakRate'] as const;
    const metrics = [
      ...featureKeys.map((k) =>
        metric(
          k,
          mineFeatures ? mineFeatures[k] : null,
          others.features.map((f) => f[k]),
          own.features.map((f) => f[k])
        )
      ),
      metric('travelRho', score.travelRho ?? null, others.travelRho, own.travelRho),
      metric('gapTail', score.gapTail ?? null, others.gapTail, own.gapTail),
    ];

    const users: Array<{ displayName: string | null }> = await this.scores.query(
      `SELECT "displayName" FROM users WHERE id = $1`,
      [score.userId]
    );
    const [startedCount, wins] = await Promise.all([
      this.startedChallenges(score.userId),
      this.scores.count({ where: { userId: score.userId } }),
    ]);
    // A score always has its challenge, but never trust that for a ratio: won cannot exceed started.
    const started = Math.max(startedCount, wins);
    this.logger.log(
      `minesweeper profile read score=${scoreId} user=${score.userId} by=${adminId} own_games=${own.games} other_games=${others.games}`
    );
    const REFERENCE_GAPS_MAX = 60_000;
    return {
      scoreId,
      userId: score.userId,
      displayName: users[0]?.displayName?.trim() || score.userId,
      durationMs: score.durationMs,
      moveCount: moves.length,
      tooShort: moves.length < PROFILE_MIN_MOVES,
      edges,
      game: shares(histogramCounts(gaps, edges)),
      own: own.games > 0 ? shares(own.counts) : null,
      others: others.games > 0 ? shares(others.counts) : null,
      ownGames: own.games,
      otherGames: others.games,
      metrics,
      ks: {
        vsOwn: ksDistance(gaps, thinned(own.gaps, REFERENCE_GAPS_MAX)),
        vsOthers: ksDistance(gaps, thinned(others.gaps, REFERENCE_GAPS_MAX)),
      },
      witnessed: score.witnessed,
      honestOdds: score.honestOdds,
      // What the game was played with, and how often the account wins what it starts: CONTEXT for the reader
      // (owner, 2026-12-10), never a mark. A challenge started and not yet submitted (a win still waiting on its
      // device to be sent) counts as not won until it lands.
      pointerType: score.pointerType ?? null,
      deviceClass: score.deviceClass ?? null,
      account: { started, won: wins, winRate: started > 0 ? wins / started : null },
    };
  }

  /**
   * Everything needed to watch a won game back: the board's seed, generator and size (the board is
   * regenerated from them, never stored), the timed move log, and whose game it was.
   *
   * OPEN TO EVERY SIGNED-IN MEMBER (owner, 2026-11-18), on the same terms as the ranking it hangs off:
   * a member may watch another player's BEST win (the one score the ranking shows) and any of their own,
   * and a score the ranking hides - a banned player's, and the other side of the review cohort's
   * boundary - answers 404, as a score that does not exist. A global admin sees every score (a
   * moderator judging a cheat must be able to open a banned player's game, or an earlier win). 404 as
   * well for a score with no stored replay (one won before replays were kept).
   */
  async replay(scoreId: string, viewerId: string, isAdmin: boolean) {
    const score = await this.scores.findOne({ where: { id: scoreId } });
    if (!score) throw new NotFoundException(minesweeperAreaRefusal('MINESWEEPER_SCORE_NOT_FOUND'));
    if (!isAdmin) {
      if (!sameSideOfReviewCohort(viewerId, score.userId) || (await this.isBanned(score.userId))) {
        throw new NotFoundException(minesweeperAreaRefusal('MINESWEEPER_SCORE_NOT_FOUND'));
      }
      // The ranking shows one score per player, their best: an earlier win is not on it, so it is not
      // on offer to another member either (a uuid from a stale client or a log line is no invitation).
      if (
        score.userId !== viewerId &&
        (await this.getPersonalBest(score.userId))?.id !== score.id
      ) {
        throw new NotFoundException(minesweeperAreaRefusal('MINESWEEPER_SCORE_NOT_FOUND'));
      }
    }
    const [replay, challenge] = await Promise.all([
      this.replays.findOne({ where: { scoreId } }),
      this.challenges.findOne({ where: { id: score.challengeId } }),
    ]);
    if (!replay || !challenge)
      throw new NotFoundException(minesweeperAreaRefusal('MINESWEEPER_REPLAY_NOT_KEPT'));
    const users: Array<{ displayName: string | null }> = await this.scores.query(
      `SELECT "displayName" FROM users WHERE id = $1`,
      [score.userId]
    );
    const trace = `minesweeper replay read score=${scoreId} user=${score.userId} by=${viewerId}`;
    // A global admin's read can reach what the ranking hides, so it keeps a trace production retains;
    // a member's read of a ranked game is routine traffic.
    if (isAdmin) this.logger.log(`${trace} admin`);
    else this.logger.debug(trace);
    return {
      scoreId,
      userId: score.userId,
      displayName: users[0]?.displayName?.trim() || score.userId,
      durationMs: score.durationMs,
      verifiedAt: score.verifiedAt.toISOString(),
      seed: challenge.seed,
      generatorVersion: challenge.generatorVersion,
      config: { width: challenge.width, height: challenge.height, mineCount: challenge.mineCount },
      moves: this.replayMoves(replay),
      // What the ranking cannot tell: whether the server saw the game begin. A moderator's to read.
      ...(isAdmin ? { witnessed: score.witnessed } : {}),
    };
  }

  /**
   * Bans a user from the ranked game. Their scores are NOT deleted - every read asks whether a ban
   * exists, so lifting it restores them exactly. Banning again only updates the reason.
   */
  async ban(userId: string, reason: string | undefined, adminId: string) {
    if (userId === adminId)
      throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_BAN_SELF'));
    const trimmed = reason?.trim();
    await this.bans.manager.transaction(async (m) => {
      await m.save(
        this.bans.create({ userId, reason: trimmed ? trimmed : null, bannedBy: adminId })
      );
      await journalModerationAct(m, {
        act: 'game_banned',
        capacity: 'platform',
        actorId: adminId,
        target: { kind: 'user', id: userId },
        reason: trimmed,
      });
    });
    this.logger.warn(`minesweeper ban user=${userId} by=${adminId} reason=${trimmed ?? '-'}`);
    return { banned: true, userId };
  }

  /** Lifts a ban. 404 when there was none, so a stale list cannot report a success that did nothing. */
  async unban(userId: string, adminId: string) {
    await this.bans.manager.transaction(async (m) => {
      const result = await m.delete(MinesweeperBan, { userId });
      if (!result.affected)
        throw new NotFoundException(minesweeperAreaRefusal('MINESWEEPER_NOT_BANNED'));
      await journalModerationAct(m, {
        act: 'game_unbanned',
        capacity: 'platform',
        actorId: adminId,
        target: { kind: 'user', id: userId },
      });
    });
    this.logger.warn(`minesweeper unban user=${userId} by=${adminId}`);
    return { banned: false, userId };
  }

  /** Everyone currently banned, newest first, with the name the leaderboard would show. */
  async listBans() {
    const rows = await this.bans.find({ order: { bannedAt: 'DESC' } });
    if (rows.length === 0) return { bans: [] };
    const users: Array<{ id: string; displayName: string | null }> = await this.scores.query(
      `SELECT id, "displayName" FROM users WHERE id = ANY($1)`,
      [rows.map((r) => r.userId)]
    );
    const nameById = new Map(users.map((u) => [u.id, u.displayName?.trim() || u.id]));
    return {
      bans: rows.map((r) => ({
        userId: r.userId,
        displayName: nameById.get(r.userId) ?? r.userId,
        reason: r.reason,
        bannedBy: r.bannedBy,
        bannedAt: r.bannedAt.toISOString(),
      })),
    };
  }
}
