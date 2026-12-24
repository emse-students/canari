import { applyDecorators } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ValidateIf, ValidateNested } from 'class-validator';

/**
 * Body-field decorators that bound what the WAF leaf guard counts WITHOUT taking a handler's typed
 * refusal away (docs/wiki/infrastructure/request-body-ceiling.md). The global `ValidationPipe` would
 * otherwise answer a generic 400 before the handler could answer `DUPLICATE_UUIDS_INVALID` and its
 * siblings, and a wrong type is the handler's to classify, not the pipe's.
 */

/**
 * An array capped at `max` entries, checked ONLY when the value is an array: absent, null or a wrong
 * type passes through to the handler, which answers its own typed code. Pick `max` at or above the
 * handler's own bound so the handler's refusal stays the one a caller sees.
 */
export function BoundedArray(max: number): PropertyDecorator {
  return applyDecorators(
    ValidateIf((_obj, value) => Array.isArray(value)),
    ArrayMaxSize(max)
  );
}

/** A nested object validated ONLY when the value is an object; anything else reaches the handler. */
export function NestedIfObject(cls: new () => object): PropertyDecorator {
  return applyDecorators(
    ValidateIf((_obj, value) => value !== null && typeof value === 'object'),
    ValidateNested(),
    Type(() => cls)
  );
}
