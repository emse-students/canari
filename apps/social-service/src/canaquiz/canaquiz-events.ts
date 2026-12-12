import { Injectable, Logger } from '@nestjs/common';
import type { RankedPlayer } from './canaquiz-ranking';

/** What the game announces. Slice 3 publishes these through the Redis to gateway fan-out. */
export type CanaquizGameEvent =
  | { type: 'player.joined'; gameId: string; playerId: string; name: string }
  | {
      type: 'question.opened';
      gameId: string;
      index: number;
      openedAt: Date;
      closesAt: Date | null;
    }
  | {
      type: 'question.revealed';
      gameId: string;
      index: number;
      /** Per player: what each earned and the streak after this question (scored questions only change it). */
      results: { playerId: string; correct: boolean | null; gained: number; streak: number }[];
    }
  | { type: 'ranking.published'; gameId: string; index: number; top: RankedPlayer[] }
  | { type: 'game.finished'; gameId: string; podium: RankedPlayer[] };

/** The seam a gateway plugs into: the service calls `publish` AFTER the transition committed. */
export abstract class CanaquizEvents {
  abstract publish(event: CanaquizGameEvent): void;
}

/** Slice 2 has no fan-out yet: the events are only logged. */
@Injectable()
export class LoggingCanaquizEvents extends CanaquizEvents {
  private readonly logger = new Logger(LoggingCanaquizEvents.name);

  publish(event: CanaquizGameEvent): void {
    this.logger.debug(`[CANAQUIZ] event ${event.type} game=${event.gameId.slice(0, 8)}`);
  }
}

/** The time source of the game: injected so a spec drives it, and a phone's clock is never read. */
export abstract class CanaquizClock {
  abstract now(): number;
}

@Injectable()
export class SystemCanaquizClock extends CanaquizClock {
  now(): number {
    return Date.now();
  }
}
