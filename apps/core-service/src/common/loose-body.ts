import { applyDecorators, Logger } from '@nestjs/common';
import { Transform, type TransformFnParams, Type } from 'class-transformer';
import { ArrayMaxSize, registerDecorator, ValidateIf, ValidateNested } from 'class-validator';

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

const looseBodyLogger = new Logger('LooseBody');

/**
 * A nested object whose keys must all be in `allowed`: the whitelist of the nested class would DROP
 * any other key silently, where the handler answers a typed refusal. When an object carries one, this
 * logs it at warn and throws `makeError()` (a typed `HttpException`, so the pipe lets it through as
 * the answer). Anything that is not a plain object passes to the handler, which classifies it.
 */
export function OnlyKeys(allowed: readonly string[], makeError: () => Error): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name: 'onlyKeys',
      target: target.constructor,
      propertyName: propertyKey as string,
      validator: {
        validate(value: unknown) {
          if (value === null || typeof value !== 'object' || Array.isArray(value)) return true;
          const stray = Object.keys(value).filter((k) => !allowed.includes(k));
          if (stray.length === 0) return true;
          looseBodyLogger.warn(
            `[BODY] ${target.constructor.name}.${String(propertyKey)} refused: ${stray.length} key(s) outside the declared set`
          );
          throw makeError();
        },
      },
    });
  };
}

/**
 * The whole body (or nested object) may carry only the keys in `allowed`: the whitelist would DROP
 * any other key silently (and class-validator strips BEFORE any validator runs, so a validator cannot
 * see it), where a strict contract (a 400 for a field it does not know) must stay strict. It runs as
 * a class-transformer step on ONE declared property, which sees the source object. A stray key is
 * logged at warn and refused with `makeError()`. Put it on a property every valid body carries: the
 * step is skipped when that property is absent, and the handler's own check then refuses the body.
 */
export function NoStrayKeys(allowed: readonly string[], makeError: () => Error): PropertyDecorator {
  return Transform(({ value, obj }: TransformFnParams) => {
    const stray = Object.keys(obj as object).filter((k) => !allowed.includes(k));
    if (stray.length > 0) {
      looseBodyLogger.warn(`[BODY] refused: ${stray.length} key(s) outside the declared set`);
      throw makeError();
    }
    return value;
  });
}
