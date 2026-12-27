import { randomInt } from 'node:crypto';
import {
  answerNotFoundBody,
  gameNotFoundBody,
  playerNotFoundBody,
  quizNotFoundBody,
} from '../common/refusal-codes';
import {
  ConflictException,
  ForbiddenException,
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
  CANAQUIZ_CHARACTER_INVALID,
  CANAQUIZ_CODE_UNKNOWN,
  CANAQUIZ_COUNTDOWN_MS,
  CANAQUIZ_DEFAULT_GAME_MODE,
  CANAQUIZ_DEFAULT_PSEUDONYM,
  CANAQUIZ_EMPTY_QUIZ,
  CANAQUIZ_GAME_MODES,
  CANAQUIZ_GUEST_JOIN_FAILURES_MAX,
  CANAQUIZ_JOINS_CLOSED,
  CANAQUIZ_JOIN_FAILURES_MAX,
  CANAQUIZ_JOIN_FAILURES_WINDOW_MS,
  CANAQUIZ_JOIN_LIMITED,
  CANAQUIZ_MAX_PSEUDONYM_LENGTH,
  CANAQUIZ_MEMBERS_ONLY,
  CANAQUIZ_NOT_A_PLAYER,
  CANAQUIZ_PODIUM_SIZE,
  CANAQUIZ_PSEUDONYM_REQUIRED,
  CANAQUIZ_QUESTION_CLOSED,
  CANAQUIZ_REMOVED,
  CANAQUIZ_STALE_GAME_MS,
  type CanaquizGameMode,
} from './canaquiz-game.constants';
import {
  buildReveal,
  type RevealAnswer,
  publicQuestion,
  type PublicQuestion,
  type RevealView,
} from './canaquiz-game-view';
import { validateCharacter } from './canaquiz-character';
import { GuestJoinBounds } from './canaquiz-guest-bounds';
import { CanaquizDirectory } from './canaquiz-directory';
import { CanaquizClock, CanaquizEvents, type CanaquizGameEvent } from './canaquiz-events';
import {
  rankPlayers,
  standingOf,
  topOf,
  type PlayerStanding,
  type RankedPlayer,
} from './canaquiz-ranking';
import { buildResults, type GameResults } from './canaquiz-results';
import { withShownOrders } from './canaquiz-ordering';
import { isScoredKind, judgeAnswer, scoreAnswer, scoreSlider } from './canaquiz-scoring';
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
  ranking: { top: (RankedPlayer & { gain?: number })[]; me: PlayerStanding | null } | null;
  /** Lobby, or the host: never a player's, who could read "last" from rank == playerCount. */
  playerCount: number | null;
  /** Host only: how many answered the open question. */
  answeredCount?: number;
  /** What the host chose at launch; `joinsClosed` also tells a player why a friend cannot join. */
  access: { guestsAllowed: boolean; pseudonyms: boolean; joinsClosed: boolean };
  /**
   * Host only, until the game is finished: who is in (names only: the lobby greets them, and the host
   * removes one mid-game from the same list). Hidden pseudonyms arrive masked like everywhere.
   */
  lobbyPlayers?: { playerId: string; name: string; nameHidden?: true }[];
  /**
   * The stored character spec of each MEMBER shown in this payload (the top, the caller, the lobby),
   * keyed by player id; a guest or a member with no choice has none and the client draws a default
   * from the player id. Read by the client's own validator, like every stored spec.
   */
  characters: Record<string, unknown>;
  me: {
    playerId: string;
    name: string;
    answered: boolean;
    /** True once the host removed the caller: the phone draws the "removed" screen and nothing else. */
    removed: boolean;
    /**
     * After a reveal: the caller's own result of the question. `answerMs` is the server-measured time
     * from the question's opening to the answer (null when none), `choices` the option indexes the
     * caller picked on a choice or poll question (null otherwise).
     */
    result: {
      correct: boolean | null;
      gained: number;
      streak: number;
      answerMs: number | null;
      choices: number[] | null;
    } | null;
  } | null;
}

/**
 * Who is calling: a member (their account id) or a guest (the player id their token names). A guest
 * is never a host and is found by player id, not by account.
 */
export type GameActor = string | { guestPlayerId: string };

/** A short label for the logs, never the whole id. */
function actorLabel(who: GameActor): string {
  return typeof who === 'string'
    ? `user=${who.slice(0, 8)}`
    : `guest=${who.guestPlayerId.slice(0, 8)}`;
}

/** The player row an actor is in a game, or null. */
function playerOf(m: EntityManager, gameId: string, who: GameActor): Promise<QuizPlayer | null> {
  return m.getRepository(QuizPlayer).findOne({
    where:
      typeof who === 'string'
        ? { gameId, userId: who }
        : { gameId, id: who.guestPlayerId, userId: IsNull() },
  });
}

/** The ranking of a game's players: a removed player is in none, a hidden pseudonym is masked. */
function rankedFrom(players: readonly QuizPlayer[]): RankedPlayer[] {
  return rankPlayers(
    players
      .filter((p) => !p.removedAt)
      .map((p) => ({
        id: p.id,
        name: p.pseudonym,
        points: p.points,
        streak: p.streak,
        joinedAt: p.joinedAt,
        nameHidden: !!p.nameHiddenAt,
      }))
  );
}

/** What the host chose at launch. */
export interface GameOptions {
  guestsAllowed?: boolean;
  pseudonyms?: boolean;
}

/** The typed refusal of an out-of-order transition or answer. */
function refusal(code: string, message: string): ConflictException {
  return new ConflictException({ statusCode: 409, code, message });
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
  /** Abuse bounds on successful guest joins (see GuestJoinBounds). */
  private readonly guestBounds: GuestJoinBounds;

  constructor(
    @InjectRepository(Quiz) private readonly quizRepo: Repository<Quiz>,
    @InjectRepository(QuizQuestion) private readonly questionRepo: Repository<QuizQuestion>,
    @InjectRepository(QuizGame) private readonly gameRepo: Repository<QuizGame>,
    private readonly dataSource: DataSource,
    private readonly associations: AssociationsService,
    private readonly clock: CanaquizClock,
    private readonly events: CanaquizEvents,
    private readonly directory: CanaquizDirectory
  ) {
    this.guestBounds = new GuestJoinBounds(() => this.clock.now());
  }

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
    mode?: string,
    options: GameOptions = {}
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
      throw new NotFoundException(quizNotFoundBody());
    }
    if (mode !== undefined && !(CANAQUIZ_GAME_MODES as readonly string[]).includes(mode)) {
      this.logger.log(`[CANAQUIZ] createGame refused: unknown mode`);
      throw new BadRequestException({
        statusCode: 400,
        code: CANAQUIZ_ANSWER_INVALID,
        message: 'Unknown game mode',
      });
    }
    const rows = await this.questionRepo.find({ where: { quizId }, order: { position: 'ASC' } });
    if (!rows.length) {
      this.logger.log(`[CANAQUIZ] createGame refused: quiz ${quizId.slice(0, 8)} has no question`);
      throw refusal(CANAQUIZ_EMPTY_QUIZ, 'A quiz without questions cannot be played.');
    }
    const snapshot: GameQuestion[] = rows.map((r) => ({
      kind: r.kind as GameQuestion['kind'],
      prompt: r.prompt,
      points: r.points,
      timeLimitSec: r.kind === 'slide' ? null : (r.timeLimitSec ?? quiz.defaultTimeLimitSec),
      config: r.config,
    }));
    // Each ordering question gets its display order drawn here, once, and kept with the game.
    const questions = withShownOrders(snapshot);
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
              guestsAllowed: options.guestsAllowed === true,
              pseudonyms: options.pseudonyms === true,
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

  /** The live game a code opens, or null: a finished game never shadows a live one sharing its code. */
  private liveGameOf(code: string): Promise<QuizGame | null> {
    return this.gameRepo.findOne({ where: { code: String(code ?? ''), status: Not('finished') } });
  }

  /** The name a player is shown under: the typed pseudonym, capped; empty when none was typed. */
  private typedPseudonym(pseudonym: unknown): string {
    return (typeof pseudonym === 'string' ? pseudonym.trim() : '').slice(
      0,
      CANAQUIZ_MAX_PSEUDONYM_LENGTH
    );
  }

  /**
   * What a member joining by `code` must be asked, answered BEFORE the join so the screen never asks for what the
   * game ignores: whether the host switched pseudonyms on (off, the player is shown under their display name and a
   * typed pseudonym is dropped by {@link join}). Same brake and same typed refusal as {@link join}: a wrong code is a
   * failed guess like any other, so this route is no oracle for codes.
   */
  async accessOf(userId: string, code: string): Promise<{ pseudonyms: boolean }> {
    this.logger.debug(`[CANAQUIZ] join access asked by user=${userId.slice(0, 8)}`);
    this.checkJoinAllowance(userId, CANAQUIZ_JOIN_FAILURES_MAX);
    const game = await this.liveGameOf(code);
    if (!game) {
      this.logger.log(`[CANAQUIZ] join access refused: no live game for that code`);
      this.recordFailedJoin(userId);
      throw new NotFoundException({
        statusCode: 404,
        code: CANAQUIZ_CODE_UNKNOWN,
        message: 'No game has this code.',
      });
    }
    return { pseudonyms: game.pseudonyms };
  }

  /**
   * A member joins by code (rejoining returns the same player: points and streak kept, which is the
   * reconnect rule for a member). The name is the member's pseudonym when the host switched pseudonyms
   * on and one was typed, else their display name. A lobby the host closed refuses a NEW player only.
   */
  async join(
    userId: string,
    code: string,
    pseudonym?: string
  ): Promise<{ gameId: string; playerId: string }> {
    this.logger.debug(`[CANAQUIZ] join by user=${userId.slice(0, 8)}`);
    this.checkJoinAllowance(userId, CANAQUIZ_JOIN_FAILURES_MAX);
    const game = await this.liveGameOf(code);
    if (!game) {
      this.logger.log(`[CANAQUIZ] join refused: no live game for that code`);
      this.recordFailedJoin(userId);
      throw new NotFoundException({
        statusCode: 404,
        code: CANAQUIZ_CODE_UNKNOWN,
        message: 'No game has this code.',
      });
    }
    const repo = this.dataSource.getRepository(QuizPlayer);
    const existing = await repo.findOne({ where: { gameId: game.id, userId } });
    if (existing?.removedAt) {
      this.logger.log(
        `[CANAQUIZ] join refused: user=${userId.slice(0, 8)} was removed from game ${game.id.slice(0, 8)}`
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: CANAQUIZ_REMOVED,
        message: 'The host removed you from this game.',
      });
    }
    if (existing) {
      this.logger.debug(`[CANAQUIZ] player rejoined game ${game.id.slice(0, 8)}, same player kept`);
      return { gameId: game.id, playerId: existing.id };
    }
    this.assertJoinsOpen(game, `user=${userId.slice(0, 8)}`);
    const typed = game.pseudonyms ? this.typedPseudonym(pseudonym) : '';
    const name =
      typed || (await this.directory.displayNameOf(userId)) || CANAQUIZ_DEFAULT_PSEUDONYM;
    const inserted = await repo
      .createQueryBuilder()
      .insert()
      .values({ gameId: game.id, userId, pseudonym: name })
      .orIgnore()
      .returning('id')
      .execute();
    const fresh = (inserted.raw as { id: string }[])[0];
    if (!fresh) {
      // Two joins of the same member raced and the other won: the player is the one it made.
      this.logger.debug(`[CANAQUIZ] concurrent join of one member in game ${game.id.slice(0, 8)}`);
      const won = await repo.findOneOrFail({ where: { gameId: game.id, userId } });
      return { gameId: game.id, playerId: won.id };
    }
    this.logger.log(`[CANAQUIZ] player ${fresh.id.slice(0, 8)} joined game ${game.id.slice(0, 8)}`);
    this.publish([{ type: 'player.joined', gameId: game.id, playerId: fresh.id, name }]);
    return { gameId: game.id, playerId: fresh.id };
  }

  /**
   * A visitor with no account joins a game the host opened to guests. The pseudonym is REQUIRED (a
   * guest has no other name), and a guest is a new player each time: the token the caller then mints
   * for the returned player is the visitor's identity for the rest of the game, and the way back in
   * after a drop. Guessing codes is braked per visitor network (a class shares one address, hence a
   * higher bound than a member's).
   */
  async joinGuest(
    code: string,
    pseudonym: unknown,
    visitor: string,
    character?: unknown
  ): Promise<{ gameId: string; playerId: string }> {
    this.logger.debug(`[CANAQUIZ] guest join from ${visitor}`);
    const key = `visitor:${visitor}`;
    this.checkJoinAllowance(key, CANAQUIZ_GUEST_JOIN_FAILURES_MAX);
    const game = await this.liveGameOf(code);
    if (!game) {
      this.logger.log(`[CANAQUIZ] guest join refused: no live game for that code`);
      this.recordFailedJoin(key);
      throw new NotFoundException({
        statusCode: 404,
        code: CANAQUIZ_CODE_UNKNOWN,
        message: 'No game has this code.',
      });
    }
    if (!game.guestsAllowed) {
      this.logger.log(`[CANAQUIZ] guest join refused: game ${game.id.slice(0, 8)} is for members`);
      throw new ForbiddenException({
        statusCode: 403,
        code: CANAQUIZ_MEMBERS_ONLY,
        message: 'This game is for members.',
      });
    }
    const name = this.typedPseudonym(pseudonym);
    if (!name) {
      this.logger.log(`[CANAQUIZ] guest join refused: no pseudonym`);
      throw new BadRequestException({
        statusCode: 400,
        code: CANAQUIZ_PSEUDONYM_REQUIRED,
        message: 'A guest chooses a pseudonym.',
      });
    }
    let drawn: Record<string, number> | null = null;
    if (character !== undefined && character !== null) {
      const verdict = validateCharacter(character);
      if ('refusal' in verdict) {
        this.logger.log(
          `[CANAQUIZ] guest join refused: character ${verdict.refusal.reason} on ${String(verdict.refusal.field)}`
        );
        throw new BadRequestException({
          statusCode: 400,
          code: CANAQUIZ_CHARACTER_INVALID,
          message: 'This character is not valid.',
        });
      }
      drawn = verdict.character;
    }
    this.assertJoinsOpen(game, 'a guest');
    // ABUSE BOUNDS, never a visible player ceiling (owner, 2026-12-14). Count, admit and save run
    // ALONE per game (concurrent joins cannot all read one count and overshoot), the guests already
    // in the game are read from the database so the per-game bound survives a restart, and a save
    // that fails gives the counted unit back.
    const player = await this.guestBounds.serialized(game.id, async () => {
      // A removed guest no longer counts toward the bound. A guest has no identity: a kick ends that
      // player's session (their token reads "removed") but cannot bar a re-scan, which is a new row.
      const guestsInGame = await this.dataSource
        .getRepository(QuizPlayer)
        .count({ where: { gameId: game.id, userId: IsNull(), removedAt: IsNull() } });
      this.guestBounds.admit(visitor, game.id, guestsInGame);
      try {
        return await this.dataSource
          .getRepository(QuizPlayer)
          .save({ gameId: game.id, userId: null, pseudonym: name, character: drawn });
      } catch (e) {
        this.logger.warn(`[CANAQUIZ] guest join save failed, allowance given back: ${String(e)}`);
        this.guestBounds.release(visitor, game.id);
        throw e;
      }
    });
    this.logger.log(`[CANAQUIZ] guest ${player.id.slice(0, 8)} joined game ${game.id.slice(0, 8)}`);
    this.publish([{ type: 'player.joined', gameId: game.id, playerId: player.id, name }]);
    return { gameId: game.id, playerId: player.id };
  }

  /** A closed lobby refuses a new player with a typed 409. */
  private assertJoinsOpen(game: QuizGame, who: string): void {
    if (!game.joinsClosed) return;
    this.logger.log(
      `[CANAQUIZ] join refused: ${who}, game ${game.id.slice(0, 8)} closed its lobby`
    );
    throw refusal(CANAQUIZ_JOINS_CLOSED, 'The host closed this game to new players.');
  }

  /** Host: opens or closes the lobby to NEW players (a player already in may still rejoin). */
  async setJoinsOpen(gameId: string, userId: string, open: boolean): Promise<GameState> {
    return this.transition(gameId, userId, 'joins', async (_m, game) => {
      game.joinsClosed = !open;
      this.logger.log(
        `[CANAQUIZ] game ${game.id.slice(0, 8)} ${open ? 'opens' : 'closes'} its lobby`
      );
    });
  }

  /**
   * Host: removes a player from the game, in the lobby or under way (slice 4: moderation must reach a
   * player whose pseudonym or answers offend mid-game; the ranking is derived from state on every read,
   * so the others' ranks simply close up). Only a FINISHED game refuses. The row stays, marked, so the
   * removed phone reads "removed" instead of an error; the player counts and ranks nowhere, their
   * answers count in no reveal or result, and they cannot rejoin or answer.
   */
  async removePlayer(gameId: string, userId: string, playerId: string): Promise<GameState> {
    return this.transition(gameId, userId, 'remove', async (m, game, events) => {
      if (game.status === 'finished') throw this.badState(game, 'remove a player from');
      const res = await m.query(
        `UPDATE quiz_players SET "removedAt" = $3
           WHERE "gameId" = $1 AND "id" = $2 AND "removedAt" IS NULL`,
        [game.id, playerId, this.now()]
      );
      const n = Array.isArray(res) ? (res[1] as number) : 0;
      if (!n) {
        this.logger.log(
          `[CANAQUIZ] remove refused: no such player ${playerId.slice(0, 8)} in game ${game.id.slice(0, 8)}`
        );
        throw new NotFoundException(playerNotFoundBody());
      }
      this.logger.log(
        `[CANAQUIZ] player ${playerId.slice(0, 8)} removed from game ${game.id.slice(0, 8)}`
      );
      events.push({ type: 'player.removed', gameId: game.id, playerId });
    });
  }

  /**
   * Per-key brake on guessing a 6-digit code: `max` failed joins inside the window and the next attempt
   * is a typed 429 until the oldest failure leaves it. The key is a member's id or a visitor's
   * network. Held in this process (a sliding window on the injected clock).
   */
  private checkJoinAllowance(userId: string, max: number): void {
    const cutoff = this.clock.now() - CANAQUIZ_JOIN_FAILURES_WINDOW_MS;
    const recent = (this.failedJoins.get(userId) ?? []).filter((at) => at > cutoff);
    if (recent.length === 0) this.failedJoins.delete(userId);
    else this.failedJoins.set(userId, recent);
    if (recent.length >= max) {
      this.logger.warn(
        `[CANAQUIZ] join limited: ${userId.startsWith('visitor:') ? userId : `user=${userId.slice(0, 8)}`} guessed too often`
      );
      throw new HttpException(
        {
          statusCode: 429,
          code: CANAQUIZ_JOIN_LIMITED,
          message: 'Too many wrong codes, wait a moment.',
        },
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
  }

  /**
   * Records one failed guess and sweeps EVERY key's stale entries on the way, so the map holds
   * only keys that failed inside the window: its size is bounded by the failures of one window,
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
   * Host: hides (or shows again) a player's PSEUDONYM. A hidden name reaches no other client, no
   * ranking, no podium and no result: it is masked in ONE place, `rankPlayers`, which every list is
   * built from. The player still sees their own name, keeps playing and keeps their points. Allowed in
   * any state of a game; a player who is not in this game is a 404.
   */
  async setNameHidden(
    gameId: string,
    userId: string,
    playerId: string,
    hidden: boolean
  ): Promise<GameState> {
    return this.transition(gameId, userId, 'name-hidden', async (m, game, events) => {
      const res = await m.query(
        `UPDATE quiz_players SET "nameHiddenAt" = $3
           WHERE "gameId" = $1 AND "id" = $2`,
        [game.id, playerId, hidden ? this.now() : null]
      );
      const n = Array.isArray(res) ? (res[1] as number) : 0;
      if (!n) {
        this.logger.log(
          `[CANAQUIZ] hide-name refused: no such player ${playerId.slice(0, 8)} in game ${game.id.slice(0, 8)}`
        );
        throw new NotFoundException(playerNotFoundBody());
      }
      this.logger.log(
        `[CANAQUIZ] pseudonym of player ${playerId.slice(0, 8)} ${hidden ? 'hidden' : 'shown again'} in game ${game.id.slice(0, 8)}`
      );
      events.push({ type: 'moderation.changed', gameId: game.id });
    });
  }

  /**
   * Host: hides a typed answer's TEXT, for every player who typed that exact spelling on that
   * question. The text then reaches no list (the host's own spellings included) and no result; the
   * points it earned stay (hiding is about what is shown, never about what was scored). A spelling
   * nobody typed is a 404.
   */
  async hideTypedText(
    gameId: string,
    userId: string,
    questionIndex: unknown,
    text: unknown
  ): Promise<GameState> {
    return this.transition(gameId, userId, 'hide-text', async (m, game, events) => {
      const spelling = typeof text === 'string' ? text.trim() : '';
      if (!Number.isInteger(questionIndex) || !spelling) {
        this.logger.log(`[CANAQUIZ] hide-text refused: malformed request`);
        throw new BadRequestException({
          statusCode: 400,
          code: CANAQUIZ_ANSWER_INVALID,
          message: 'A question and a text are required.',
        });
      }
      if (game.status !== 'reveal' || game.currentIndex !== questionIndex) {
        this.logger.log(
          `[CANAQUIZ] hide-text refused: game ${game.id.slice(0, 8)} is ${game.status} on question ${game.currentIndex}, not the reveal of ${String(questionIndex)}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: CANAQUIZ_BAD_STATE,
          message: 'A typed text is hidden during the reveal of its question.',
        });
      }
      const res = await m.query(
        `UPDATE quiz_answers SET "textHiddenAt" = $4
           WHERE "gameId" = $1 AND "questionIndex" = $2 AND btrim("answer"->>'text') = $3
             AND "textHiddenAt" IS NULL`,
        [game.id, questionIndex, spelling, this.now()]
      );
      const n = Array.isArray(res) ? (res[1] as number) : 0;
      if (!n) {
        const already = await m.query(
          `SELECT 1 FROM quiz_answers
             WHERE "gameId" = $1 AND "questionIndex" = $2 AND btrim("answer"->>'text') = $3
               AND "textHiddenAt" IS NOT NULL LIMIT 1`,
          [game.id, questionIndex, spelling]
        );
        if (Array.isArray(already) && already.length > 0) {
          this.logger.log(
            `[CANAQUIZ] hide-text: already hidden on question ${String(questionIndex)} of game ${game.id.slice(0, 8)}, nothing to do`
          );
          return;
        }
        this.logger.log(
          `[CANAQUIZ] hide-text refused: nobody typed that on question ${String(questionIndex)} of game ${game.id.slice(0, 8)}`
        );
        throw new NotFoundException(answerNotFoundBody());
      }
      this.logger.log(
        `[CANAQUIZ] ${n} typed answer(s) hidden on question ${String(questionIndex)} of game ${game.id.slice(0, 8)}`
      );
      events.push({ type: 'moderation.changed', gameId: game.id });
    });
  }

  /**
   * A player answers the open question. IDEMPOTENT by (game, question, player): a second answer to the
   * same question changes nothing and returns the first's points. The server measures the time; after
   * the limit the question is closed and the answer refused (the player gets 0 for it).
   */
  async answer(
    gameId: string,
    who: GameActor,
    questionIndex: unknown,
    raw: unknown
  ): Promise<{ accepted: true; duplicate: boolean }> {
    this.logger.debug(`[CANAQUIZ] answer game=${gameId.slice(0, 8)} by ${actorLabel(who)}`);
    await this.settle(gameId);
    const outcome = await this.dataSource.transaction(async (m) => {
      const game = await m.getRepository(QuizGame).findOne({
        where: { id: gameId },
        lock: { mode: 'pessimistic_read' },
      });
      const player = game ? await playerOf(m, gameId, who) : null;
      if (!game || !player || player.removedAt) {
        this.logger.log(
          `[CANAQUIZ] answer refused: ${actorLabel(who)} is no player of ${gameId.slice(0, 8)}`
        );
        throw new NotFoundException({
          statusCode: 404,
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
        now.getTime() >= game.questionOpenedAt.getTime() && // not during the 3-2-1 count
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
          statusCode: 400,
          code: CANAQUIZ_ANSWER_INVALID,
          message: 'Invalid answer.',
        });
      }
      const openedAt = game.questionOpenedAt as Date;
      const elapsedMs = Math.max(0, now.getTime() - openedAt.getTime());
      const limitMs = (q.timeLimitSec ?? 0) * 1000;
      const points =
        judged.correct === true && isScoredKind(q.kind)
          ? judged.accuracy === undefined
            ? scoreAnswer(q.points, elapsedMs, limitMs)
            : scoreSlider(q.points, judged.accuracy, elapsedMs, limitMs)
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
    // After the commit, like every event: the host's counter moves on a stored answer only.
    if (!outcome.duplicate) this.publish([{ type: 'answer.received', gameId }]);
    return outcome;
  }

  /**
   * The state a caller sees: the host, or a player. Anyone else gets 404. Closes the open question
   * first when its time is over, so every reader sees the same transition whoever asks first.
   */
  async stateFor(gameId: string, who: GameActor): Promise<GameState> {
    this.logger.debug(`[CANAQUIZ] state game=${gameId.slice(0, 8)} for ${actorLabel(who)}`);
    await this.settle(gameId);
    return this.buildState(this.dataSource.manager, gameId, who);
  }

  /**
   * Host only: the results of a FINISHED game (per-question detail and the ranking), 404 for anyone
   * else and 409 before the game is over. Built by {@link buildResults}, where hidden text is left out.
   */
  async resultsFor(gameId: string, userId: string): Promise<GameResults> {
    this.logger.debug(
      `[CANAQUIZ] results game=${gameId.slice(0, 8)} by user=${userId.slice(0, 8)}`
    );
    const m = this.dataSource.manager;
    const game = await m.getRepository(QuizGame).findOne({ where: { id: gameId } });
    if (!game || game.hostId !== userId) {
      this.logger.log(
        `[CANAQUIZ] results refused: user=${userId.slice(0, 8)} does not host ${gameId.slice(0, 8)}, answered 404`
      );
      throw new NotFoundException(gameNotFoundBody());
    }
    if (game.status !== 'finished') {
      this.logger.log(`[CANAQUIZ] results refused: game ${gameId.slice(0, 8)} is ${game.status}`);
      throw this.badState(game, 'read the results of');
    }
    const players = await m.getRepository(QuizPlayer).find({ where: { gameId } });
    const present = new Set(players.filter((p) => !p.removedAt).map((p) => p.id));
    const rows = await m.getRepository(QuizAnswer).find({ where: { gameId } });
    const byQuestion: RevealAnswer[][] = game.questions.map(() => []);
    for (const a of rows) {
      if (!present.has(a.playerId) || !byQuestion[a.questionIndex]) continue;
      byQuestion[a.questionIndex].push({
        playerId: a.playerId,
        answer: a.answer,
        correct: a.correct,
        points: a.points,
        textHidden: !!a.textHiddenAt,
      });
    }
    return buildResults(game.questions, byQuestion, rankedFrom(players));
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
        throw new NotFoundException(gameNotFoundBody());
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
    const timed = q.kind !== 'slide' && !!q.timeLimitSec;
    // A timed question opens for answers after the 3-2-1 count: `openedAt` is that future instant, the
    // clients derive the count from `serverNow < openedAt`, and scoring and the limit both measure
    // from it, so no player pays for the count. A slide has no timer and no count.
    const openedAt = timed ? new Date(now.getTime() + CANAQUIZ_COUNTDOWN_MS) : now;
    game.status = 'question';
    game.currentIndex = index;
    game.questionOpenedAt = openedAt;
    game.questionClosesAt = timed
      ? new Date(openedAt.getTime() + (q.timeLimitSec as number) * 1000)
      : null;
    this.logger.log(`[CANAQUIZ] game ${game.id.slice(0, 8)} opens question ${index} (${q.kind})`);
    events.push({
      type: 'question.opened',
      gameId: game.id,
      index,
      openedAt,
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
    const [allAnswers, everyone] = await Promise.all([
      m.getRepository(QuizAnswer).find({ where: { gameId: game.id, questionIndex: index } }),
      m.getRepository(QuizPlayer).find({ where: { gameId: game.id } }),
    ]);
    const players = everyone.filter((p) => !p.removedAt);
    const present = new Set(players.map((p) => p.id));
    const answers = allAnswers.filter((a) => present.has(a.playerId));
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
    events.push({
      type: 'game.finished',
      gameId: game.id,
      podium: topOf(ranked ?? [], CANAQUIZ_PODIUM_SIZE),
    });
  }

  private async rankedOf(m: EntityManager, gameId: string): Promise<RankedPlayer[]> {
    return rankedFrom(await m.getRepository(QuizPlayer).find({ where: { gameId } }));
  }

  private async buildState(m: EntityManager, gameId: string, who: GameActor): Promise<GameState> {
    const game = await m.getRepository(QuizGame).findOne({ where: { id: gameId } });
    const player = await playerOf(m, gameId, who);
    const isHost = typeof who === 'string' && game?.hostId === who;
    if (!game || (!isHost && !player)) {
      this.logger.log(
        `[CANAQUIZ] state refused: ${actorLabel(who)} is neither host nor player, answered 404`
      );
      throw new NotFoundException(gameNotFoundBody());
    }
    const q = game.currentIndex >= 0 ? game.questions[game.currentIndex] : undefined;
    const showQuestion = q && (game.status === 'question' || game.status === 'reveal');
    if (!isHost && player?.removedAt) {
      // A removed phone learns it was removed and nothing else: no question, reveal or ranking.
      this.logger.log(
        `[CANAQUIZ] state: ${actorLabel(who)} was removed from game ${gameId.slice(0, 8)}, minimal state`
      );
      return {
        gameId,
        status: game.status,
        mode: game.mode,
        isHost: false,
        index: -1,
        questionCount: game.questions.length,
        serverNow: this.now().toISOString(),
        openedAt: null,
        closesAt: null,
        question: null,
        reveal: null,
        ranking: null,
        playerCount: null,
        access: {
          guestsAllowed: game.guestsAllowed,
          pseudonyms: game.pseudonyms,
          joinsClosed: game.joinsClosed,
        },
        characters: {},
        me: {
          playerId: player.id,
          name: player.pseudonym,
          answered: false,
          removed: true,
          result: null,
        },
      };
    }
    const everyone = await m.getRepository(QuizPlayer).find({ where: { gameId } });
    const ranked = rankedFrom(everyone);
    const present = new Set(everyone.filter((p) => !p.removedAt).map((p) => p.id));
    let reveal: RevealView | null = null;
    let result: NonNullable<GameState['me']>['result'] = null;
    let answeredCount: number | undefined;
    let answered = false;
    let answers: QuizAnswer[] = [];
    if (q && game.status !== 'lobby') {
      answers = (
        await m
          .getRepository(QuizAnswer)
          .find({ where: { gameId, questionIndex: game.currentIndex } })
      ).filter((a) => present.has(a.playerId));
      answered = !!player && answers.some((a) => a.playerId === player.id);
      if (isHost && game.status === 'question') answeredCount = answers.length;
      if (game.status === 'reveal') {
        reveal = buildReveal(
          game.currentIndex,
          q,
          answers.map((a) => ({
            playerId: a.playerId,
            answer: a.answer,
            correct: a.correct,
            points: a.points,
            textHidden: !!a.textHiddenAt,
          })),
          isHost
        );
        const mine = answers.find((a) => a.playerId === player?.id);
        if (player) {
          result = {
            correct: mine?.correct ?? (isScoredKind(q.kind) ? false : null),
            gained: mine?.points ?? 0,
            streak: player.streak,
            answerMs: mine ? mine.elapsedMs : null,
            choices: Array.isArray(mine?.answer?.choices)
              ? (mine.answer.choices as number[])
              : null,
          };
        }
      }
    }
    const showRanking = game.status === 'ranking' || game.status === 'finished';
    // The ranking follows the reveal of the current question: each row carries what that question
    // earned, which the client draws as "+N" (the totals already include it).
    const gains = new Map(answers.map((a) => [a.playerId, a.points]));
    const top = showRanking
      ? topOf(ranked).map((r) =>
          game.status === 'ranking' ? { ...r, gain: gains.get(r.playerId) ?? 0 } : r
        )
      : [];
    const lobbyPlayers =
      isHost && game.status !== 'finished'
        ? ranked.map((p) => ({
            playerId: p.playerId,
            name: p.name,
            ...(p.nameHidden ? { nameHidden: true as const } : {}),
          }))
        : undefined;
    const shown = new Set<string>([
      ...top.map((p) => p.playerId),
      ...(lobbyPlayers ?? []).map((p) => p.playerId),
      ...(player ? [player.id] : []),
    ]);
    const characters = Object.fromEntries(await this.directory.charactersOf([...shown]));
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
      ranking: showRanking ? { top, me: player ? standingOf(ranked, player.id) : null } : null,
      playerCount: isHost || game.status === 'lobby' ? ranked.length : null,
      ...(answeredCount === undefined ? {} : { answeredCount }),
      access: {
        guestsAllowed: game.guestsAllowed,
        pseudonyms: game.pseudonyms,
        joinsClosed: game.joinsClosed,
      },
      ...(lobbyPlayers ? { lobbyPlayers } : {}),
      characters,
      me: player
        ? {
            playerId: player.id,
            name: player.pseudonym,
            answered,
            removed: player.removedAt !== null,
            result,
          }
        : null,
    };
  }
}
