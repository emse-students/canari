import { Logger } from '@nestjs/common';
import type { QuizGame } from './entities/quiz-game.entity';

/** What the answer path needs of a game to JUDGE an answer without reading the game row. */
export interface AnswerWindow {
  /** The game's frozen question list: written once at creation, only image urls are redacted later. */
  questions: QuizGame['questions'];
  /** The question this window describes. */
  index: number;
  /** When that question opened; the SQL function re-checks it, so a stale value is refused, never trusted. */
  openedAt: Date;
}

/** How many games are remembered; a live game is short, so this is generous. */
const WINDOW_CACHE_MAX = 500;

/** The columns one read of a window needs. */
export type WindowRow = Pick<
  QuizGame,
  'id' | 'status' | 'currentIndex' | 'questionOpenedAt' | 'questions'
>;

/**
 * The per-process memory of a game's open question, so that the 100 answers of a room cost ONE game
 * read (the first) instead of one each. It is an INPUT cache, never an authority: `questions` cannot
 * change in a way that alters how an answer is judged (the erasure of an uploader only strips image
 * urls), and the open window (status, index, opened-at, closing time) is checked again by
 * `canaquiz_record_answer` inside the same statement that stores the answer, under the answer fence.
 * A stale entry therefore costs a refused call and a re-read, never a wrong answer.
 *
 * Concurrent first answers share ONE read (`pending`). Bounded, oldest out.
 */
export class AnswerWindowCache {
  private readonly logger = new Logger(AnswerWindowCache.name);
  private readonly windows = new Map<string, AnswerWindow>();
  private readonly pending = new Map<string, Promise<AnswerWindow | null>>();

  constructor(private readonly read: (gameId: string) => Promise<WindowRow | null>) {}

  /** The window of `gameId` for question `index`, read once; null when no such question is open. */
  async of(gameId: string, index: number): Promise<AnswerWindow | null> {
    const known = this.windows.get(gameId);
    if (known && known.index === index) return known;
    const key = `${gameId}:${index}`;
    const inflight = this.pending.get(key);
    if (inflight) return inflight;
    this.logger.debug(
      `[CANAQUIZ] answer window of game ${gameId.slice(0, 8)} read (question ${index})`
    );
    const reading = this.load(gameId, index).finally(() => this.pending.delete(key));
    this.pending.set(key, reading);
    return reading;
  }

  /** Forgets a game's window, after the database refused an answer the window had judged open. */
  forget(gameId: string): void {
    this.windows.delete(gameId);
  }

  private async load(gameId: string, index: number): Promise<AnswerWindow | null> {
    const game = await this.read(gameId);
    if (
      !game ||
      game.status !== 'question' ||
      game.currentIndex !== index ||
      game.questionOpenedAt === null
    ) {
      this.logger.debug(
        `[CANAQUIZ] no open window for question ${index} of game ${gameId.slice(0, 8)}`
      );
      return null;
    }
    const window: AnswerWindow = {
      questions: game.questions,
      index,
      openedAt: game.questionOpenedAt,
    };
    if (this.windows.size >= WINDOW_CACHE_MAX && !this.windows.has(gameId)) {
      const oldest = this.windows.keys().next().value;
      if (oldest !== undefined) this.windows.delete(oldest);
    }
    this.windows.set(gameId, window);
    return window;
  }
}
