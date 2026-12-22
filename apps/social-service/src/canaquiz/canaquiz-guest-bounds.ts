import { HttpException, HttpStatus, Logger } from '@nestjs/common';
import {
  CANAQUIZ_GUEST_JOIN_LIMITED,
  CANAQUIZ_GUEST_JOINS_PER_ADDRESS_PER_GAME,
  CANAQUIZ_GUEST_JOINS_PER_ADDRESS_PER_MINUTE,
  CANAQUIZ_GUEST_JOINS_PER_GAME,
  CANAQUIZ_STALE_GAME_MS,
} from './canaquiz-game.constants';

const MINUTE_MS = 60 * 1000;

/** The three bounds of one join, overridable by a spec so it need not make a thousand joins. */
export interface GuestJoinLimits {
  perAddressPerMinute: number;
  perAddressPerGame: number;
  perGame: number;
}

export const DEFAULT_GUEST_JOIN_LIMITS: GuestJoinLimits = {
  perAddressPerMinute: CANAQUIZ_GUEST_JOINS_PER_ADDRESS_PER_MINUTE,
  perAddressPerGame: CANAQUIZ_GUEST_JOINS_PER_ADDRESS_PER_GAME,
  perGame: CANAQUIZ_GUEST_JOINS_PER_GAME,
};

/**
 * Abuse bounds on SUCCESSFUL guest joins: per address per minute, per address per game, and per
 * game. They are NOT a player ceiling a user could meet (see the constants). Held in this process
 * on the injected clock, like the failed-join brake; the per-game ceiling counts the players already
 * in the game, which the caller reads from the database so it survives a restart.
 *
 * The per-address-per-game window opens at the game's FIRST guest join and ends with the game (12 h
 * at most): it is a count for the game, not a rate.
 *
 * Bounded memory: the minute window is swept on every call, and a game's per-address counters are
 * dropped once the game is older than the stale-game bound (it is closed by then).
 */
export class GuestJoinBounds {
  private readonly logger = new Logger(GuestJoinBounds.name);
  private readonly recent = new Map<string, number[]>();
  private readonly perGame = new Map<string, { since: number; byAddress: Map<string, number> }>();
  /** The tail of each game's queue of joins in flight (see `serialized`). */
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly now: () => number,
    private readonly limits: GuestJoinLimits = DEFAULT_GUEST_JOIN_LIMITS
  ) {}

  /**
   * Throws a typed 429 when this join would pass a bound, else counts it. `playersInGame` is how
   * many guests the game already holds.
   */
  admit(visitor: string, gameId: string, playersInGame: number): void {
    this.logger.debug(`[CANAQUIZ] guest bounds: ${visitor} for game ${gameId.slice(0, 8)}`);
    const now = this.now();
    this.sweep(now);
    const refuse = (why: string): never => {
      this.logger.warn(`[CANAQUIZ] guest join limited (${why}): visitor ${visitor}`);
      throw new HttpException(
        {
          statusCode: 429,
          code: CANAQUIZ_GUEST_JOIN_LIMITED,
          message: 'Too many players joined, wait a moment.',
        },
        HttpStatus.TOO_MANY_REQUESTS
      );
    };
    if (playersInGame >= this.limits.perGame) refuse('game full of guests');
    const times = this.recent.get(visitor) ?? [];
    if (times.length >= this.limits.perAddressPerMinute) refuse('per minute');
    const game = this.perGame.get(gameId) ?? { since: now, byAddress: new Map<string, number>() };
    const joined = game.byAddress.get(visitor) ?? 0;
    if (joined >= this.limits.perAddressPerGame) refuse('per address per game');
    times.push(now);
    this.recent.set(visitor, times);
    game.byAddress.set(visitor, joined + 1);
    this.perGame.set(gameId, game);
  }

  /**
   * Runs `join` (count the game's guests, `admit`, save) ALONE for its game: joins of one game queue
   * behind each other in this process, so concurrent joins cannot all read the same count and
   * overshoot the per-game bound. The queue entry is dropped when the game has no join left, so it
   * holds only games with a join in flight. (Two social-service processes would still each judge
   * alone: the bound is an abuse bound, not an exact one, and the bounds are per process anyway.)
   */
  async serialized<T>(gameId: string, join: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(gameId) ?? Promise.resolve();
    const mine = previous.then(
      () => join(),
      () => join()
    );
    const tail = mine.catch(() => undefined);
    this.queues.set(gameId, tail);
    try {
      return await mine;
    } finally {
      if (this.queues.get(gameId) === tail) this.queues.delete(gameId);
    }
  }

  /**
   * Gives back the units `admit` counted for a join whose save then failed: a failed join must not
   * spend the address's allowance.
   */
  release(visitor: string, gameId: string): void {
    this.logger.debug(
      `[CANAQUIZ] guest bounds: ${visitor} given back for game ${gameId.slice(0, 8)}`
    );
    const times = this.recent.get(visitor);
    if (times && times.length > 0) {
      times.pop();
      if (times.length === 0) this.recent.delete(visitor);
    }
    const game = this.perGame.get(gameId);
    const joined = game?.byAddress.get(visitor) ?? 0;
    if (game && joined > 1) game.byAddress.set(visitor, joined - 1);
    else game?.byAddress.delete(visitor);
  }

  /** Entries the bounds currently hold (a spec reads it to prove memory stays bounded). */
  size(): number {
    return this.recent.size + this.perGame.size;
  }

  private sweep(now: number): void {
    for (const [visitor, times] of this.recent) {
      const live = times.filter((at) => at > now - MINUTE_MS);
      if (live.length === 0) this.recent.delete(visitor);
      else this.recent.set(visitor, live);
    }
    for (const [gameId, game] of this.perGame) {
      if (game.since <= now - CANAQUIZ_STALE_GAME_MS) this.perGame.delete(gameId);
    }
  }
}
