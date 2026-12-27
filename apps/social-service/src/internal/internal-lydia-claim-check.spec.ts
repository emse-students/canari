import { BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import { LydiaCashiersService } from '../associations/lydia-cashiers.service';
import { InternalLydiaCashiersController } from './internal-lydia-cashiers.controller';

const SECRET = 'throwaway-internal-secret';
const ASSO = '00000000-0000-4000-8000-0000000000c1';
const TOKEN = '7d0c3b1a-5e2f-4a6b-9c8d-0e1f2a3b4c5d';

describe('the claim check core-service asks before it removes a cashier at Lydia', () => {
  let saved: string | undefined;
  beforeAll(() => {
    saved = process.env.INTERNAL_SECRET;
    process.env.INTERNAL_SECRET = SECRET;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = saved;
  });
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  /** A service over a repository answering `rows` to the claim query. */
  const service = (rows: unknown[]) => {
    const query = jest.fn(async () => rows);
    return {
      query,
      service: new LydiaCashiersService(
        { query } as never,
        {} as never,
        { tellAdded: jest.fn() } as never,
        {} as never
      ),
    };
  };

  describe('LydiaCashiersService.claimIsHeld', () => {
    it('is true when a row carries the token, and reads it by id and token, cast to a uuid', async () => {
      const { service: s, query } = service([{ '?column?': 1 }]);
      await expect(s.claimIsHeld(ASSO, TOKEN)).resolves.toBe(true);
      expect(query).toHaveBeenCalledWith(expect.stringContaining('$2::uuid'), [ASSO, TOKEN]);
      expect(String(query.mock.calls[0] as unknown[])).toContain('"lydiaCashierClaimToken"');
    });

    it('is false when no row carries it (the claim was released or taken since)', async () => {
      await expect(service([]).service.claimIsHeld(ASSO, TOKEN)).resolves.toBe(false);
    });
  });

  describe('InternalLydiaCashiersController.claimCheck', () => {
    const controller = (held: boolean) => {
      const claimIsHeld = jest.fn(async () => held);
      return {
        claimIsHeld,
        controller: new InternalLydiaCashiersController({ claimIsHeld } as never),
      };
    };

    it('answers held:true and held:false from the service', async () => {
      const yes = controller(true);
      await expect(yes.controller.claimCheck(SECRET, ASSO, { claimToken: TOKEN })).resolves.toEqual(
        {
          held: true,
        }
      );
      expect(yes.claimIsHeld).toHaveBeenCalledWith(ASSO, TOKEN);
      await expect(
        controller(false).controller.claimCheck(SECRET, ASSO, { claimToken: TOKEN })
      ).resolves.toEqual({ held: false });
    });

    it('a malformed or missing token is a 400 and the database is not read', async () => {
      const { controller: c, claimIsHeld } = controller(true);
      for (const claimToken of ['nope', '', undefined]) {
        await expect(c.claimCheck(SECRET, ASSO, { claimToken } as never)).rejects.toBeInstanceOf(
          BadRequestException
        );
      }
      expect(claimIsHeld).not.toHaveBeenCalled();
    });

    it('a wrong or missing internal secret is a 403, even with a good token', async () => {
      const { controller: c, claimIsHeld } = controller(true);
      await expect(c.claimCheck('wrong', ASSO, { claimToken: TOKEN })).rejects.toBeInstanceOf(
        ForbiddenException
      );
      await expect(
        c.claimCheck(undefined as never, ASSO, { claimToken: TOKEN })
      ).rejects.toBeInstanceOf(ForbiddenException);
      delete process.env.INTERNAL_SECRET;
      await expect(c.claimCheck(SECRET, ASSO, { claimToken: TOKEN })).rejects.toBeInstanceOf(
        ForbiddenException
      );
      process.env.INTERNAL_SECRET = SECRET;
      expect(claimIsHeld).not.toHaveBeenCalled();
    });
  });
});
