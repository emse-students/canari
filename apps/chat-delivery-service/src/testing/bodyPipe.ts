import 'reflect-metadata';
import { ValidationPipe, type Type } from '@nestjs/common';

/**
 * The app's global `ValidationPipe` exactly as `main.ts` builds it, applied to ONE body class: what a
 * handler receives for a given request body, or the 400 the pipe (or a `StrictBody` step) throws.
 * Lets a spec prove "this body is accepted" and "this stray key is refused" without booting HTTP.
 */
const pipe = new ValidationPipe({ whitelist: true, transform: true });

/** Runs `value` through the pipe as the `@Body()` of type `cls`. */
export function parseBody<T>(cls: Type<T>, value: unknown): Promise<T> {
  return pipe.transform(value, { type: 'body', metatype: cls }) as Promise<T>;
}
