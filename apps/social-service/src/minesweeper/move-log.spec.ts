import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SubmitMinesweeperDto } from './dto/submit-minesweeper.dto';
import {
  decodeMoveLog,
  MOVE_LOG_MAX_COORD,
  MOVE_LOG_MAX_MOVES,
  MOVE_LOG_MAX_T,
  movesOfSubmit,
} from './move-log';

/** The compact move log is ONE string so the body never nears the WAF's 1000-leaf ceiling. */
describe('decodeMoveLog', () => {
  it('decodes reveals and flags with their cell and time', () => {
    expect(decodeMoveLog('r3.4.0,f5.6.1500,r63.0.7200000')).toEqual([
      { type: 'reveal', x: 3, y: 4, t: 0 },
      { type: 'flag', x: 5, y: 6, t: 1500 },
      { type: 'reveal', x: 63, y: 0, t: 7_200_000 },
    ]);
  });

  it('round-trips the frontend encoder grammar over the whole domain', () => {
    const moves = Array.from({ length: 1000 }, (_, i) => ({
      type: i % 3 ? ('reveal' as const) : ('flag' as const),
      x: i % 64,
      y: (i * 5) % 64,
      t: i * 7,
    }));
    const log = moves
      .map((m) => `${m.type === 'reveal' ? 'r' : 'f'}${m.x}.${m.y}.${m.t}`)
      .join(',');
    expect(decodeMoveLog(log)).toEqual(moves);
  });

  it('accepts exactly the maximum number of moves and refuses one more', () => {
    const one = 'r1.1.1';
    expect(decodeMoveLog(Array(MOVE_LOG_MAX_MOVES).fill(one).join(','))).toHaveLength(
      MOVE_LOG_MAX_MOVES
    );
    expect(() =>
      decodeMoveLog(
        Array(MOVE_LOG_MAX_MOVES + 1)
          .fill(one)
          .join(',')
      )
    ).toThrow(BadRequestException);
  });

  it('accepts the bounds and refuses one past each', () => {
    expect(
      decodeMoveLog(`r${MOVE_LOG_MAX_COORD}.${MOVE_LOG_MAX_COORD}.${MOVE_LOG_MAX_T}`)
    ).toHaveLength(1);
    for (const bad of [
      `r${MOVE_LOG_MAX_COORD + 1}.0.0`,
      `r0.${MOVE_LOG_MAX_COORD + 1}.0`,
      `r0.0.${MOVE_LOG_MAX_T + 1}`,
    ]) {
      expect(() => decodeMoveLog(bad)).toThrow(BadRequestException);
    }
  });

  it.each([
    '',
    ',',
    'r1.1.1,',
    ',r1.1.1',
    'x1.1.1',
    'R1.1.1',
    'r1.1',
    'r1.1.1.1',
    'r-1.1.1',
    'r01.1.1',
    'r1.1.01',
    'r1. 1.1',
    'r1.1.1e3',
    'r1.1.1 ',
    'r1.1.',
    'r..1',
    'r1.1.99999999',
  ])('refuses the malformed log %j', (bad) => {
    expect(() => decodeMoveLog(bad)).toThrow(BadRequestException);
  });
});

describe('movesOfSubmit', () => {
  const dto = (body: object) =>
    plainToInstance(SubmitMinesweeperDto, { claimedDurationMs: 61_000, ...body });
  const legacy = [{ type: 'reveal', x: 1, y: 2, t: 0 }];

  it('reads the compact log', () => {
    expect(movesOfSubmit(dto({ moveLog: 'r1.2.0' }))).toEqual(legacy);
  });

  it('still reads the legacy moves array of builds before 2026-12-09', () => {
    expect(movesOfSubmit(dto({ moves: legacy }))).toEqual(legacy);
  });

  it('refuses both fields and neither', () => {
    expect(() => movesOfSubmit(dto({ moveLog: 'r1.2.0', moves: legacy }))).toThrow(
      BadRequestException
    );
    expect(() => movesOfSubmit(dto({}))).toThrow(BadRequestException);
  });
});

describe('SubmitMinesweeperDto validation', () => {
  const errors = async (body: object) =>
    (await validate(plainToInstance(SubmitMinesweeperDto, { claimedDurationMs: 1, ...body }))).map(
      (e) => e.property
    );

  it('accepts a moveLog alone and a legacy moves array alone', async () => {
    expect(await errors({ moveLog: 'r1.2.0' })).toEqual([]);
    expect(await errors({ moves: [{ type: 'reveal', x: 1, y: 2, t: 0 }] })).toEqual([]);
  });

  it('refuses a moveLog that is not a string or is oversized', async () => {
    expect(await errors({ moveLog: 5 })).toEqual(['moveLog']);
    expect(await errors({ moveLog: 'r'.repeat(400_001) })).toEqual(['moveLog']);
  });

  it('refuses a malformed legacy move as before', async () => {
    expect(await errors({ moves: [{ type: 'reveal', x: 99, y: 2, t: 0 }] })).toEqual(['moves']);
  });
});
