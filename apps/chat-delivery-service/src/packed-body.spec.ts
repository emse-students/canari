import { Logger } from '@nestjs/common';
import { PACKED_BODY_KEY, unpackJsonBody } from './packed-body';

/** A response double that records the status and the json of a refusal. */
function run(body: unknown) {
  const req: any = { method: 'PUT', originalUrl: '/api/x?q=1', body };
  const res: any = {
    statusCode: 0,
    payload: undefined,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(p: unknown) {
      this.payload = p;
      return this;
    },
  };
  const next = jest.fn();
  unpackJsonBody(req, res, next);
  return { req, res, next };
}

describe('unpackJsonBody', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('replaces the envelope by the object it holds, past the 1000-leaf wall', () => {
    const big = { ids: Array.from({ length: 5000 }, (_, i) => `id-${i}`), name: 'n' };
    const { req, next, res } = run({ [PACKED_BODY_KEY]: JSON.stringify(big) });
    expect(req.body).toEqual(big);
    expect(next).toHaveBeenCalledWith();
    expect(res.statusCode).toBe(0);
  });

  it('leaves any other body untouched, a packedJson beside other keys included', () => {
    for (const body of [
      { a: 1 },
      { [PACKED_BODY_KEY]: '{}', a: 1 },
      { [PACKED_BODY_KEY]: 3 },
      [1],
      undefined,
    ]) {
      const { req, next } = run(body);
      expect(req.body).toBe(body);
      expect(next).toHaveBeenCalledWith();
    }
  });

  it('answers 400 to a packed text that is not JSON or not an object, and never calls next', () => {
    for (const text of ['{nope', '[1,2]', '"s"', 'null']) {
      const { res, next } = run({ [PACKED_BODY_KEY]: text });
      expect(res.statusCode).toBe(400);
      expect(warn).toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    }
  });
});
