import { Logger } from '@nestjs/common';
import {
  PACKED_BODY_KEY,
  PACKED_LEAF_BUDGET,
  PACKED_MAX_DEPTH,
  createUnpackJsonBody,
  measureJson,
} from './packed-body';
import type { PackedRoute } from './packed-body';

const ROUTES: readonly PackedRoute[] = [
  { method: 'PUT', path: /^\/api\/x\/[^/]+$/, maxLeaves: 2000, maxChars: 100_000 },
  { method: 'POST', path: /^\/api\/y$/, maxLeaves: 1500, maxChars: 100_000 },
  { method: 'POST', path: /^\/api\/forms$/, maxLeaves: 2000, maxChars: 100_000 },
];

/** A body of exactly `n` leaves. */
const leavesOf = (n: number) => ({ ids: Array.from({ length: n }, (_, i) => `id-${i}`) });

/** A response double that records the status and the json of a refusal. */
function run(body: unknown, method = 'PUT', url = '/api/x/abc?q=1') {
  const req: any = { method, originalUrl: url, body };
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
  createUnpackJsonBody(ROUTES)(req, res, next);
  return { req, res, next };
}
const pack = (value: unknown) => ({ [PACKED_BODY_KEY]: JSON.stringify(value) });

describe('unpackJsonBody', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('replaces the envelope by the object it holds, past the 1000-leaf wall, on an allowed route', () => {
    const big = leavesOf(1500);
    const { req, next, res } = run(pack(big));
    expect(req.body).toEqual(big);
    expect(next).toHaveBeenCalledWith();
    expect(res.statusCode).toBe(0);
  });

  it('accepts a body at the cap of its route and refuses one leaf more', () => {
    expect(run(pack(leavesOf(2000))).next).toHaveBeenCalledWith();
    const over = run(pack(leavesOf(2001)));
    expect(over.res.statusCode).toBe(400);
    expect(over.next).not.toHaveBeenCalled();
    expect(run(pack(leavesOf(1500)), 'POST', '/api/y').next).toHaveBeenCalledWith();
    expect(run(pack(leavesOf(1501)), 'POST', '/api/y').res.statusCode).toBe(400);
  });

  it('refuses an envelope whose body fits the budget (it is no path the WAF forced)', () => {
    const exact = run(pack(leavesOf(PACKED_LEAF_BUDGET)));
    expect(exact.res.statusCode).toBe(400);
    expect(exact.next).not.toHaveBeenCalled();
    expect(run(pack(leavesOf(PACKED_LEAF_BUDGET + 1))).next).toHaveBeenCalledWith();
  });

  it('refuses an envelope on a route or a method that is not allowlisted', () => {
    for (const [method, url] of [
      ['POST', '/api/other'],
      ['POST', '/api/x/abc'],
      ['PUT', '/api/x/abc/deeper'],
      ['PUT', '/api/y'],
    ]) {
      const { res, next } = run(pack(leavesOf(1500)), method, url);
      expect(res.statusCode).toBe(400);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it('refuses an unpacked body nested deeper than the cap', () => {
    let deep: unknown = 'leaf';
    for (let i = 0; i < PACKED_MAX_DEPTH + 1; i += 1) deep = { a: deep, ...leavesOf(1000) };
    const { res, next } = run(pack(deep));
    expect(res.statusCode).toBe(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('refuses a packed text over the size cap BEFORE parsing it', () => {
    const parse = jest.spyOn(JSON, 'parse');
    const { res, next } = run({ [PACKED_BODY_KEY]: 'x'.repeat(100_001) });
    expect(res.statusCode).toBe(400);
    expect(next).not.toHaveBeenCalled();
    expect(parse).not.toHaveBeenCalled();
    // At the cap the text is parsed (and refused here only because it is not JSON).
    run({ [PACKED_BODY_KEY]: 'x'.repeat(100_000) });
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it('normalises a trailing slash and a query, and fails closed on any other spelling of the path', () => {
    const big = pack(leavesOf(1500));
    expect(run(big, 'POST', '/api/forms/').next).toHaveBeenCalledWith();
    expect(run(pack(leavesOf(1500)), 'POST', '/api/forms?x=1').next).toHaveBeenCalledWith();
    for (const url of [
      '/API/forms',
      '//api/forms',
      'http://host.example/api/forms',
      '/api/forms/../forms2',
      '/api//forms',
    ]) {
      const refused = run(pack(leavesOf(1500)), 'POST', url);
      expect(refused.res.statusCode).toBe(400);
      expect(refused.next).not.toHaveBeenCalled();
    }
  });

  it('measureJson counts leaves only and stops early', () => {
    expect(measureJson({ a: [1, 'x', null, true], b: { c: 2 } }, 100, 10)).toEqual({
      leaves: 5,
      exceeded: null,
    });
    expect(measureJson(leavesOf(50), 10, 10).exceeded).toBe('leaves');
  });

  it('leaves any other body untouched, a packedJson beside other keys included', () => {
    for (const body of [
      { a: 1 },
      { [PACKED_BODY_KEY]: '{}', a: 1 },
      { [PACKED_BODY_KEY]: 3 },
      [1],
      undefined,
    ]) {
      const { req, next } = run(body, 'POST', '/api/other');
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
