import { BadRequestException, Logger } from '@nestjs/common';
import type { TimedMove } from './minesweeper.timings';
import type { SubmitMinesweeperDto } from './dto/submit-minesweeper.dto';

const logger = new Logger('MinesweeperMoveLog');

/** Same bounds as the legacy `moves` array DTO: a log longer than this is refused, never truncated. */
export const MOVE_LOG_MAX_MOVES = 20_000;
export const MOVE_LOG_MAX_COORD = 63;
export const MOVE_LOG_MAX_T = 7_200_000;

/**
 * The compact move log, ONE string on the wire (`docs/wiki/frontend/modules/minesweeper.md`, "The wire
 * format"). Why: the shared host's WAF refuses a JSON body with more than 1000 leaves, and a log sent
 * as an array of `{type,x,y,t}` has four per move (`docs/wiki/infrastructure/request-body-ceiling.md`).
 *
 * Grammar: `move ("," move)*`, `move = ("r" | "f") x "." y "." t`, each number a canonical decimal
 * (no sign, no leading zero, no exponent). `r` = reveal, `f` = flag. The encoder is
 * `frontend/src/lib/minesweeper/moveLog.ts`; this is the only decoder.
 */
const MOVE = /^([rf])(0|[1-9]\d{0,1})\.(0|[1-9]\d{0,1})\.(0|[1-9]\d{0,6})$/;

/** Decodes a compact move log; throws `BadRequestException` naming the first fault. */
export function decodeMoveLog(log: string): TimedMove[] {
  const parts = log.split(',');
  if (parts.length < 1 || parts.length > MOVE_LOG_MAX_MOVES) {
    logger.warn(`move log refused: ${parts.length} moves`);
    throw new BadRequestException(`moveLog must hold 1 to ${MOVE_LOG_MAX_MOVES} moves`);
  }
  const moves: TimedMove[] = [];
  for (let i = 0; i < parts.length; i++) {
    const m = MOVE.exec(parts[i]);
    const x = m ? Number(m[2]) : -1;
    const y = m ? Number(m[3]) : -1;
    const t = m ? Number(m[4]) : -1;
    if (!m || x > MOVE_LOG_MAX_COORD || y > MOVE_LOG_MAX_COORD || t > MOVE_LOG_MAX_T) {
      logger.warn(`move log refused at move ${i}`);
      throw new BadRequestException(`moveLog: malformed or out of range move at index ${i}`);
    }
    moves[i] = { type: m[1] === 'r' ? 'reveal' : 'flag', x, y, t };
  }
  return moves;
}

/**
 * The timed moves of a submit, from whichever field carries them: `moveLog` (current builds) or the
 * legacy `moves` array (builds shipped before 2026-12-09, `docs/wiki/legacy-compatibility.md`).
 * Exactly one of the two must be present.
 */
export function movesOfSubmit(dto: SubmitMinesweeperDto): TimedMove[] {
  const hasLog = dto.moveLog !== undefined;
  const hasArray = dto.moves !== undefined;
  if (hasLog === hasArray) {
    logger.warn(`submit refused: ${hasLog ? 'both' : 'neither'} of moveLog and moves`);
    throw new BadRequestException('Send exactly one of moveLog or moves');
  }
  if (hasLog) return decodeMoveLog(dto.moveLog as string);
  logger.debug(`[LEGACY] submit carries the moves array (${dto.moves?.length ?? 0})`);
  return dto.moves as TimedMove[];
}
