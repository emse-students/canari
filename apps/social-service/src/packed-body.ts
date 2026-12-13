import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/**
 * THE ONE KEY OF A PACKED REQUEST BODY (docs/wiki/frontend/json-body-leaf-budget.md, "The packed
 * envelope"). The edge WAF refuses a JSON body of more than 1000 leaf values with a 403 before any
 * service sees it, and a client whose body would pass that wall sends it as TEXT instead:
 * `{ "packedJson": "<the whole original body, stringified>" }` is ONE leaf however large it is.
 */
export const PACKED_BODY_KEY = 'packedJson';

/**
 * The client's `JSON_BODY_LEAF_BUDGET` (frontend/src/lib/utils/jsonLeafBudget.ts): a client packs a
 * body only ABOVE it, so an envelope holding no more leaves than this is not a path the WAF forced
 * and is refused. Kept equal to the client's number by `packed-body-copies.test.mjs`.
 */
export const PACKED_LEAF_BUDGET = 990;

/** Deepest nesting an unpacked body may have (the real bodies stay under 10 levels). */
export const PACKED_MAX_DEPTH = 16;

/**
 * One route that may carry the envelope: the method, the full path (global prefix included), the
 * most leaves its unpacked body may hold and the most CHARACTERS its packed text may hold. These
 * are the bounds the WAF no longer gives; each route's own file says where its numbers come from.
 * `maxChars` is checked BEFORE `JSON.parse`, so a hostile text costs a length comparison, not a
 * parse (the middleware runs before any route guard or throttle).
 */
export interface PackedRoute {
  method: string;
  path: RegExp;
  maxLeaves: number;
  maxChars: number;
}

const logger = new Logger('PackedBody');

/**
 * Counts the leaves (string, number, boolean, null; objects and arrays count for nothing) and the
 * nesting depth of a parsed JSON value, iteratively, and stops as soon as either passes its cap so
 * a hostile body costs a bounded walk. `exceeded` tells which cap tripped, if any.
 */
export function measureJson(
  value: unknown,
  maxLeaves: number,
  maxDepth: number
): { leaves: number; exceeded: 'leaves' | 'depth' | null } {
  let leaves = 0;
  const stack: Array<[unknown, number]> = [[value, 1]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop() as [unknown, number];
    if (node !== null && typeof node === 'object') {
      if (depth > maxDepth) return { leaves, exceeded: 'depth' };
      for (const child of Object.values(node)) stack.push([child, depth + 1]);
    } else {
      leaves += 1;
      if (leaves > maxLeaves) return { leaves, exceeded: 'leaves' };
    }
  }
  return { leaves, exceeded: null };
}

function refuse(res: Response, where: string, message: string): void {
  logger.warn(`[PACKED] ${where} refused: ${message}`);
  res.status(400).json({ statusCode: 400, message });
}

/**
 * Builds the Express middleware, mounted right after the JSON body parser and before any route or
 * validation pipe: when the parsed body is exactly the packed envelope it is replaced by the object
 * it holds, so every controller, DTO and validator sees the body the client meant.
 *
 * The envelope SKIPS the WAF's leaf rule, so it is a path only for what the WAF cannot parse, and
 * three things bound it here (each a logged 400, never passed on):
 *  - the route must be in `routes` (method and path); no other route takes an envelope;
 *  - the packed text must be at most the route's `maxChars`, checked before it is parsed;
 *  - the unpacked body must hold MORE than {@link PACKED_LEAF_BUDGET} leaves (a small body has no
 *    reason to travel packed);
 *  - and at most the route's `maxLeaves`, at most {@link PACKED_MAX_DEPTH} levels deep.
 * Any other body, packed key or not, passes untouched (a DTO that legitimately names a field
 * `packedJson` next to others is never rewritten). A packed text that is not a JSON object is a 400.
 *
 * Copied byte for byte into every NestJS app that takes a packed body (checked by
 * `.github/scripts/tests/packed-body-copies.test.mjs`); each app names its routes in `packed-routes.ts`.
 */
export function createUnpackJsonBody(routes: readonly PackedRoute[]) {
  return function unpackJsonBody(req: Request, res: Response, next: NextFunction): void {
    const body: unknown = req.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return next();
    const keys = Object.keys(body);
    const packed = (body as Record<string, unknown>)[PACKED_BODY_KEY];
    if (keys.length !== 1 || keys[0] !== PACKED_BODY_KEY || typeof packed !== 'string') {
      return next();
    }
    const path = (req.originalUrl ?? req.url ?? '').split('?')[0].replace(/\/+$/, '');
    const where = `${req.method} ${path}`;
    const route = routes.find((r) => r.method === req.method && r.path.test(path));
    if (!route) {
      refuse(res, where, 'this route does not take a packed body');
      return;
    }
    if (packed.length > route.maxChars) {
      refuse(res, where, `the packed text is over its size cap (${packed.length} chars)`);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(packed);
    } catch {
      refuse(res, where, `the packed text is not valid JSON (${packed.length} chars)`);
      return;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      refuse(res, where, 'the packed text is not a JSON object');
      return;
    }
    const { leaves, exceeded } = measureJson(parsed, route.maxLeaves, PACKED_MAX_DEPTH);
    if (exceeded) {
      refuse(res, where, `the packed body is over its ${exceeded} cap (${route.maxLeaves} leaves)`);
      return;
    }
    if (leaves <= PACKED_LEAF_BUDGET) {
      refuse(res, where, `the packed body holds ${leaves} leaves and fits the budget unpacked`);
      return;
    }
    logger.debug(`[PACKED] ${where} unpacked (${packed.length} chars, ${leaves} leaves)`);
    req.body = parsed;
    next();
  };
}
