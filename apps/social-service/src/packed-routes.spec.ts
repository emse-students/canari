import { Logger } from '@nestjs/common';
import { PACKED_BODY_KEY, createUnpackJsonBody } from './packed-body';
import { PACKED_ROUTES } from './packed-routes';

/** The real routes a client packs (frontend forms/api.ts, bookings/api.ts), at their maxima. */
const CASES: Array<[string, string, number]> = [
  ['POST', '/api/forms', 20_000],
  ['PATCH', '/api/forms/f1', 20_000],
  ['PUT', '/api/forms/f1/draft', 20_000],
  ['POST', '/api/forms/f1/submit', 20_000],
  ['PUT', '/api/forms/f1/submissions/s1/answers', 20_000],
  ['POST', '/api/public/forms/f1/submit', 20_000],
  ['POST', '/api/bookings/spaces', 1930],
  ['PUT', '/api/bookings/resources/r1/availability', 1000],
];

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

  it.each(CASES)('%s %s takes a packed body up to its maximum', (method, url, max) => {
    expect(run(method, url, max).next).toHaveBeenCalledWith();
    const over = run(method, url, max + 1);
    expect(over.next).not.toHaveBeenCalled();
    expect(over.res.status).toHaveBeenCalledWith(400);
  });

  it('refuses a packed body on a route outside the list', () => {
    const { next, res } = run('POST', '/api/posts', 5000);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });
});
