import { BadRequestException, Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { MinesweeperMedalPrefs } from './entities/minesweeper-medal-prefs.entity';
import type { AchievementsView } from './minesweeper.achievements.service';
import { MinesweeperMedalsService } from './minesweeper.medals.service';

const earned = (...ids: string[]) =>
  ids.map((id) => ({ id, tier: 0, earnedAt: '2026-12-19T10:00:00.000Z', secret: id === 'trap' }));
const view = (...ids: string[]): AchievementsView => ({
  earned: earned(...ids),
  lockedSecrets: 8,
  total: 37,
});

function build(row: Partial<MinesweeperMedalPrefs> | null = null, failing = false) {
  const query = jest.fn(async (sql: string) => {
    if (failing) throw new Error('database down');
    return sql.includes('GROUP BY')
      ? [
          { id: 'first_step', holders: 50 },
          { id: 'king', holders: 1 },
          { id: 'trap', holders: 2 },
        ]
      : [{ n: 100 }];
  });
  const upsert = jest.fn(async () => undefined);
  const repo = {
    manager: { query },
    findOne: jest.fn(async () => row),
    upsert,
  } as unknown as Repository<MinesweeperMedalPrefs>;
  return { service: new MinesweeperMedalsService(repo), query, upsert };
}

describe('MinesweeperMedalsService.decorate', () => {
  it('NEVER computes the rarity on a read: only the scheduler does, once per tick', async () => {
    const { service, query } = build();
    await service.decorate(view('first_step'), 'u1', true);
    await service.decorate(view('first_step'), 'u2', false);
    expect(query).not.toHaveBeenCalled();
    await service.refreshRarity();
    expect(query).toHaveBeenCalledTimes(2); // one aggregate + one player count
    await service.decorate(view('first_step'), 'u1', true);
    await service.decorate(view('first_step'), 'u2', false);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('answers no figure, and logs nothing, before the first success, and a failed tick does not turn reads into retries', async () => {
    const { service, query } = build(null, true);
    const err = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await service.refreshRarity(); // the scheduler's tick: fails, logs once
    expect(err).toHaveBeenCalledTimes(1);
    const out = await service.decorate(view('first_step', 'king'), 'u1', true);
    await service.decorate(view('first_step'), 'u1', true);
    expect(out.rarity.king).toBe(0);
    expect(out.strip).toEqual(['first_step', 'king']); // no figure: the catalogue order breaks the tie
    expect(err).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });

  it('puts the rarest medals in the default strip and gives the shares as percentages', async () => {
    const { service } = build();
    await service.refreshRarity();
    const out = await service.decorate(view('first_step', 'king'), 'u1', true);
    expect(out.strip).toEqual(['king', 'first_step']);
    expect(out.chosen).toBe(false);
    expect(out.rarity.king).toBe(1);
    expect(out.rarity.first_step).toBe(50);
  });

  it("hides a masked medal from another member's earned list and strip, but not from the player", async () => {
    const { service } = build({ strip: null, masked: ['king'] });
    const other = await service.decorate(view('first_step', 'king'), 'u1', false);
    expect(other.earned.map((e) => e.id)).toEqual(['first_step']);
    expect(other.strip).toEqual(['first_step']);
    expect(other.masked).toEqual([]);
    const own = await service.decorate(view('first_step', 'king'), 'u1', true);
    expect(own.earned.map((e) => e.id)).toEqual(['first_step', 'king']);
    expect(own.masked).toEqual(['king']);
  });

  it('gives the rarity of a secret medal only once it is shown', async () => {
    const { service } = build();
    await service.refreshRarity();
    const without = await service.decorate(view('first_step'), 'u1', true);
    expect(Object.keys(without.rarity)).not.toContain('trap');
    const withIt = await service.decorate(view('first_step', 'trap'), 'u1', true);
    expect(withIt.rarity.trap).toBe(2);
  });

  it('does not let the locked-secret count betray a hidden secret to another member', async () => {
    const { service } = build({ strip: null, masked: ['trap'] });
    const shown = view('first_step', 'trap');
    shown.lockedSecrets = 8; // 9 secrets, one earned
    const other = await service.decorate(shown, 'u1', false);
    expect(other.earned.map((e) => e.id)).toEqual(['first_step']);
    expect(other.lockedSecrets).toBe(9); // as if it were not earned
    const own = await service.decorate(shown, 'u1', true);
    expect(own.lockedSecrets).toBe(8);
  });

  it('leaves an empty view empty and reads nothing', async () => {
    const { service, query } = build();
    const out = await service.decorate(view(), 'u1', false);
    expect(out).toMatchObject({ earned: [], strip: [], masked: [], rarity: {} });
    expect(query).not.toHaveBeenCalled();
  });
});

describe('MinesweeperMedalsService.save', () => {
  it('stores a strip and a hidden list of held medals', async () => {
    const { service, upsert } = build();
    await service.save('u1', ['a', 'b', 'c'], ['b', 'a'], ['c']);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', strip: ['b', 'a'], masked: ['c'] }),
      ['userId']
    );
  });

  it('stores null as the default strip', async () => {
    const { service, upsert } = build();
    await service.save('u1', ['a'], null, []);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ strip: null }), ['userId']);
  });

  it('refuses a medal that is not held, whichever list names it, so it tells nothing about the others', async () => {
    const { service, upsert } = build();
    await expect(service.save('u1', ['a'], ['a', 'zz'], [])).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(service.save('u1', ['a'], null, ['zz'])).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(upsert).not.toHaveBeenCalled();
  });

  it('refuses a medal named twice, in the strip or in the hidden list, and stores nothing', async () => {
    const { service, upsert } = build();
    await expect(service.save('u1', ['a', 'b'], ['a', 'a'], [])).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(service.save('u1', ['a', 'b'], null, ['b', 'b'])).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(upsert).not.toHaveBeenCalled();
  });

  it('refuses a strip of more than five', async () => {
    const { service } = build();
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    await expect(service.save('u1', ids, ids, [])).rejects.toBeInstanceOf(BadRequestException);
  });
});
