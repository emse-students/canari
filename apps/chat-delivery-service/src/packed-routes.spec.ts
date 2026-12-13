import { Logger } from '@nestjs/common';
import { PACKED_BODY_KEY, createUnpackJsonBody } from './packed-body';
import { PACKED_ROUTES } from './packed-routes';

const MAX_LEAVES = PACKED_ROUTES[0].maxLeaves;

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
    expect(run('POST', '/api/mls/commit', MAX_LEAVES).next).toHaveBeenCalledWith();
    const over = run('POST', '/api/mls/commit', MAX_LEAVES + 1);
    expect(over.next).not.toHaveBeenCalled();
    expect(over.res.status).toHaveBeenCalledWith(400);
  });

  it('refuses a packed text over the size cap before parsing it', () => {
    const route = PACKED_ROUTES[0];
    const req: any = {
      method: 'POST',
      originalUrl: '/api/mls/commit',
      body: { [PACKED_BODY_KEY]: 'x'.repeat(route.maxChars + 1) },
    };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    const parse = jest.spyOn(JSON, 'parse');
    createUnpackJsonBody(PACKED_ROUTES)(req, res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
    expect(parse).not.toHaveBeenCalled();
  });

  it('refuses a packed body on any other route', () => {
    const { next, res } = run('POST', '/api/mls/send', 5000);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });
});
