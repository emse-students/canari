import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { packMoves, unpackMoves } from './movePacking';
import { MinesweeperMoveDto } from './dto/submit-minesweeper.dto';

/** The longest honest win: "Director's cut" is two hours, and a game may run well past it before it is won. */
const SIX_HOURS = 21_600_000;

describe('a long win is accepted end to end', () => {
  it('packs and unpacks a move three hours in, and still refuses one past the cap', () => {
    const long = [{ type: 'reveal' as const, x: 1, y: 1, t: 3 * 3_600_000 }];
    expect(unpackMoves(packMoves(long))).toEqual(long);
    const edge = [{ type: 'reveal' as const, x: 1, y: 1, t: SIX_HOURS }];
    expect(unpackMoves(packMoves(edge))).toEqual(edge);
    expect(unpackMoves(packMoves([{ ...edge[0], t: SIX_HOURS + 1 }]))).toBeNull();
  });

  it('the plain move DTO takes a time past two hours, not past the cap', async () => {
    const check = (t: number) =>
      validate(plainToInstance(MinesweeperMoveDto, { type: 'reveal', x: 1, y: 1, t }));
    expect(await check(3 * 3_600_000)).toEqual([]);
    expect((await check(SIX_HOURS + 1)).length).toBeGreaterThan(0);
  });
});
