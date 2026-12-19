import { BadRequestException, Logger } from '@nestjs/common';
import { MinesweeperController } from './minesweeper.controller';
import { packMoves } from './movePacking';
import type { MinesweeperService } from './minesweeper.service';
import type { SubmitMinesweeperDto } from './dto/submit-minesweeper.dto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DeclareAchievementDto } from './dto/declare-achievement.dto';
import { DECLARE_EVENTS, SECRET_ACHIEVEMENT_IDS } from './minesweeper.achievements';

describe('MinesweeperController declare', () => {
  const declareAchievement = jest.fn();
  const controller = new MinesweeperController(
    {
      declareAchievement,
    } as unknown as MinesweeperService,
    {} as never,
    {} as never
  );

  beforeEach(() => declareAchievement.mockReset());

  it("maps the EVENT to its achievement, and names an earned secret one in the caller's language", async () => {
    declareAchievement.mockResolvedValue({
      achievements: [
        { id: 'trap', tier: 0 },
        { id: 'kachow', tier: 1 },
      ],
    });
    const out = (await controller.declareAchievement(
      'user-1',
      { event: 'loss_note', challengeId: 'c-1' } as DeclareAchievementDto,
      'en-GB,en;q=0.9'
    )) as unknown as { achievements: Array<Record<string, unknown>> };
    expect(declareAchievement).toHaveBeenCalledWith('user-1', 'trap', 'c-1');
    expect(out.achievements[0]).toMatchObject({ id: 'trap', tier: 0 });
    expect(out.achievements[0].label).toBeTruthy();
    expect(String(out.achievements[0].art)).toContain('<svg');
    expect(out.achievements[1]).toEqual({ id: 'kachow', tier: 1 });
  });
});

describe('the declare event', () => {
  const check = async (event: unknown) =>
    validate(plainToInstance(DeclareAchievementDto, { event }));

  it('accepts a declarable event and refuses any other without listing the events', async () => {
    expect(await check('loss_note')).toEqual([]);
    expect(await check('trap')).not.toEqual([]);
    const refusal = JSON.stringify(await check('nope'));
    expect(refusal).toContain('event is not a declarable event');
    for (const e of Object.keys(DECLARE_EVENTS)) expect(refusal).not.toContain(e);
  });

  it('names no secret achievement on the wire', () => {
    for (const e of Object.keys(DECLARE_EVENTS)) {
      expect(SECRET_ACHIEVEMENT_IDS).not.toContain(e);
      expect(e).not.toMatch(/trap|cheat/);
    }
  });
});

describe('MinesweeperController medal choice', () => {
  it("answers the refreshed own view in the caller's language, like the read", async () => {
    const ownAchievements = jest
      .fn()
      .mockResolvedValue({ earned: [], lockedSecrets: 9, total: 37 });
    const decorate = jest.fn().mockImplementation(async (view: unknown) => view);
    const save = jest.fn().mockResolvedValue(undefined);
    const controller = new MinesweeperController(
      { ownAchievements } as unknown as MinesweeperService,
      {} as never,
      { decorate, save } as never
    );
    await controller.saveMedalChoice('u1', { strip: null, masked: [] }, 'en-GB,en;q=0.9');
    expect(ownAchievements).toHaveBeenCalledWith('u1', 'en');
    await controller.saveMedalChoice('u1', { strip: null, masked: [] }, 'fr-FR');
    expect(ownAchievements).toHaveBeenLastCalledWith('u1', 'fr');
    expect(decorate).toHaveBeenCalledWith(expect.anything(), 'u1', true);
  });
});

describe('MinesweeperController submit', () => {
  const submit = jest.fn().mockResolvedValue({ ok: true });
  const controller = new MinesweeperController(
    { submit } as unknown as MinesweeperService,
    {} as never,
    {} as never
  );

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
        { id: 'ban', tier: 0 },
        { id: 'kachow', tier: 1 },
      ],
    });
    const out = (await controller.submit(
      'user-1',
      'c-1',
      { moves: [], claimedDurationMs: 0 } as unknown as SubmitMinesweeperDto,
      'en-GB,en;q=0.9'
    )) as { achievements: Array<Record<string, unknown>> };
    expect(out.achievements[0]).toMatchObject({ id: 'ban', label: 'Enjoy your ban' });
    expect(out.achievements[1]).toEqual({ id: 'kachow', tier: 1 });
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
