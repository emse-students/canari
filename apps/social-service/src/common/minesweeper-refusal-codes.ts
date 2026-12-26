/**
 * THE STABLE `code` OF THE REFUSALS OF THE RANKED MINESWEEPER (CHALLENGES, SOLVES, REPLAYS, BANS, MEDALS).
 *
 * Each used to be a bare English sentence thrown at one site, so a client could tell it from another
 * only by its prose. A code is a TYPE: the client words it (or ignores it) by the code and never reads
 * the sentence. One code per cause, additive, never renamed. The row is `[status, sentence]`: the
 * status is the one the exception class carries and the sentence is the dev-facing English old
 * clients already read, kept for logs. A site with a dynamic detail passes it as `message`; the code
 * does not move. No code here repeats one of another registry (`refusal-body.spec.ts` checks it).
 */
import { defineRefusals } from './refusal-body';

export const MINESWEEPER_REFUSALS = {
  MINESWEEPER_CHALLENGE_NOT_LOST: [400, 'Challenge is not a lost game'],
  MINESWEEPER_CHALLENGE_NOT_FOUND: [404, 'Challenge not found'],
  MINESWEEPER_RANKED_CHALLENGE_REQUIRED: [400, 'A ranked challenge is required'],
  MINESWEEPER_ACHIEVEMENT_NOT_DECLARABLE: [400, 'Not a declarable achievement'],
  MINESWEEPER_PROMO_INVALID: [400, 'promo must be an entry year'],
  MINESWEEPER_MOVE_LOG_INVALID: [400, 'packedMoves is not a valid move log'],
  MINESWEEPER_MEDAL_NOT_EARNED: [400, 'A medal of the choice is not earned'],
  MINESWEEPER_MEDAL_STRIP_FULL: [400, 'The strip holds at most five medals'],
  MINESWEEPER_MEDAL_DUPLICATE: [400, 'A medal is named twice in the choice'],
  MINESWEEPER_LOSS_INVALID: [400, 'The loss summary cannot be true of this board'],
  MINESWEEPER_NOT_BANNED: [404, 'That user is not banned'],
  MINESWEEPER_BAN_SELF: [400, 'You cannot ban yourself'],
  MINESWEEPER_REPLAY_NOT_KEPT: [404, 'No replay was kept for this score'],
  MINESWEEPER_SCORE_NOT_FOUND: [404, 'Score not found'],
  MINESWEEPER_REPLAY_UNREADABLE: [500, 'The stored replay is unreadable'],
  MINESWEEPER_SOLVE_IMPLAUSIBLE: [400, 'Solve verification failed: implausible'],
  MINESWEEPER_SOLVE_REJECTED: [400, 'Solve verification failed: ...'],
  MINESWEEPER_GENERATOR_UNKNOWN: [503, 'Challenge was issued with an unknown generator'],
  MINESWEEPER_MOVE_TIMINGS_MISMATCH: [400, 'Move timings do not match the game: ...'],
  MINESWEEPER_DURATION_EXCEEDS_ELAPSED: [400, 'Claimed duration exceeds server elapsed time'],
  MINESWEEPER_SOLVE_TOO_FAST: [400, 'Solve too fast to be plausible'],
  MINESWEEPER_CHALLENGE_NOT_OPEN: [400, 'Challenge is ...'],
  MINESWEEPER_CHALLENGE_NOT_YOURS: [403, 'Not your challenge'],
  MINESWEEPER_BANNED: [403, 'You are banned from the ranked minesweeper'],
} as const;

export type MinesweeperRefusalCode = keyof typeof MINESWEEPER_REFUSALS;

/**
 * Builds the body of a refusal of the ranked minesweeper (challenges, solves, replays, bans, medals).
 *
 * @param code A key of `MINESWEEPER_REFUSALS`; it decides the status and the default sentence.
 * @param message A site's own sentence (a key, a number) for logs, when it must say more.
 */
export const minesweeperAreaRefusal = defineRefusals(MINESWEEPER_REFUSALS);
