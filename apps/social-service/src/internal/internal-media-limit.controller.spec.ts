import { HttpStatus, Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { InternalMediaLimitController } from './internal-media-limit.controller';

/** The relay of the upload ceiling to media-service: the value the database holds, never a default. */
describe('InternalMediaLimitController', () => {
  const saved = process.env.INTERNAL_SECRET;
  beforeAll(() => {
    process.env.INTERNAL_SECRET = 'the-secret';
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = saved;
  });

  const controllerOver = (rows: unknown[]) => {
    const query = jest.fn().mockResolvedValue(rows);
    return {
      controller: new InternalMediaLimitController({ manager: { query } } as unknown as DataSource),
      query,
    };
  };

  it.each([10, 200, 1000])('answers the ceiling the database holds: %d MB', async (maxMb) => {
    const { controller } = controllerOver([{ media_max_mb: maxMb }]);
    await expect(controller.limit('the-secret')).resolves.toEqual({ maxMb });
  });

  it('refuses a missing row and an out-of-bounds value, loudly, instead of guessing', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      for (const rows of [
        [],
        [{ media_max_mb: 5 }],
        [{ media_max_mb: 2000 }],
        [{ media_max_mb: '200' }],
      ]) {
        const { controller } = controllerOver(rows);
        await expect(controller.limit('the-secret')).rejects.toThrow('unusable');
      }
      expect(error).toHaveBeenCalledTimes(4);
    } finally {
      error.mockRestore();
    }
  });

  it('refuses a caller without the secret, before reading anything', async () => {
    const { controller, query } = controllerOver([{ media_max_mb: 200 }]);
    for (const secret of [undefined, '', 'wrong-secret']) {
      await expect(controller.limit(secret)).rejects.toMatchObject({
        status: HttpStatus.FORBIDDEN,
      });
    }
    expect(query).not.toHaveBeenCalled();
  });
});
