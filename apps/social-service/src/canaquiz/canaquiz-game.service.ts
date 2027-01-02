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
  CANAQUIZ_BRAINSTORM_REWARD,
  CANAQUIZ_EMPTY_QUIZ,
  CANAQUIZ_IDEA_UNKNOWN,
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
import { AnswerWindowCache } from './canaquiz-answer-window';
import { NextBatch } from './canaquiz-state-batch';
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
import {
  awardsPoints,
  isScoredKind,
  judgeAnswer,
  scoreAnswer,
  scoreSlider,
} from './canaquiz-scoring';
import {
  autoGroup,
  brainstormReveal,
  hostViewIsStale,
  groupsOf,
  ideaKey,
  judgeIdeas,
  judgeVotes,
  topGroups,
  type BrainstormReveal,
  type IdeaRow,
} from './canaquiz-brainstorm';
import { type GameQuestion, QuizGame } from './entities/quiz-game.entity';
import { QuizAnswer } from './entities/quiz-answer.entity';
import { QuizIdea } from './entities/quiz-idea.entity';
import { QuizIdeaVote } from './entities/quiz-idea-vote.entity';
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
  /** Host only: how many answered the open question (a brainstorm: the current step's). */
  answeredCount?: number;
  /** A brainstorm question in its collect, group or vote step (and only then). */
  brainstorm?: BrainstormState;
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

/** What a client draws of an open brainstorm: the step, and what that step lets the caller see. */
export interface BrainstormState {
  phase: 'collect' | 'group' | 'vote';
  /** Collect: the caller's own ideas once sent. */
  myIdeas?: string[];
  /** Host, collect and group: how many ideas exist so far. */
  ideaCount?: number;
  /** Host, group step only: every group with its ideas (a hidden idea is listed, marked, so it can be shown again). */
  groups?: { groupId: number; ideas: { ideaId: string; text: string; hidden: boolean }[] }[];
  /** Vote step, everyone: the groups to choose among; `mine` marks a group only the caller wrote (it takes no vote). */
  choices?: { groupId: number; text: string; ideaCount: number; mine: boolean }[];
}

/**
 * Everything the screens of one game are drawn from, loaded ONCE for all the readers of a batch (see
 * {@link NextBatch}). Per-caller facts (who they are, their own result) are derived from it in memory.
 */
interface GameSnapshot {
  game: QuizGame | null;
  /** Every player row, removed ones included (a removed phone must learn it was removed). */
  players: QuizPlayer[];
  /** The ranking of the players still in, computed once for the batch. */
  ranked: RankedPlayer[];
  /** The current question's answers, of players still in; empty in the lobby. */
  answers: QuizAnswer[];
  /** An open brainstorm's ideas and votes. */
  brainstormRows: {
    ideas: IdeaRow[];
    votes: { playerId: string; groupId: number }[];
  } | null;
  /** The reveal of the current question, as the host or a player sees it; null outside `reveal`. */
  reveal: { host: RevealView; player: RevealView } | null;
  /** The stored character spec of every player that has one. */
  characters: Map<string, unknown>;
}

/**
 * Who is calling: a member (their account id) or a guest (the player id their token names). A guest
 * is never a host and is found by player id, not by account.
 */
export type GameActor = string | { guestPlayerId: string };

/** How many (game, actor) pairs known to be in their game are remembered. */
const MEMBERSHIP_CACHE_MAX = 5000;

/** A short label for the logs, never the whole id. */
function actorLabel(who: GameActor): string {
  return typeof who === 'string'
    ? `user=${who.slice(0, 8)}`
    : `guest=${who.guestPlayerId.slice(0, 8)}`;
}

/**
 * The advisory key of a game's ANSWER FENCE: one text per game, hashed to 64 bits by Postgres. A
 * collision between two games would only make them share a fence (slower, never wrong). Lower-cased:
 * Postgres reads a uuid in any case but hashes the TEXT, so an id as typed in a URL must not open a
 * second fence beside the closers'.
 */
function fenceKey(gameId: string): string {
  return `canaquiz-answers:${gameId.toLowerCase()}`;
}

/**
 * A player's answer enters the fence SHARED, to the end of its transaction. Why a fence and not a
 * `FOR SHARE` on the game row (load runs of 2026-12-31 and 2027-01-01): a hundred answers
 * share-locking one row build a MultiXact and queue on its SLRU, while shared advisory locks are
 * plain lock-manager counters. PROOF that no answer is lost or late: a closer
 * ({@link lockAnswersExclusive}) conflicts with every shared holder, and a transaction's advisory
 * lock is released only at its COMMIT. So (a) an answer that took the fence first COMMITS before the
 * closer gets it, and the closer then counts it; (b) an answer that comes second waits for the
 * closer's commit, and its PLAIN read of the game (a new READ COMMITTED statement) sees the closed
 * question and refuses. There is no third case and nothing is healed afterwards. Lock order is
 * always fence, then game row, then player rows, so it cannot deadlock.
 */
export async function lockAnswersShared(m: EntityManager, gameId: string): Promise<void> {
  await m.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [fenceKey(gameId)]);
}

/** A closer (timeout, host action) takes the fence EXCLUSIVE before it locks the game row. */
export async function lockAnswersExclusive(m: EntityManager, gameId: string): Promise<void> {
  await m.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [fenceKey(gameId)]);
}

/** What a judged answer earns at `elapsedMs` after the question opened (0 unless right and scored). */
function pointsOf(
  q: { kind: string; points: number; timeLimitSec: number | null },
  judged: { correct: boolean | null; accuracy?: number },
  elapsedMs: number
): number {
  if (judged.correct !== true || !isScoredKind(q.kind)) return 0;
  const limitMs = (q.timeLimitSec ?? 0) * 1000;
  return judged.accuracy === undefined
    ? scoreAnswer(q.points, elapsedMs, limitMs)
    : scoreSlider(q.points, judged.accuracy, elapsedMs, limitMs);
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
  /** The open question of each live game, so a room's answers cost one game read (see the cache). */
  private readonly answerWindows: AnswerWindowCache;
  /** One load of a game's data for all the screens asking at once (see {@link NextBatch}). */
  private readonly snapshots = new NextBatch<GameSnapshot>((id) => this.loadSnapshot(id));
  /**
   * The (game, actor) pairs seen in their game. NEVER AUTHORITATIVE: a yes can go stale (an account
   * erasure deletes player rows and rewrites `hostId`). {@link renderState} is the check, on the rows
   * of the load; this only decides whether a load is worth starting. Only a yes is kept, bounded,
   * oldest out.
   */
  private readonly inGame = new Set<string>();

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
    this.answerWindows = new AnswerWindowCache((id) =>
      this.gameRepo.findOne({
        where: { id },
        select: {
          id: true,
          status: true,
          currentIndex: true,
          questionOpenedAt: true,
          questions: true,
        },
      })
    );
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
    // A closer like any other: the exclusive answer fence of each game, taken in id order (no two
    // retirements can deadlock), then the same predicate is re-checked by the UPDATE itself.
    const stale = await m.query(
      `SELECT "id" FROM quiz_games WHERE "status" <> 'finished' AND "updatedAt" < $1 ORDER BY "id"`,
      [cutoff]
    );
    const ids: string[] = Array.isArray(stale) ? stale.map((r: { id: string }) => r.id) : [];
    if (ids.length === 0) return;
    for (const id of ids) await lockAnswersExclusive(m, id);
    const res = await m.query(
      `UPDATE quiz_games SET "status" = 'finished', "finishedAt" = $1, "updatedAt" = $1
       WHERE "id" = ANY($3::uuid[]) AND "status" <> 'finished' AND "updatedAt" < $2`,
      [now, cutoff, ids]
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
  async next(gameId: string, userId: string, from: string, phase?: string): Promise<GameState> {
    return this.transition(gameId, userId, 'next', async (m, game, events) => {
      // The host names the state it saw (REQUIRED): a timer that closed the question between the click
      // and the server must not make the click skip a reveal nobody looked at.
      if (hostViewIsStale(from, phase, game.status, game.phase)) throw this.badState(game, 'next');
      const q = game.questions[game.currentIndex];
      switch (game.status) {
        case 'question':
          if (q.kind === 'slide') return this.advance(game, events);
          if (q.kind === 'brainstorm' && game.phase === 'collect') {
            await this.closeCollect(m, game, events);
            return;
          }
          if (q.kind === 'brainstorm' && game.phase === 'group') {
            this.openVote(game, events);
            return;
          }
          await this.closeQuestion(m, game, events);
          return;
        case 'reveal':
          if (!awardsPoints(q.kind)) return this.advance(game, events);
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
    const fast = await this.answerInOneCall(gameId, who, questionIndex, raw);
    if (fast) {
      if (!fast.duplicate) this.publish([{ type: 'answer.received', gameId }]);
      return fast;
    }
    await this.settle(gameId);
    const outcome = await this.dataSource.transaction(async (m) => {
      // THE FENCE, not a row lock: a shared advisory lock on the game, held to COMMIT. A closer
      // (`settle`, a host action) takes the exclusive one first, so it waits for every answer in
      // flight, and an answer that arrives after it waits for the closer's COMMIT. The game is then
      // read PLAIN (a new statement, so it sees that commit): see `lockAnswersShared`.
      await lockAnswersShared(m, gameId);
      const game = await m.getRepository(QuizGame).findOne({ where: { id: gameId } });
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
      if (q.kind === 'brainstorm') return this.answerBrainstorm(m, game, player, raw, now);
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
      const points = pointsOf(q, judged, elapsedMs);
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
   * THE HOT PATH of an answer: one round trip, one pooled connection held for it. Judges the answer in
   * memory from the cached window of the question, then `canaquiz_record_answer` (migration 275) takes
   * the shared fence, checks the player and the open window and inserts, in one statement. Returns
   * null whenever the full path must decide: a kind it does not carry (slide, brainstorm), an answer
   * that does not fit (the full path answers 400 or "duplicate"), or a refusal from the database (no
   * player, not the open question, closed). That is not a fallback for a failure: those are the
   * refusals, and only the full path reads the game to say which one and to close an expired question.
   * A database error is NOT caught here: it is the answer's error.
   */
  private async answerInOneCall(
    gameId: string,
    who: GameActor,
    questionIndex: unknown,
    raw: unknown
  ): Promise<{ accepted: true; duplicate: boolean } | null> {
    if (typeof questionIndex !== 'number' || !Number.isInteger(questionIndex)) return null;
    const window = await this.answerWindows.of(gameId, questionIndex);
    const q = window?.questions[questionIndex];
    if (!window || !q || q.kind === 'slide' || q.kind === 'brainstorm') return null;
    const judged = judgeAnswer(q, raw);
    if (!judged) return null;
    const now = this.now();
    const elapsedMs = Math.max(0, now.getTime() - window.openedAt.getTime());
    const points = pointsOf(q, judged, elapsedMs);
    const rows: { r: string }[] = await this.dataSource.query(
      `SELECT canaquiz_record_answer($1::text, $2::uuid, $3::uuid, $4::text, $5::int, $6::timestamptz,
                                     $7::timestamptz, $8::jsonb, $9::boolean, $10::int, $11::int) AS r`,
      [
        fenceKey(gameId),
        gameId,
        typeof who === 'string' ? null : who.guestPlayerId,
        typeof who === 'string' ? who : null,
        questionIndex,
        window.openedAt,
        now,
        JSON.stringify(judged.answer),
        judged.correct,
        points,
        elapsedMs,
      ]
    );
    const result = rows[0]?.r;
    if (result === 'stored' || result === 'duplicate') {
      if (result === 'duplicate') {
        this.logger.debug(
          `[CANAQUIZ] duplicate answer ignored (game ${gameId.slice(0, 8)}, question ${questionIndex})`
        );
      }
      return { accepted: true, duplicate: result === 'duplicate' };
    }
    this.logger.log(
      `[CANAQUIZ] answer not stored by the one-call path (${String(result)}): full path decides, game ${gameId.slice(0, 8)}`
    );
    this.answerWindows.forget(gameId);
    return null;
  }

  /**
   * A player's contribution to a brainstorm: their ideas (collect step, ONE send, up to 5) or their
   * votes (vote step, ONE send, up to 3 groups). Idempotent like every answer: a second send of the
   * same step changes nothing. Runs inside `answer`'s transaction, under the game's shared answer fence, so a
   * step cannot close between the check and the insert.
   */
  private async answerBrainstorm(
    m: EntityManager,
    game: QuizGame,
    player: QuizPlayer,
    raw: unknown,
    now: Date
  ): Promise<{ accepted: true; duplicate: boolean }> {
    const questionIndex = game.currentIndex;
    const invalid = (why: string) => {
      this.logger.log(`[CANAQUIZ] brainstorm answer refused: ${why}`);
      return new BadRequestException({
        statusCode: 400,
        code: CANAQUIZ_ANSWER_INVALID,
        message: 'Invalid answer.',
      });
    };
    if (game.phase === 'vote') {
      const groupIds = judgeVotes(raw);
      if (!groupIds) throw invalid('votes do not fit');
      // Serialise this player's votes on THEIR row: answer() holds only the shared answer fence, so two
      // concurrent sends of disjoint groups would both pass the read below and exceed 3 votes. The
      // row lock makes the second wait, then see the first's votes and be a duplicate.
      await m.query(`SELECT 1 FROM quiz_players WHERE "id" = $1 FOR UPDATE`, [player.id]);
      const voted = await m
        .getRepository(QuizIdeaVote)
        .exists({ where: { gameId: game.id, questionIndex, playerId: player.id } });
      if (voted) {
        this.logger.debug(`[CANAQUIZ] duplicate vote ignored (game ${game.id.slice(0, 8)})`);
        return { accepted: true, duplicate: true };
      }
      const groups = groupsOf(await this.ideasOf(m, game.id, questionIndex));
      // A group only the voter wrote takes no vote from them: nobody votes for their own idea alone.
      const allowed = new Set(
        groups
          .filter((g) => !(g.authors.length === 1 && g.authors[0] === player.id))
          .map((g) => g.groupId)
      );
      if (!groupIds.every((g) => allowed.has(g))) throw invalid('a vote names no votable group');
      await m
        .getRepository(QuizIdeaVote)
        .createQueryBuilder()
        .insert()
        .values(
          groupIds.map((groupId) => ({
            gameId: game.id,
            questionIndex,
            playerId: player.id,
            groupId,
            createdAt: now,
          }))
        )
        .orIgnore()
        .execute();
      return { accepted: true, duplicate: false };
    }
    const texts = judgeIdeas(raw);
    if (!texts) throw invalid('ideas do not fit');
    const marker = await m
      .getRepository(QuizAnswer)
      .createQueryBuilder()
      .insert()
      .values({
        gameId: game.id,
        questionIndex,
        playerId: player.id,
        answer: { ideas: texts.length },
        correct: null,
        points: 0,
        elapsedMs: Math.max(0, now.getTime() - (game.questionOpenedAt as Date).getTime()),
        answeredAt: now,
      })
      .orIgnore()
      .returning('id')
      .execute();
    if ((marker.raw as unknown[]).length === 0) {
      this.logger.debug(`[CANAQUIZ] duplicate ideas ignored (game ${game.id.slice(0, 8)})`);
      return { accepted: true, duplicate: true };
    }
    await m
      .getRepository(QuizIdea)
      .createQueryBuilder()
      .insert()
      .values(
        texts.map((text, i) => ({
          gameId: game.id,
          questionIndex,
          playerId: player.id,
          text,
          groupId: 0,
          createdAt: new Date(now.getTime() + i),
        }))
      )
      .execute();
    return { accepted: true, duplicate: false };
  }

  /**
   * The ideas of one brainstorm, oldest first, without those of a removed player. `all` keeps the
   * hidden ones (the host's group step lists them so they can be shown again); otherwise they are
   * flagged and the pure helpers leave them out.
   */
  private async ideasOf(
    m: EntityManager,
    gameId: string,
    questionIndex: number
  ): Promise<IdeaRow[]> {
    const rows: {
      id: string;
      playerId: string;
      text: string;
      groupId: number;
      hiddenAt: Date | null;
    }[] = await m.query(
      `SELECT i."id", i."playerId", i."text", i."groupId", i."hiddenAt"
         FROM quiz_ideas i JOIN quiz_players p ON p."id" = i."playerId"
        WHERE i."gameId" = $1 AND i."questionIndex" = $2 AND p."removedAt" IS NULL
        ORDER BY i."createdAt", i."id"`,
      [gameId, questionIndex]
    );
    return rows.map((r) => ({
      id: r.id,
      playerId: r.playerId,
      text: r.text,
      groupId: r.groupId,
      hidden: r.hiddenAt !== null,
    }));
  }

  /** The votes of one brainstorm, without those of a removed player. */
  private async votesOf(
    m: EntityManager,
    gameId: string,
    questionIndex: number
  ): Promise<{ playerId: string; groupId: number }[]> {
    return m.query(
      `SELECT v."playerId", v."groupId" FROM quiz_idea_votes v
         JOIN quiz_players p ON p."id" = v."playerId"
        WHERE v."gameId" = $1 AND v."questionIndex" = $2 AND p."removedAt" IS NULL`,
      [gameId, questionIndex]
    );
  }

  /**
   * Host, group step: moves an idea to another group (`groupId` of an existing one, or null for a
   * group of its own) and/or hides it (or shows it again). Anything outside the group step of a
   * brainstorm is a 409; an idea or group of another question is a 404.
   */
  async editIdea(
    gameId: string,
    userId: string,
    ideaId: string,
    edit: { groupId?: unknown; hidden?: unknown }
  ): Promise<GameState> {
    return this.transition(gameId, userId, 'idea-edit', async (m, game, events) => {
      const q = game.questions[game.currentIndex];
      if (game.status !== 'question' || q?.kind !== 'brainstorm' || game.phase !== 'group') {
        throw this.badState(game, 'edit an idea of');
      }
      const ideas = await this.ideasOf(m, game.id, game.currentIndex);
      const idea = ideas.find((i) => i.id === ideaId);
      if (!idea) {
        this.logger.log(
          `[CANAQUIZ] idea edit refused: no idea ${ideaId.slice(0, 8)} in the group step`
        );
        throw new NotFoundException({
          statusCode: 404,
          code: CANAQUIZ_IDEA_UNKNOWN,
          message: 'No such idea.',
        });
      }
      const hasGroup = edit.groupId !== undefined;
      const hasHidden = edit.hidden !== undefined;
      if (!hasGroup && !hasHidden) {
        throw new BadRequestException({
          statusCode: 400,
          code: CANAQUIZ_ANSWER_INVALID,
          message: 'A group or a hidden flag is required.',
        });
      }
      let groupId = idea.groupId;
      if (hasGroup) {
        if (edit.groupId === null) {
          groupId = Math.max(...ideas.map((i) => i.groupId)) + 1;
        } else if (
          typeof edit.groupId === 'number' &&
          ideas.some((i) => i.groupId === edit.groupId)
        ) {
          groupId = edit.groupId;
        } else {
          this.logger.log(`[CANAQUIZ] idea edit refused: group is not one of the question's`);
          throw new BadRequestException({
            statusCode: 400,
            code: CANAQUIZ_ANSWER_INVALID,
            message: 'Unknown group.',
          });
        }
      }
      // `hiddenAt` is touched only when the host sent `hidden`: moving a hidden idea keeps its mark.
      await m.query(
        `UPDATE quiz_ideas SET "groupId" = $3,
           "hiddenAt" = CASE WHEN $4::boolean THEN $5::timestamptz ELSE "hiddenAt" END
         WHERE "id" = $1 AND "gameId" = $2`,
        [idea.id, game.id, groupId, hasHidden, edit.hidden === true ? this.now() : null]
      );
      this.logger.log(
        `[CANAQUIZ] idea ${idea.id.slice(0, 8)} of game ${game.id.slice(0, 8)} edited (group ${groupId}${hasHidden ? `, hidden=${String(edit.hidden === true)}` : ''})`
      );
      events.push({ type: 'moderation.changed', gameId: game.id });
    });
  }

  /**
   * Closes a brainstorm's collect step: the server groups near-identical ideas (see
   * `canaquiz-brainstorm.ts`), the question stops being timed and waits for the host in the group step.
   */
  private async closeCollect(
    m: EntityManager,
    game: QuizGame,
    events: CanaquizGameEvent[]
  ): Promise<void> {
    const ideas = await this.ideasOf(m, game.id, game.currentIndex);
    const groups = autoGroup(ideas.map((i) => ideaKey(i.text)));
    if (ideas.length > 0) {
      await m.query(
        `UPDATE quiz_ideas i SET "groupId" = v.g
           FROM unnest($1::uuid[], $2::int[]) AS v(id, g) WHERE i."id" = v.id`,
        [ideas.map((i) => i.id), groups]
      );
    }
    game.phase = 'group';
    game.questionClosesAt = null;
    this.logger.log(
      `[CANAQUIZ] game ${game.id.slice(0, 8)} brainstorm ${game.currentIndex}: ${ideas.length} ideas in ${new Set(groups).size} groups, group step`
    );
    events.push({
      type: 'brainstorm.phase',
      gameId: game.id,
      index: game.currentIndex,
      phase: 'group',
    });
  }

  /** Opens a brainstorm's vote step: timed with the question's limit, from now (no count). */
  private openVote(game: QuizGame, events: CanaquizGameEvent[]): void {
    const q = game.questions[game.currentIndex];
    const now = this.now();
    game.phase = 'vote';
    game.questionOpenedAt = now;
    game.questionClosesAt = new Date(now.getTime() + (q.timeLimitSec ?? 0) * 1000);
    this.logger.log(
      `[CANAQUIZ] game ${game.id.slice(0, 8)} brainstorm ${game.currentIndex}: vote step`
    );
    events.push({
      type: 'brainstorm.phase',
      gameId: game.id,
      index: game.currentIndex,
      phase: 'vote',
    });
  }

  /**
   * Pays a closed brainstorm: each author of one of the most voted groups earns the reward once per
   * group, added to their answer row (so the ranking's "+N" and the result read it) and to their total.
   */
  private async awardBrainstorm(m: EntityManager, game: QuizGame): Promise<void> {
    const index = game.currentIndex;
    const [ideas, votes] = await Promise.all([
      this.ideasOf(m, game.id, index),
      this.votesOf(m, game.id, index),
    ]);
    const earned = new Map<string, number>();
    for (const g of topGroups(groupsOf(ideas), votes)) {
      for (const author of g.authors) {
        earned.set(author, (earned.get(author) ?? 0) + CANAQUIZ_BRAINSTORM_REWARD);
      }
    }
    this.logger.log(
      `[CANAQUIZ] game ${game.id.slice(0, 8)} brainstorm ${index} paid: ${earned.size} author(s)`
    );
    if (earned.size === 0) return;
    const ids = [...earned.keys()];
    const pts = ids.map((id) => earned.get(id) as number);
    await m.query(
      `UPDATE quiz_answers a SET "points" = v.p
         FROM unnest($1::uuid[], $2::int[]) AS v(pid, p)
        WHERE a."gameId" = $3 AND a."questionIndex" = $4 AND a."playerId" = v.pid`,
      [ids, pts, game.id, index]
    );
    await m.query(
      `UPDATE quiz_players p SET "points" = p."points" + v.p
         FROM unnest($1::uuid[], $2::int[]) AS v(pid, p) WHERE p."id" = v.pid`,
      [ids, pts]
    );
  }

  /** The reveal data of a brainstorm question: visible ideas grouped, the votes tallied. */
  private async brainstormRevealOf(
    m: EntityManager,
    gameId: string,
    questionIndex: number
  ): Promise<BrainstormReveal> {
    const [ideas, votes] = await Promise.all([
      this.ideasOf(m, gameId, questionIndex),
      this.votesOf(m, gameId, questionIndex),
    ]);
    return brainstormReveal(ideas, votes);
  }

  /**
   * The state a caller sees: the host, or a player. Anyone else gets 404. Closes the open question
   * first when its time is over, so every reader sees the same transition whoever asks first. The
   * game's data is loaded once for all the callers asking at the same time.
   */
  async stateFor(gameId: string, who: GameActor): Promise<GameState> {
    this.logger.debug(`[CANAQUIZ] state game=${gameId.slice(0, 8)} for ${actorLabel(who)}`);
    // Before the load, not after: a stranger must not be able to make the server read a whole room.
    if (!(await this.isInGame(gameId, who))) {
      this.logger.log(
        `[CANAQUIZ] state refused: ${actorLabel(who)} is neither host nor player, answered 404`
      );
      throw new NotFoundException(gameNotFoundBody());
    }
    const snapshot = await this.snapshots.join(gameId.toLowerCase());
    return this.renderState(snapshot, gameId, who);
  }

  /** Whether `who` is the host or a player of the game: one cheap read, the first time only. */
  private async isInGame(gameId: string, who: GameActor): Promise<boolean> {
    const actor = typeof who === 'string' ? `u:${who}` : `g:${who.guestPlayerId}`;
    const key = `${gameId.toLowerCase()}:${actor}`;
    if (this.inGame.has(key)) return true;
    let found = !!(await playerOf(this.dataSource.manager, gameId, who));
    if (!found && typeof who === 'string') {
      const game = await this.gameRepo.findOne({
        where: { id: gameId },
        select: { id: true, hostId: true },
      });
      found = game?.hostId === who;
    }
    if (!found) return false;
    if (this.inGame.size >= MEMBERSHIP_CACHE_MAX) {
      const oldest = this.inGame.values().next().value;
      if (oldest !== undefined) this.inGame.delete(oldest);
    }
    this.inGame.add(key);
    return true;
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
    const brainstorms = new Map<number, BrainstormReveal>();
    for (const [index, q] of game.questions.entries()) {
      if (q.kind === 'brainstorm') {
        brainstorms.set(index, await this.brainstormRevealOf(m, gameId, index));
      }
    }
    return buildResults(game.questions, byQuestion, rankedFrom(players), brainstorms);
  }

  /**
   * Closes the open question when its timer ran out, on the server's clock. Called by every reader and
   * answerer, and by a gateway timer later: it is idempotent (a closed question is left alone).
   */
  async settle(gameId: string): Promise<void> {
    // Cheap, UNLOCKED look first: nearly every call (each answer, each state read) finds the question
    // still open or no question at all, and taking the game row's write lock for that serialised a
    // whole room's answers behind one another (measured on dev, 2026-12-31: 100 simultaneous answers
    // took 17 s, p95). Only an expired question pays for the lock, and the locked read below
    // re-checks, so two settlers still close it exactly once.
    const peek = await this.gameRepo.findOne({
      where: { id: gameId },
      select: { id: true, status: true, questionClosesAt: true },
    });
    if (!peek || !this.isExpired(peek)) return;
    await this.closeExpired(gameId);
  }

  /** Whether a game's open question ran out of time, on the server's clock. */
  private isExpired(game: Pick<QuizGame, 'status' | 'questionClosesAt'>): boolean {
    return (
      game.status === 'question' &&
      !!game.questionClosesAt &&
      this.clock.now() > game.questionClosesAt.getTime()
    );
  }

  /** The locked half of {@link settle}: re-checks under the fence, so it closes exactly once. */
  private async closeExpired(gameId: string): Promise<void> {
    this.logger.debug(`[CANAQUIZ] settle: question of game ${gameId.slice(0, 8)} is over, locking`);
    const events: CanaquizGameEvent[] = [];
    await this.dataSource.transaction(async (m) => {
      await lockAnswersExclusive(m, gameId);
      const game = await m
        .getRepository(QuizGame)
        .findOne({ where: { id: gameId }, lock: { mode: 'pessimistic_write' } });
      if (!game || !this.isExpired(game)) return;
      this.logger.log(
        `[CANAQUIZ] question ${game.currentIndex} of game ${gameId.slice(0, 8)} timed out, closing`
      );
      if (game.questions[game.currentIndex]?.kind === 'brainstorm' && game.phase === 'collect') {
        // The collect step timed out: the question goes on to the group step, not to its reveal.
        await this.closeCollect(m, game, events);
      } else {
        await this.closeQuestion(m, game, events);
      }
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
      await lockAnswersExclusive(m, gameId);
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
    return this.stateFor(gameId, userId);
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
    // A brainstorm opens in its collect step; every other kind has no step.
    game.phase = q.kind === 'brainstorm' ? 'collect' : null;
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
   * Runs under the game's exclusive answer fence, so the answers it counts are the answers there will ever be.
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
    if (q.kind === 'brainstorm') await this.awardBrainstorm(m, game);
    game.status = 'reveal';
    game.phase = null;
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

  /** What one caller sees of an open brainstorm: the host manages groups, a player sees only what its step shows. */
  private brainstormStateOf(
    phase: 'collect' | 'group' | 'vote',
    rows: { ideas: IdeaRow[]; votes: { playerId: string; groupId: number }[] },
    isHost: boolean,
    playerId: string | undefined
  ): BrainstormState {
    const mine = rows.ideas.filter((i) => i.playerId === playerId).map((i) => i.text);
    if (phase === 'collect') {
      return {
        phase,
        ...(mine.length > 0 ? { myIdeas: mine } : {}),
        ...(isHost ? { ideaCount: rows.ideas.length } : {}),
      };
    }
    if (phase === 'group') {
      if (!isHost) return { phase };
      const by = new Map<number, { ideaId: string; text: string; hidden: boolean }[]>();
      for (const i of rows.ideas) {
        by.set(i.groupId, [
          ...(by.get(i.groupId) ?? []),
          { ideaId: i.id, text: i.text, hidden: i.hidden },
        ]);
      }
      return {
        phase,
        ideaCount: rows.ideas.length,
        groups: [...by.entries()]
          .sort(([a], [b]) => a - b)
          .map(([groupId, ideas]) => ({ groupId, ideas })),
      };
    }
    return {
      phase,
      choices: groupsOf(rows.ideas).map((g) => ({
        groupId: g.groupId,
        text: g.text,
        ideaCount: g.ideaIds.length,
        mine: g.authors.length === 1 && g.authors[0] === playerId,
      })),
    };
  }

  /**
   * Reads a game once for a batch of screens. The game row is read first and the rows that a close
   * writes after it, so a reader never pairs a closed game with points not yet added. An expired
   * question is closed here, ONCE for the batch.
   */
  private async loadSnapshot(gameId: string): Promise<GameSnapshot> {
    this.logger.debug(`[CANAQUIZ] state load of game ${gameId.slice(0, 8)}`);
    const m = this.dataSource.manager;
    const games = m.getRepository(QuizGame);
    let game = await games.findOne({ where: { id: gameId } });
    if (game && this.isExpired(game)) {
      await this.closeExpired(gameId);
      game = await games.findOne({ where: { id: gameId } });
    }
    if (!game) {
      return {
        game: null,
        players: [],
        ranked: [],
        answers: [],
        brainstormRows: null,
        reveal: null,
        characters: new Map(),
      };
    }
    const players = await m.getRepository(QuizPlayer).find({ where: { gameId } });
    const present = new Set(players.filter((p) => !p.removedAt).map((p) => p.id));
    const q = game.currentIndex >= 0 ? game.questions[game.currentIndex] : undefined;
    let answers: QuizAnswer[] = [];
    let brainstormRows: GameSnapshot['brainstormRows'] = null;
    let reveal: GameSnapshot['reveal'] = null;
    if (q && game.status !== 'lobby') {
      answers = (
        await m
          .getRepository(QuizAnswer)
          .find({ where: { gameId, questionIndex: game.currentIndex } })
      ).filter((a) => present.has(a.playerId));
      if (q.kind === 'brainstorm' && game.status === 'question') {
        brainstormRows = {
          ideas: await this.ideasOf(m, gameId, game.currentIndex),
          votes: await this.votesOf(m, gameId, game.currentIndex),
        };
      }
      if (game.status === 'reveal') {
        const rows = answers.map((a) => ({
          playerId: a.playerId,
          answer: a.answer,
          correct: a.correct,
          points: a.points,
          textHidden: !!a.textHiddenAt,
        }));
        reveal = {
          host: buildReveal(game.currentIndex, q, rows, true),
          player: buildReveal(game.currentIndex, q, rows, false),
        };
        if (q.kind === 'brainstorm') {
          const brainstorm = await this.brainstormRevealOf(m, gameId, game.currentIndex);
          reveal.host.brainstorm = brainstorm;
          reveal.player.brainstorm = brainstorm;
        }
      }
    }
    const characters = await this.directory.charactersOf(players.map((p) => p.id));
    return {
      game,
      players,
      ranked: rankedFrom(players),
      answers,
      brainstormRows,
      reveal,
      characters,
    };
  }

  /** What one caller sees of a loaded game: the host, or a player. Anyone else gets 404. */
  private renderState(snapshot: GameSnapshot, gameId: string, who: GameActor): GameState {
    const { game, players, ranked, answers, brainstormRows } = snapshot;
    const player =
      (typeof who === 'string'
        ? players.find((p) => p.userId === who)
        : players.find((p) => p.id === who.guestPlayerId && p.userId === null)) ?? null;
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
    let result: NonNullable<GameState['me']>['result'] = null;
    let answeredCount: number | undefined;
    let answered = false;
    let reveal: RevealView | null = null;
    if (q && game.status !== 'lobby') {
      answered = !!player && answers.some((a) => a.playerId === player.id);
      if (isHost && game.status === 'question') answeredCount = answers.length;
      if (brainstormRows && game.phase === 'vote') {
        const voters = new Set(brainstormRows.votes.map((v) => v.playerId));
        if (isHost) answeredCount = voters.size;
        answered = !!player && voters.has(player.id);
      }
      if (snapshot.reveal) {
        reveal = isHost ? snapshot.reveal.host : snapshot.reveal.player;
        if (player) {
          const mine = answers.find((a) => a.playerId === player.id);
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
    const characters = Object.fromEntries(
      [...shown].flatMap((id) =>
        snapshot.characters.has(id) ? [[id, snapshot.characters.get(id)]] : []
      )
    );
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
      ...(brainstormRows && game.phase
        ? { brainstorm: this.brainstormStateOf(game.phase, brainstormRows, isHost, player?.id) }
        : {}),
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
