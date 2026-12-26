import { createParamDecorator, type ExecutionContext, Logger } from '@nestjs/common';

const logger = new Logger('OpenBody');

/**
 * The request body exactly as the parser (JSON, urlencoded, or multer's text fields) produced it, past
 * the global `ValidationPipe`, for a route whose body is a signed field SET the sender chooses.
 *
 * Lydia's request callback is signed over "every received field except `sig`"
 * (`lydia-callback-verification.ts`): a declared class with `whitelist: true` would drop the fields it
 * did not name and the signature could never verify again, and the business webhook's diagnostics name
 * the fields Lydia ACTUALLY sent (a provider adds fields at will). Both routes are PUBLIC, so the
 * size is bounded before this runs (`NoFilesInterceptor` with `LYDIA_CALLBACK_BODY_LIMITS`), and
 * every value is read through a `typeof` check in the handler. This is the single declared exception
 * to "a body is a validated class"; a custom decorator is invisible to the pipe by design
 * (`validateCustomDecorators` is off) and to the leaf guard, which is why it is named and tested.
 */
export const OpenBody = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const body = ctx.switchToHttp().getRequest<{ body?: unknown }>().body;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    logger.debug('[BODY] open body is not an object: handler sees an empty one');
    return {};
  }
  return body as Record<string, unknown>;
});
