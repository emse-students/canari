import { Logger } from '@nestjs/common';
import { PACKED_BODY_KEY, createUnpackJsonBody } from './packed-body';
import { PACKED_ROUTES } from './packed-routes';

function run(method: string, url: string, leaves: number) {
  const body = {
    [PACKED_BODY_KEY]: JSON.stringify({ v: Array.from({ length: leaves }, () => 1) }),
  };
  const req: any = { method, originalUrl: url, body };
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const next = jest.fn();
  createUnpackJsonBody(PACKED_ROUTES)(req, res, next);
  return { next, res };
}

describe('packed routes of this app', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('POST /api/mls/commit takes a packed body up to its maximum', () => {
    expect(run('POST', '/api/mls/commit', 20_000).next).toHaveBeenCalledWith();
    const over = run('POST', '/api/mls/commit', 20_001);
    expect(over.next).not.toHaveBeenCalled();
    expect(over.res.status).toHaveBeenCalledWith(400);
  });

  it('refuses a packed body on any other route', () => {
    const { next, res } = run('POST', '/api/mls/send', 5000);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });
});
