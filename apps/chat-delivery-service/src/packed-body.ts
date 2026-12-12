import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/**
 * THE ONE KEY OF A PACKED REQUEST BODY (docs/wiki/frontend/json-body-leaf-budget.md, "The packed
 * envelope"). The edge WAF refuses a JSON body of more than 1000 leaf values with a 403 before any
 * service sees it, and a client whose body would pass that wall sends it as TEXT instead:
 * `{ "packedJson": "<the whole original body, stringified>" }` is ONE leaf however large it is.
 */
export const PACKED_BODY_KEY = 'packedJson';

const logger = new Logger('PackedBody');

/**
 * Express middleware, mounted right after the JSON body parser and before any route or validation
 * pipe: when the parsed body is exactly the packed envelope it is replaced by the object it holds,
 * so every controller, DTO and validator sees the body the client meant and nothing downstream knows
 * the wall existed. Any other body, packed key or not, passes untouched (a DTO that legitimately
 * names a field `packedJson` next to others is never rewritten). A packed text that is not a JSON
 * object is a 400 here, logged, never passed on as an empty body.
 *
 * Copied byte for byte into every NestJS app that takes a packed body (checked by
 * `.github/scripts/tests/packed-body-copies.test.mjs`).
 */
export function unpackJsonBody(req: Request, res: Response, next: NextFunction): void {
  const body: unknown = req.body;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return next();
  const keys = Object.keys(body);
  const packed = (body as Record<string, unknown>)[PACKED_BODY_KEY];
  if (keys.length !== 1 || keys[0] !== PACKED_BODY_KEY || typeof packed !== 'string') return next();
  const where = `${req.method} ${(req.originalUrl ?? req.url ?? '').split('?')[0]}`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(packed);
  } catch {
    logger.warn(
      `[PACKED] ${where} refused: the packed text is not valid JSON (${packed.length} chars)`
    );
    res.status(400).json({ statusCode: 400, message: 'packedJson is not valid JSON' });
    return;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    logger.warn(`[PACKED] ${where} refused: the packed text is not a JSON object`);
    res.status(400).json({ statusCode: 400, message: 'packedJson must hold a JSON object' });
    return;
  }
  logger.debug(`[PACKED] ${where} unpacked (${packed.length} chars)`);
  req.body = parsed;
  next();
}
