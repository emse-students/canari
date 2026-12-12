import { randomInt } from 'node:crypto';
import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, type EntityManager, IsNull, Not, Repository } from 'typeorm';
import { AssociationsService } from '../associations/associations.service';
import { rewritesForm, type MayAct } from '../forms/form-ownership';
import {
  CANAQUIZ_ANSWER_INVALID,
  CANAQUIZ_BAD_STATE,
  CANAQUIZ_CODE_ATTEMPTS,
  CANAQUIZ_CODE_LENGTH,
  CANAQUIZ_CODE_UNKNOWN,
  CANAQUIZ_DEFAULT_GAME_MODE,
  CANAQUIZ_DEFAULT_PSEUDONYM,
  CANAQUIZ_EMPTY_QUIZ,
  CANAQUIZ_GAME_MODES,
  CANAQUIZ_JOIN_FAILURES_MAX,
  CANAQUIZ_JOIN_FAILURES_WINDOW_MS,
  CANAQUIZ_JOIN_LIMITED,
  CANAQUIZ_MAX_PSEUDONYM_LENGTH,
  CANAQUIZ_NOT_A_PLAYER,
  CANAQUIZ_QUESTION_CLOSED,
  CANAQUIZ_STALE_GAME_MS,
  type CanaquizGameMode,
} from './canaquiz-game.constants';
import {
  buildReveal,
  publicQuestion,
  type PublicQuestion,
  type RevealView,
} from './canaquiz-game-view';
import { CanaquizClock, CanaquizEvents, type CanaquizGameEvent } from './canaquiz-events';
import {
  rankPlayers,
  standingOf,
  topOf,
  type PlayerStanding,
  type RankedPlayer,
} from './canaquiz-ranking';
import { isScoredKind, judgeAnswer, scoreAnswer } from './canaquiz-scoring';
import { type GameQuestion, QuizGame } from './entities/quiz-game.entity';
import { QuizAnswer } from './entities/quiz-answer.entity';
import { QuizPlayer } from './entities/quiz-player.entity';
import { QuizQuestion } from './entities/quiz-question.entity';
import { Quiz } from './entities/quiz.entity';

/** What a game answers a caller with: enough to draw the screen, never another player's secrets. */
export interface GameState {
  gameId: string;
  status: QuizGame['status'];
  mode: CanaquizGameMode;
  /** Only for the host: what players type to join. */
  code?: string;
  isHost: boolean;
  index: number;
  questionCount: number;
  /** The server's clock, so a client draws the remaining time without trusting its own. */
  serverNow: string;
  openedAt: string | null;
  closesAt: string | null;
  question: PublicQuestion | null;
  reveal: RevealView | null;
  /** In `ranking` and `finished`: the head for the screen, and the caller's own standing. */
  ranking: { top: RankedPlayer[]; me: PlayerStanding | null } | null;
  /** Lobby, or the host: never a player's, who could read "last" from rank == playerCount. */
  playerCount: number | null;
  /** Host only: how many answered the open question. */
  answeredCount?: number;
  me: {
    playerId: string;
    answered: boolean;
    /** After a reveal: the caller's own result of the question. */
    result: { correct: boolean | null; gained: number; streak: number } | null;
  } | null;
}

/** The typed refusal of an out-of-order transition or answer. */
function refusal(code: string, message: string): ConflictException {
  return new ConflictException({ code, message });
}

/**
 * The live game of CanaQuiz (slice 2): the state machine, the server-held question and timer, the
 * idempotent answers and the scoring. The CLOCK is injected: every time the game reads or writes is
 * `clock.now()`, so a phone's clock is never trusted and a spec drives time by hand. Transitions
 * commit first and then publish events for a gateway (slice 3).
 *
 * lobby -start-> question -(timer, or next)-> reveal -next-> ranking -next-> question ... -> finished
 * (a slide skips reveal and ranking; a poll skips ranking; `end` finishes from anywhere).
 */
@Injectable()
export class CanaquizGameService {
  private readonly logger = new Logger(CanaquizGameService.name);
  /** Failed join times per member, for the sliding-window brake (see checkJoinAllowance). */
  private readonly failedJoins = new Map<string, number[]>();

  constructor(
    @InjectRepository(Quiz) private readonly quizRepo: Repository<Quiz>,
    @InjectRepository(QuizQuestion) private readonly questionRepo: Repository<QuizQuestion>,
    @InjectRepository(QuizGame) private readonly gameRepo: Repository<QuizGame>,
    private readonly dataSource: DataSource,
    private readonly associations: AssociationsService,
    private readonly clock: CanaquizClock,
    private readonly events: CanaquizEvents
  ) {}

  private readonly mayActFor: MayAct = (userId, associationId, flag, opts) =>
    this.associations.mayAct(userId, associationId, flag, opts);

  private now(): Date {
    return new Date(this.clock.now());
  }

  private publish(events: CanaquizGameEvent[]): void {
    for (const e of events) {
      try {
        this.events.publish(e);
      } catch (err) {
        // A broken subscriber must not undo a transition that already committed.
        this.logger.error(`[CANAQUIZ] publishing ${e.type} failed: ${String(err)}`);
      }
    }
  }

  /** Draws a join code: 6 digits from a CSPRNG, so the next one cannot be guessed from the last. */
  private drawCode(): string {
    return String(randomInt(0, 10 ** CANAQUIZ_CODE_LENGTH)).padStart(CANAQUIZ_CODE_LENGTH, '0');
  }

  /** Closes the games nobody touched for a long time, so their codes are free again. */
  private async retireStaleGames(m: EntityManager, now: Date): Promise<void> {
    const cutoff = new Date(now.getTime() - CANAQUIZ_STALE_GAME_MS);
    const res = await m.query(
      `UPDATE quiz_games SET "status" = 'finished', "finishedAt" = $1, "updatedAt" = $1
       WHERE "status" <> 'finished' AND "updatedAt" < $2`,
      [now, cutoff]
    );
    const n = Array.isArray(res) ? (res[1] as number) : 0;
    if (n) this.logger.log(`[CANAQUIZ] ${n} stale game(s) closed to free their codes`);
  }

  /** Creates a game of a quiz the caller runs (the organiser's own members, or the personal owner). */
  async createGame(
    userId: string,
    quizId: string,
    mode?: string
  ): Promise<{
    gameId: string;
    code: string;
    mode: CanaquizGameMode;
  }> {
    this.logger.debug(
      `[CANAQUIZ] createGame quiz=${quizId.slice(0, 8)} by user=${userId.slice(0, 8)}`
    );
    const quiz = await this.quizRepo.findOne({ where: { id: quizId, deletedAt: IsNull() } });
    if (!quiz || !(await rewritesForm(quiz, { userId }, this.mayActFor))) {
      this.logger.log(
        `[CANAQUIZ] createGame refused: user=${userId.slice(0, 8)} does not run quiz ${quizId.slice(0, 8)}, answered 404`
      );
      throw new NotFoundException('Quiz not found');
    }
    if (mode !== undefined && !(CANAQUIZ_GAME_MODES as readonly string[]).includes(mode)) {
      this.logger.log(`[CANAQUIZ] createGame refused: unknown mode`);
      throw new BadRequestException({
        code: CANAQUIZ_ANSWER_INVALID,
        message: 'Unknown game mode',
      });
    }
    const rows = await this.questionRepo.find({ where: { quizId }, order: { position: 'ASC' } });
    if (!rows.length) {
      this.logger.log(`[CANAQUIZ] createGame refused: quiz ${quizId.slice(0, 8)} has no question`);
      throw refusal(CANAQUIZ_EMPTY_QUIZ, 'A quiz without questions cannot be played.');
    }
    const questions: GameQuestion[] = rows.map((r) => ({
      kind: r.kind as GameQuestion['kind'],
      prompt: r.prompt,
      points: r.points,
      timeLimitSec: r.kind === 'slide' ? null : (r.timeLimitSec ?? quiz.defaultTimeLimitSec),
      config: r.config,
    }));
    const now = this.now();
    for (let attempt = 1; attempt <= CANAQUIZ_CODE_ATTEMPTS; attempt++) {
      const code = this.drawCode();
      try {
        const game = await this.dataSource.transaction(async (m) => {
          if (attempt === 1) await this.retireStaleGames(m, now);
          return m.getRepository(QuizGame).save(
            m.getRepository(QuizGame).create({
              quizId,
              hostId: userId,
              code,
              mode: (mode as CanaquizGameMode | undefined) ?? CANAQUIZ_DEFAULT_GAME_MODE,
              status: 'lobby',
              currentIndex: -1,
              questions,
              createdAt: now,
              updatedAt: now,
            })
          );
        });
        this.logger.log(
          `[CANAQUIZ] game ${game.id.slice(0, 8)} created for quiz ${quizId.slice(0, 8)} (${questions.length} questions)`
        );
        return { gameId: game.id, code, mode: game.mode };
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          this.logger.log(`[CANAQUIZ] join code collision, drawing again (attempt ${attempt})`);
          continue;
        }
        throw err;
      }
    }
    this.logger.error(`[CANAQUIZ] no free join code after ${CANAQUIZ_CODE_ATTEMPTS} attempts`);
    throw refusal(CANAQUIZ_BAD_STATE, 'No join code is free right now.');
  }

  /** A member joins by code (rejoining returns the same player: points and streak kept). */
  async join(
    userId: string,
    code: string,
    pseudonym?: string
  ): Promise<{ gameId: string; playerId: string }> {
    this.logger.debug(`[CANAQUIZ] join by user=${userId.slice(0, 8)}`);
    this.checkJoinAllowance(userId);
    // A finished game may still hold the same code as a live one (the code is unique among live games
    // only): only a live game can be joined, so a finished one never shadows it.
    const game = await this.gameRepo.findOne({
      where: { code: String(code ?? ''), status: Not('finished') },
    });
    if (!game) {
      this.logger.log(`[CANAQUIZ] join refused: no live game for that code`);
      this.recordFailedJoin(userId);
      throw new NotFoundException({
        code: CANAQUIZ_CODE_UNKNOWN,
        message: 'No game has this code.',
      });
    }
    const name =
      (typeof pseudonym === 'string' ? pseudonym.trim() : '').slice(
        0,
        CANAQUIZ_MAX_PSEUDONYM_LENGTH
      ) || CANAQUIZ_DEFAULT_PSEUDONYM;
    const repo = this.dataSource.getRepository(QuizPlayer);
    const inserted = await repo
      .createQueryBuilder()
      .insert()
      .values({ gameId: game.id, userId, pseudonym: name })
      .orIgnore()
      .returning('id')
      .execute();
    const fresh = (inserted.raw as { id: string }[])[0];
    const player = fresh
      ? { id: fresh.id }
      : await repo.findOneOrFail({ where: { gameId: game.id, userId } });
    if (fresh) {
      this.logger.log(
        `[CANAQUIZ] player ${player.id.slice(0, 8)} joined game ${game.id.slice(0, 8)}`
      );
      this.publish([{ type: 'player.joined', gameId: game.id, playerId: player.id, name }]);
    } else {
      this.logger.debug(`[CANAQUIZ] player rejoined game ${game.id.slice(0, 8)}, same player kept`);
    }
    return { gameId: game.id, playerId: player.id };
  }

  /**
   * Per-member brake on guessing a 6-digit code: CANAQUIZ_JOIN_FAILURES_MAX failed joins inside the
   * window and the next attempt is a typed 429 until the oldest failure leaves it. Held in this
   * process (a sliding window on the injected clock); slice 3 owes the guest equivalent (per IP or
   * guest token) and a host-controlled lobby close.
   */
  private checkJoinAllowance(userId: string): void {
    const cutoff = this.clock.now() - CANAQUIZ_JOIN_FAILURES_WINDOW_MS;
    const recent = (this.failedJoins.get(userId) ?? []).filter((at) => at > cutoff);
    if (recent.length === 0) this.failedJoins.delete(userId);
    else this.failedJoins.set(userId, recent);
    if (recent.length >= CANAQUIZ_JOIN_FAILURES_MAX) {
      this.logger.warn(`[CANAQUIZ] join limited: user=${userId.slice(0, 8)} guessed too often`);
      throw new HttpException(
        { code: CANAQUIZ_JOIN_LIMITED, message: 'Too many wrong codes, wait a moment.' },
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
  }

  /**
   * Records one failed guess and sweeps EVERY member's stale entries on the way, so the map holds
   * only members who failed inside the window: its size is bounded by the failures of one window,
   * never by the members who once guessed and never came back.
   */
  private recordFailedJoin(userId: string): void {
    const now = this.clock.now();
    const cutoff = now - CANAQUIZ_JOIN_FAILURES_WINDOW_MS;
    for (const [id, times] of this.failedJoins) {
      const recent = times.filter((at) => at > cutoff);
      if (recent.length === 0) this.failedJoins.delete(id);
      else this.failedJoins.set(id, recent);
    }
    const list = this.failedJoins.get(userId) ?? [];
    list.push(now);
    this.failedJoins.set(userId, list);
  }

  /** Members the join brake currently tracks (a spec reads it to prove the map stays bounded). */
  failedJoinMembers(): number {
    return this.failedJoins.size;
  }

  /** Host: lobby to the first question. */
  async start(gameId: string, userId: string): Promise<GameState> {
    return this.transition(gameId, userId, 'start', async (m, game, events) => {
      if (game.status !== 'lobby') throw this.badState(game, 'start');
      this.openQuestion(game, 0, events);
    });
  }

  /** Host: advance (close the open question early, reveal to ranking, ranking to the next question). */
  async next(gameId: string, userId: string, from: string): Promise<GameState> {
    return this.transition(gameId, userId, 'next', async (m, game, events) => {
      // The host names the state it saw (REQUIRED): a timer that closed the question between the click
      // and the server must not make the click skip a reveal nobody looked at.
      if (from !== game.status) throw this.badState(game, 'next');
      const q = game.questions[game.currentIndex];
      switch (game.status) {
        case 'question':
          if (q.kind === 'slide') return this.advance(game, events);
          await this.closeQuestion(m, game, events);
          return;
        case 'reveal':
          if (!isScoredKind(q.kind)) return this.advance(game, events);
          await this.publishRanking(m, game, events);
          return;
        case 'ranking':
          return this.advance(game, events);
        default:
          throw this.badState(game, 'next');
      }
    });
  }

  /** Host: ends the game from any live state (an open scored question is closed and counted first). */
  async end(gameId: string, userId: string): Promise<GameState> {
    return this.transition(gameId, userId, 'end', async (m, game, events) => {
      if (game.status === 'finished') throw this.badState(game, 'end');
      if (game.status === 'question' && game.questions[game.currentIndex].kind !== 'slide') {
        await this.closeQuestion(m, game, events);
      }
      await this.finish(m, game, events);
    });
  }

  /**
   * A player answers the open question. IDEMPOTENT by (game, question, player): a second answer to the
   * same question changes nothing and returns the first's points. The server measures the time; after
   * the limit the question is closed and the answer refused (the player gets 0 for it).
   */
  async answer(
    gameId: string,
    userId: string,
    questionIndex: unknown,
    raw: unknown
  ): Promise<{ accepted: true; duplicate: boolean }> {
    this.logger.debug(`[CANAQUIZ] answer game=${gameId.slice(0, 8)} by user=${userId.slice(0, 8)}`);
    await this.settle(gameId);
    return this.dataSource.transaction(async (m) => {
      const game = await m.getRepository(QuizGame).findOne({
        where: { id: gameId },
        lock: { mode: 'pessimistic_read' },
      });
      const player = game
        ? await m.getRepository(QuizPlayer).findOne({ where: { gameId, userId } })
        : null;
      if (!game || !player) {
        this.logger.log(
          `[CANAQUIZ] answer refused: user=${userId.slice(0, 8)} is no player of ${gameId.slice(0, 8)}`
        );
        throw new NotFoundException({
          code: CANAQUIZ_NOT_A_PLAYER,
          message: 'Not a player of this game.',
        });
      }
      const now = this.now();
      const q = game.questions[game.currentIndex];
      const open =
        game.status === 'question' &&
        q !== undefined &&
        q.kind !== 'slide' &&
        questionIndex === game.currentIndex &&
        game.questionOpenedAt !== null &&
        game.questionClosesAt !== null &&
        now.getTime() <= game.questionClosesAt.getTime();
      if (!open) {
        this.logger.log(
          `[CANAQUIZ] answer refused: question ${String(questionIndex)} of game ${gameId.slice(0, 8)} is not open (status ${game.status})`
        );
        throw refusal(CANAQUIZ_QUESTION_CLOSED, 'This question is no longer open.');
      }
      // A second answer, even a malformed one, is a duplicate: the first one stands.
      const already = await m
        .getRepository(QuizAnswer)
        .exists({ where: { gameId, questionIndex: game.currentIndex, playerId: player.id } });
      if (already) {
        this.logger.debug(
          `[CANAQUIZ] duplicate answer ignored (game ${gameId.slice(0, 8)}, question ${game.currentIndex})`
        );
        return { accepted: true as const, duplicate: true };
      }
      const judged = judgeAnswer(q, raw);
      if (!judged) {
        this.logger.log(`[CANAQUIZ] answer refused: shape does not fit a ${q.kind}`);
        throw new BadRequestException({
          code: CANAQUIZ_ANSWER_INVALID,
          message: 'Invalid answer.',
        });
      }
      const openedAt = game.questionOpenedAt as Date;
      const elapsedMs = Math.max(0, now.getTime() - openedAt.getTime());
      const limitMs = (q.timeLimitSec ?? 0) * 1000;
      const points =
        judged.correct === true && isScoredKind(q.kind)
          ? scoreAnswer(q.points, elapsedMs, limitMs)
          : 0;
      const result = await m
        .getRepository(QuizAnswer)
        .createQueryBuilder()
        .insert()
        .values({
          gameId,
          questionIndex: game.currentIndex,
          playerId: player.id,
          answer: judged.answer as unknown as Record<string, unknown>,
          correct: judged.correct,
          points,
          elapsedMs,
          answeredAt: now,
        })
        .orIgnore()
        .returning('id')
        .execute();
      const duplicate = (result.raw as unknown[]).length === 0;
      if (duplicate) {
        this.logger.debug(
          `[CANAQUIZ] duplicate answer ignored (game ${gameId.slice(0, 8)}, question ${game.currentIndex})`
        );
      }
      return { accepted: true as const, duplicate };
    });
  }

  /**
   * The state a caller sees: the host, or a player. Anyone else gets 404. Closes the open question
   * first when its time is over, so every reader sees the same transition whoever asks first.
   */
  async stateFor(gameId: string, userId: string): Promise<GameState> {
    this.logger.debug(`[CANAQUIZ] state game=${gameId.slice(0, 8)} for user=${userId.slice(0, 8)}`);
    await this.settle(gameId);
    return this.buildState(this.dataSource.manager, gameId, userId);
  }

  /**
   * Closes the open question when its timer ran out, on the server's clock. Called by every reader and
   * answerer, and by a gateway timer later: it is idempotent (a closed question is left alone).
   */
  async settle(gameId: string): Promise<void> {
    const events: CanaquizGameEvent[] = [];
    await this.dataSource.transaction(async (m) => {
      const game = await m
        .getRepository(QuizGame)
        .findOne({ where: { id: gameId }, lock: { mode: 'pessimistic_write' } });
      if (
        !game ||
        game.status !== 'question' ||
        !game.questionClosesAt ||
        this.clock.now() <= game.questionClosesAt.getTime()
      ) {
        return;
      }
      this.logger.log(
        `[CANAQUIZ] question ${game.currentIndex} of game ${gameId.slice(0, 8)} timed out, closing`
      );
      await this.closeQuestion(m, game, events);
      game.updatedAt = this.now();
      await m.getRepository(QuizGame).save(game);
    });
    this.publish(events);
  }

  // ---- internals -------------------------------------------------------------------------------

  private badState(game: QuizGame, action: string): ConflictException {
    this.logger.log(
      `[CANAQUIZ] ${action} refused: game ${game.id.slice(0, 8)} is in state ${game.status}`
    );
    return refusal(CANAQUIZ_BAD_STATE, `Cannot ${action} a game in state ${game.status}.`);
  }

  /** Runs a host action on the locked game; a stranger gets 404. */
  private async transition(
    gameId: string,
    userId: string,
    action: string,
    run: (m: EntityManager, game: QuizGame, events: CanaquizGameEvent[]) => Promise<void>
  ): Promise<GameState> {
    this.logger.debug(
      `[CANAQUIZ] ${action} game=${gameId.slice(0, 8)} by user=${userId.slice(0, 8)}`
    );
    await this.settle(gameId);
    const events: CanaquizGameEvent[] = [];
    await this.dataSource.transaction(async (m) => {
      const game = await m
        .getRepository(QuizGame)
        .findOne({ where: { id: gameId }, lock: { mode: 'pessimistic_write' } });
      if (!game || game.hostId !== userId) {
        this.logger.log(
          `[CANAQUIZ] ${action} refused: user=${userId.slice(0, 8)} does not host ${gameId.slice(0, 8)}, answered 404`
        );
        throw new NotFoundException('Game not found');
      }
      await run(m, game, events);
      game.updatedAt = this.now();
      await m.getRepository(QuizGame).save(game);
    });
    this.publish(events);
    return this.buildState(this.dataSource.manager, gameId, userId);
  }

  /** Opens question `index`; a slide has no timer. */
  private openQuestion(game: QuizGame, index: number, events: CanaquizGameEvent[]): void {
    const q = game.questions[index];
    const now = this.now();
    game.status = 'question';
    game.currentIndex = index;
    game.questionOpenedAt = now;
    game.questionClosesAt =
      q.kind === 'slide' || !q.timeLimitSec
        ? null
        : new Date(now.getTime() + q.timeLimitSec * 1000);
    this.logger.log(`[CANAQUIZ] game ${game.id.slice(0, 8)} opens question ${index} (${q.kind})`);
    events.push({
      type: 'question.opened',
      gameId: game.id,
      index,
      openedAt: now,
      closesAt: game.questionClosesAt,
    });
  }

  /** After a question: the next one, or the end. */
  private advance(game: QuizGame, events: CanaquizGameEvent[]): void {
    const next = game.currentIndex + 1;
    if (next >= game.questions.length) {
      this.finishNow(game, events, null);
      return;
    }
    this.openQuestion(game, next, events);
  }

  /**
   * Closes the open question: a scored one adds each answer's points to its player and moves the
   * STREAK (a correct answer extends it, a wrong or missing one resets it); a poll changes neither.
   * Runs under the game's write lock, so the answers it counts are the answers there will ever be.
   */
  private async closeQuestion(
    m: EntityManager,
    game: QuizGame,
    events: CanaquizGameEvent[]
  ): Promise<void> {
    const index = game.currentIndex;
    const q = game.questions[index];
    if (isScoredKind(q.kind)) {
      await m.query(
        `UPDATE quiz_players p SET
           "points" = p."points" + COALESCE((SELECT a."points" FROM quiz_answers a
              WHERE a."gameId" = p."gameId" AND a."questionIndex" = $2 AND a."playerId" = p."id"), 0),
           "streak" = CASE WHEN COALESCE((SELECT a."correct" FROM quiz_answers a
              WHERE a."gameId" = p."gameId" AND a."questionIndex" = $2 AND a."playerId" = p."id"), false)
              THEN p."streak" + 1 ELSE 0 END
         WHERE p."gameId" = $1`,
        [game.id, index]
      );
    }
    game.status = 'reveal';
    const [answers, players] = await Promise.all([
      m.getRepository(QuizAnswer).find({ where: { gameId: game.id, questionIndex: index } }),
      m.getRepository(QuizPlayer).find({ where: { gameId: game.id } }),
    ]);
    const byPlayer = new Map(answers.map((a) => [a.playerId, a]));
    this.logger.log(
      `[CANAQUIZ] game ${game.id.slice(0, 8)} reveals question ${index} (${answers.length} answers, ${players.length} players)`
    );
    events.push({
      type: 'question.revealed',
      gameId: game.id,
      index,
      results: players.map((p) => ({
        playerId: p.id,
        correct: byPlayer.get(p.id)?.correct ?? (isScoredKind(q.kind) ? false : null),
        gained: byPlayer.get(p.id)?.points ?? 0,
        streak: p.streak,
      })),
    });
  }

  private async publishRanking(
    m: EntityManager,
    game: QuizGame,
    events: CanaquizGameEvent[]
  ): Promise<void> {
    game.status = 'ranking';
    const ranked = await this.rankedOf(m, game.id);
    events.push({
      type: 'ranking.published',
      gameId: game.id,
      index: game.currentIndex,
      top: topOf(ranked),
    });
  }

  private async finish(
    m: EntityManager,
    game: QuizGame,
    events: CanaquizGameEvent[]
  ): Promise<void> {
    const ranked = await this.rankedOf(m, game.id);
    this.finishNow(game, events, ranked);
  }

  private finishNow(
    game: QuizGame,
    events: CanaquizGameEvent[],
    ranked: RankedPlayer[] | null
  ): void {
    game.status = 'finished';
    game.finishedAt = this.now();
    game.questionClosesAt = null;
    this.logger.log(`[CANAQUIZ] game ${game.id.slice(0, 8)} finished`);
    events.push({ type: 'game.finished', gameId: game.id, podium: topOf(ranked ?? [], 3) });
  }

  private async rankedOf(m: EntityManager, gameId: string): Promise<RankedPlayer[]> {
    const players = await m.getRepository(QuizPlayer).find({ where: { gameId } });
    return rankPlayers(
      players.map((p) => ({
        id: p.id,
        name: p.pseudonym,
        points: p.points,
        streak: p.streak,
        joinedAt: p.joinedAt,
      }))
    );
  }

  private async buildState(m: EntityManager, gameId: string, userId: string): Promise<GameState> {
    const game = await m.getRepository(QuizGame).findOne({ where: { id: gameId } });
    const player = await m.getRepository(QuizPlayer).findOne({ where: { gameId, userId } });
    const isHost = game?.hostId === userId;
    if (!game || (!isHost && !player)) {
      this.logger.log(
        `[CANAQUIZ] state refused: user=${userId.slice(0, 8)} is neither host nor player, answered 404`
      );
      throw new NotFoundException('Game not found');
    }
    const q = game.currentIndex >= 0 ? game.questions[game.currentIndex] : undefined;
    const showQuestion = q && (game.status === 'question' || game.status === 'reveal');
    const ranked = await this.rankedOf(m, gameId);
    let reveal: RevealView | null = null;
    let result: NonNullable<GameState['me']>['result'] = null;
    let answeredCount: number | undefined;
    let answered = false;
    if (q && game.status !== 'lobby') {
      const answers = await m
        .getRepository(QuizAnswer)
        .find({ where: { gameId, questionIndex: game.currentIndex } });
      answered = !!player && answers.some((a) => a.playerId === player.id);
      if (isHost && game.status === 'question') answeredCount = answers.length;
      if (game.status === 'reveal') {
        reveal = buildReveal(game.currentIndex, q, answers);
        const mine = answers.find((a) => a.playerId === player?.id);
        if (player) {
          result = {
            correct: mine?.correct ?? (isScoredKind(q.kind) ? false : null),
            gained: mine?.points ?? 0,
            streak: player.streak,
          };
        }
      }
    }
    const showRanking = game.status === 'ranking' || game.status === 'finished';
    return {
      gameId,
      status: game.status,
      mode: game.mode,
      ...(isHost ? { code: game.code } : {}),
      isHost,
      index: game.currentIndex,
      questionCount: game.questions.length,
      serverNow: this.now().toISOString(),
      openedAt: game.questionOpenedAt?.toISOString() ?? null,
      closesAt: game.questionClosesAt?.toISOString() ?? null,
      question: showQuestion ? publicQuestion(q) : null,
      reveal,
      ranking: showRanking
        ? { top: topOf(ranked), me: player ? standingOf(ranked, player.id) : null }
        : null,
      playerCount: isHost || game.status === 'lobby' ? ranked.length : null,
      ...(answeredCount === undefined ? {} : { answeredCount }),
      me: player ? { playerId: player.id, answered, result } : null,
    };
  }
}
