import { Logger } from '@nestjs/common';
import { PACKED_BODY_KEY, createUnpackJsonBody } from './packed-body';
import { PACKED_ROUTES } from './packed-routes';

/** The real routes a client packs (frontend forms/api.ts, bookings/api.ts), at their maxima. */
const CASES: Array<[string, string]> = [
  ['POST', '/api/forms'],
  ['PATCH', '/api/forms/f1'],
  ['PUT', '/api/forms/f1/draft'],
  ['POST', '/api/forms/f1/submit'],
  ['PUT', '/api/forms/f1/submissions/s1/answers'],
  ['POST', '/api/public/forms/f1/submit'],
  ['POST', '/api/bookings/spaces'],
  ['PATCH', '/api/bookings/spaces/s1'],
  ['PUT', '/api/bookings/resources/r1/availability'],
];
const routeOf = (method: string, url: string) =>
  PACKED_ROUTES.find((r) => r.method === method && r.path.test(url))!;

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

  it.each(CASES)('%s %s takes a packed body up to its maximum', (method, url) => {
    const max = routeOf(method, url).maxLeaves;
    expect(run(method, url, max).next).toHaveBeenCalledWith();
    const over = run(method, url, max + 1);
    expect(over.next).not.toHaveBeenCalled();
    expect(over.res.status).toHaveBeenCalledWith(400);
  });

  it('derives the submission cap from the validators: far under the 15 MB body limit and over a 100-question form', () => {
    const submit = routeOf('POST', '/api/public/forms/f1/submit');
    expect(submit.maxLeaves).toBeGreaterThan(5200);
    expect(submit.maxChars).toBeLessThan(2_000_000);
  });

  it('refuses a packed text over the size cap of every route', () => {
    for (const [method, url] of CASES) {
      const route = routeOf(method, url);
      const req: any = {
        method,
        originalUrl: url,
        body: { [PACKED_BODY_KEY]: 'x'.repeat(route.maxChars + 1) },
      };
      const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
      const next = jest.fn();
      createUnpackJsonBody(PACKED_ROUTES)(req, res, next);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it('takes a packed space edit only on the space itself, never on a sub-route', () => {
    expect(run('PATCH', '/api/bookings/spaces/s1', 5000).next).toHaveBeenCalled();
    expect(run('PATCH', '/api/bookings/spaces/s1/resources', 5000).next).not.toHaveBeenCalled();
  });

  it('refuses a packed body on a route outside the list', () => {
    const { next, res } = run('POST', '/api/posts', 5000);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });
});
