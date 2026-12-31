import { Injectable } from '@nestjs/common';
import type { RankedPlayer } from './canaquiz-ranking';

/** What the game announces. They reach the gateway as signal frames (`canaquiz-gateway-events.ts`). */
export type CanaquizGameEvent =
  | { type: 'player.joined'; gameId: string; playerId: string; name: string }
  /**
   * A player's answer was stored: the host alone is told, so its "N answered" counter is live. The
   * client folds a burst into one refetch (single-flight), which is the throttle by design.
   */
  | { type: 'answer.received'; gameId: string }
  /** The host removed a player from the lobby; the removed phone is told too (its row stays). */
  | { type: 'player.removed'; gameId: string; playerId: string }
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
  /** A brainstorm moved to its next step (group, vote); every client refetches its own state. */
  | { type: 'brainstorm.phase'; gameId: string; index: number; phase: 'group' | 'vote' }
  /** The host hid or showed again a pseudonym or a typed text; every client refetches its own state. */
  | { type: 'moderation.changed'; gameId: string }
  | { type: 'ranking.published'; gameId: string; index: number; top: RankedPlayer[] }
  | { type: 'game.finished'; gameId: string; podium: RankedPlayer[] };

/** The seam a gateway plugs into: the service calls `publish` AFTER the transition committed. */
export abstract class CanaquizEvents {
  abstract publish(event: CanaquizGameEvent): void;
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
