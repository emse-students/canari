import { BadRequestException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import type { AvatarService } from './avatar.service';
import type { UserBlocksService } from './user-blocks.service';
import type { ProfileEditService } from './profile-edit.service';
import type { ProfileCorrectionService } from './profile-correction.service';
import type { AlumniMergeService } from './alumni-merge.service';
import { User } from './entities/user.entity';
import type { AccountErasureService } from '../account-erasure/account-erasure.service';

/**
 * `GET /users/batch`, AND THE TWO THINGS THAT WOULD SILENTLY UNDO IT.
 *
 * The route exists so a client that knows twenty ids at once asks once instead of twenty times
 * (measured on production 2026-09-15: 20 requests, 140-253 ms each). Two properties carry that, and
 * neither is visible from a happy-path call:
 *
 *   - the list is BOUNDED, by a refusal rather than a truncation - an answer quietly missing its
 *     tail looks exactly like a page of deleted accounts, and nothing downstream could tell;
 *   - an id that matches nothing is ABSENT from the answer rather than an error, so one deleted
 *     account cannot refuse the nineteen live ones beside it.
 *
 * The declaration-order trap (`batch` must come before `:id`, or Nest routes it as `id = "batch"`)
 * is not testable from here - it is a property of the metadata, not of these methods - and is
 * asserted by the route list in `users.controller.ts` itself.
 */
describe('GET /users/batch', () => {
  function makeController(rows: User[]) {
    const find = jest.fn().mockResolvedValue(rows);
    // The merging-duplicate read (UsersService.mergingDuplicateIds): no open Alumni merge here.
    const mergingQuery = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    };
    const userRepository = {
      find,
      createQueryBuilder: jest.fn().mockReturnValue(mergingQuery),
    } as unknown as Repository<User>;
    const blocks = {
      invisibleUserIdsFor: jest.fn().mockResolvedValue([]),
    } as unknown as UserBlocksService;
    const service = new UsersService(userRepository, {} as DataSource, blocks);
    const controller = new UsersController(
      service,
      {} as AvatarService,
      blocks,
      {} as ProfileEditService,
      {} as ProfileCorrectionService,
      {} as AccountErasureService,
      {} as never, // AuthSessionsService: no admin flag route here
      {} as AlumniMergeService,
      {} as never, // AlumniDuplicateQueue: the duplicates route is not under test
      {} as never // PlatformService: the mail-senders route is not under test
    );
    return { controller, find };
  }

  const row = (id: string) => ({ id, firstName: 'A', lastName: 'B' }) as User;

  it('answers every id in one query', async () => {
    const { controller, find } = makeController([row('a'), row('b')]);

    const { users } = await controller.findMany('a,b', 'viewer');

    expect(users.map((u) => u.id)).toEqual(['a', 'b']);
    expect(find).toHaveBeenCalledTimes(1);
  });

  it('omits an id that matches nothing rather than refusing the whole request', async () => {
    const { controller } = makeController([row('alive')]);

    const { users } = await controller.findMany('alive,gone', 'viewer');

    expect(users.map((u) => u.id)).toEqual(['alive']);
  });

  it('NAMES an id that matches nothing as deleted, with no name, instead of leaving it to inference', async () => {
    const { controller } = makeController([row('alive')]);

    const answer = await controller.findMany('alive,gone', 'viewer');

    expect(answer.deleted).toEqual(['gone']);
    expect(JSON.stringify(answer.deleted)).not.toMatch(/firstName|displayName/);
  });

  it('names a malformed id apart: never deleted, never queried, never echoed in the log', async () => {
    const { controller, find } = makeController([row('alive')]);
    const warn = jest.spyOn(controller['logger'], 'warn').mockImplementation(() => undefined);

    const answer = await controller.findMany('alive,Jean Dupont,a:b,gone', 'viewer');

    expect(answer.deleted).toEqual(['gone']);
    expect(answer.malformed).toEqual(['Jean Dupont', 'a:b']);
    expect(JSON.stringify(find.mock.calls)).not.toContain('Jean Dupont');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain('Jean');
  });

  it('names the erasure marker a deleted account: not malformed, not queried, no warn', async () => {
    const { controller, find } = makeController([row('alive')]);
    const warn = jest.spyOn(controller['logger'], 'warn').mockImplementation(() => undefined);

    const answer = await controller.findMany('alive,[deleted]', 'viewer');

    expect(answer.deleted).toEqual(['[deleted]']);
    expect(answer.malformed).toEqual([]);
    expect(JSON.stringify(find.mock.calls)).not.toContain('[deleted]');
    expect(warn).not.toHaveBeenCalled();
  });

  it('answers an empty deleted list when every id is live', async () => {
    const { controller } = makeController([row('a')]);

    expect((await controller.findMany('a', 'viewer')).deleted).toEqual([]);
  });

  it('asks for each id once, however many times it was listed', async () => {
    const { controller, find } = makeController([row('a')]);

    await controller.findMany(' a , a ,a,', 'viewer');

    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: expect.anything() } })
    );
    const where = find.mock.calls[0][0].where as { id: { _value: string[] } };
    expect(where.id._value).toEqual(['a']);
  });

  it('REFUSES a list longer than the cap instead of answering a truncated one', async () => {
    const { controller, find } = makeController([]);

    const ids = Array.from({ length: 101 }, (_, i) => `u${i}`).join(',');

    await expect(controller.findMany(ids, 'viewer')).rejects.toBeInstanceOf(BadRequestException);
    expect(find).not.toHaveBeenCalled();
  });

  it('never reaches the database for a param Express handed over as an array', async () => {
    // `ids` is TYPED string and Express can still produce an array (`?ids=a&ids=b`) or an object -
    // the same runtime type confusion `search` re-checks for, and here the value flows into an
    // `IN (...)`.
    const { controller, find } = makeController([]);

    await expect(
      controller.findMany(['a', 'b'] as unknown as string, 'viewer')
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.findMany({ x: 1 } as unknown as string, 'viewer')
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(find).not.toHaveBeenCalled();
  });

  it('never reaches the database for an empty list', async () => {
    const { controller, find } = makeController([]);

    const { users } = await controller.findMany('', 'viewer');

    expect(users).toEqual([]);
    expect(find).not.toHaveBeenCalled();
  });
});
