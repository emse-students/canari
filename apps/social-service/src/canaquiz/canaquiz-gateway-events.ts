import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RedisService } from '../common/redis/redis.service';
import { CanaquizEvents, type CanaquizGameEvent } from './canaquiz-events';
import { guestSubject } from './canaquiz-guest-token';

/** The frame every CanaQuiz client refetches its own state on. */
export const CANAQUIZ_GAME_FRAME = 'canaquiz.game';

/** How many games' hosts are remembered; a live game is short, so this is generous. */
const HOST_CACHE_MAX = 500;

/** What the frame carries: which game moved, to what, never a result, a name or an answer. */
export interface CanaquizFrame {
  gameId: string;
  event: CanaquizGameEvent['type'];
  index?: number;
}

/** The frame of an event. It names no player and no score: see {@link GatewayCanaquizEvents}. */
export function frameOf(event: CanaquizGameEvent): CanaquizFrame {
  const base = { gameId: event.gameId, event: event.type };
  return 'index' in event ? { ...base, index: event.index } : base;
}

/**
 * Binds the game's events to the gateway's Redis fan-out (`chat:channel_events`), the socket the app
 * already holds for a member and the receive-only game socket of a guest.
 *
 * THE FRAME IS A SIGNAL AND CARRIES NOTHING: no result, no ranking, no name. A client refetches its
 * OWN state (`GET .../state`), which the service scopes to the caller, so one player can never be
 * handed another's result by this path (the scoping slice 2 owed to `question.revealed`), and a lost
 * frame is healed by the next read. Recipients are the host and every player of the game; a join
 * and an answer received concern the host alone (the lobby a player draws is theirs, not the room's).
 *
 * The publish runs after the transition committed and never undoes it: a failure is logged here.
 */
@Injectable()
export class GatewayCanaquizEvents extends CanaquizEvents {
  private readonly logger = new Logger(GatewayCanaquizEvents.name);
  /**
   * The host of a game never changes, so it is read once per game and kept (bounded): an accepted
   * answer is the hottest event (200 players = 200 per question) and would otherwise cost one
   * game-row read each. A gone game is never cached. No timer, no invalidation: nothing can change.
   */
  private readonly hostOf = new Map<string, string>();

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly redis: RedisService
  ) {
    super();
  }

  publish(event: CanaquizGameEvent): void {
    this.fanOut(event).catch((err) =>
      this.logger.error(
        `[CANAQUIZ] fan-out of ${event.type} for game ${event.gameId.slice(0, 8)} failed: ${String(err)}`
      )
    );
  }

  /** The routing subjects a frame goes to; exported shape for the spec through `fanOut`. */
  async fanOut(event: CanaquizGameEvent): Promise<void> {
    const hostId = await this.hostIdOf(event.gameId);
    if (hostId === null) {
      this.logger.warn(
        `[CANAQUIZ] fan-out: game ${event.gameId.slice(0, 8)} is gone, nothing sent`
      );
      return;
    }
    const subjects = new Set<string>([hostId]);
    if (event.type !== 'player.joined' && event.type !== 'answer.received') {
      const players: { id: string; userId: string | null }[] = await this.ds.query(
        `SELECT id, "userId" FROM quiz_players WHERE "gameId" = $1`,
        [event.gameId]
      );
      for (const p of players) subjects.add(p.userId ?? guestSubject(p.id));
    }
    await this.redis.publishChannelEvent(
      CANAQUIZ_GAME_FRAME,
      frameOf(event) as unknown as Record<string, unknown>,
      [...subjects]
    );
  }

  /** The game's host, from memory after the first read; null when the game no longer exists. */
  private async hostIdOf(gameId: string): Promise<string | null> {
    const known = this.hostOf.get(gameId);
    if (known !== undefined) return known;
    const games: { hostId: string }[] = await this.ds.query(
      `SELECT "hostId" FROM quiz_games WHERE id = $1`,
      [gameId]
    );
    if (games.length === 0) return null;
    if (this.hostOf.size >= HOST_CACHE_MAX) {
      // Bounded: drop the oldest game (insertion order), a re-read costs one query.
      const oldest = this.hostOf.keys().next().value;
      if (oldest !== undefined) this.hostOf.delete(oldest);
    }
    this.hostOf.set(gameId, games[0].hostId);
    return games[0].hostId;
  }
}
