import { BadRequestException, Logger } from '@nestjs/common';
import { MinesweeperController } from './minesweeper.controller';
import { packMoves } from './movePacking';
import type { MinesweeperService } from './minesweeper.service';
import type { SubmitMinesweeperDto } from './dto/submit-minesweeper.dto';

describe('MinesweeperController submit', () => {
  const submit = jest.fn().mockResolvedValue({ ok: true });
  const controller = new MinesweeperController({ submit } as unknown as MinesweeperService);

  beforeEach(() => submit.mockClear());

  it('hands the service the unpacked log when the body carries a packed one', async () => {
    const moves = [
      { type: 'reveal' as const, x: 3, y: 4, t: 0 },
      { type: 'flag' as const, x: 5, y: 6, t: 812 },
    ];
    const dto = { packedMoves: packMoves(moves), claimedDurationMs: 812 } as SubmitMinesweeperDto;
    await controller.submit('user-1', 'c-1', dto);
    expect(submit.mock.calls[0][2].moves).toEqual(moves);
  });

  it('names a secret achievement this win earned, in the language of the caller, and no other', async () => {
    submit.mockResolvedValueOnce({
      verified: true,
      achievements: [
        { id: 'shadow', tier: 0 },
        { id: 'speed', tier: 1 },
      ],
    });
    const out = (await controller.submit(
      'user-1',
      'c-1',
      { moves: [], claimedDurationMs: 0 } as unknown as SubmitMinesweeperDto,
      'en-GB,en;q=0.9'
    )) as { achievements: Array<Record<string, unknown>> };
    expect(out.achievements[0]).toMatchObject({ id: 'shadow', label: 'Faster than the shadow' });
    expect(out.achievements[1]).toEqual({ id: 'speed', tier: 1 });
  });

  it('refuses a packed log that does not unpack, without calling the service', () => {
    const dto = { packedMoves: 'AA', claimedDurationMs: 1 } as SubmitMinesweeperDto;
    expect(() => controller.submit('user-1', 'c-1', dto)).toThrow(BadRequestException);
    expect(submit).not.toHaveBeenCalled();
  });

  it('leaves a plain log (builds before 1.9.3) untouched', async () => {
    const moves = [{ type: 'reveal' as const, x: 1, y: 1, t: 0 }];
    await controller.submit('user-1', 'c-1', {
      moves,
      claimedDurationMs: 0,
    } as SubmitMinesweeperDto);
    expect(submit.mock.calls[0][2].moves).toBe(moves);
  });

  it('measures the legacy array at info level, and a packed log not at all', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      await controller.submit('user-1', 'c-1', {
        moves: [{ type: 'reveal' as const, x: 1, y: 1, t: 0 }],
        claimedDurationMs: 0,
      } as SubmitMinesweeperDto);
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('[LEGACY] submit carries the moves')
      );
      log.mockClear();
      await controller.submit('user-1', 'c-1', {
        packedMoves: packMoves([{ type: 'reveal', x: 1, y: 1, t: 0 }]),
        claimedDurationMs: 0,
      } as SubmitMinesweeperDto);
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
