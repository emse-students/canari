import { applyDecorators, BadRequestException, Logger } from '@nestjs/common';
import { Expose, Transform, type TransformFnParams, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  getMetadataStorage,
  MaxLength,
  registerDecorator,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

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

/**
 * An opaque string (an MLS message, a KeyPackage, a GroupInfo, any base64 blob the server stores and
 * never parses) capped at `max` characters, checked ONLY when the value is a string: absent, null or
 * a wrong type passes to the handler, which answers its own typed code. The server never reads the
 * content; the cap only bounds what one field may cost.
 */
export function BoundedString(max: number): PropertyDecorator {
  return applyDecorators(
    ValidateIf((_obj, value) => typeof value === 'string'),
    MaxLength(max)
  );
}

/**
 * An array of nested objects of class `cls`, capped at `max` entries. Checked ONLY when the value is
 * an array, so a wrong type reaches the handler and its own typed refusal; an entry that is not an
 * object is the pipe's generic 400. The nested class drops (or, under {@link StrictBody},
 * refuses) any key it does not declare.
 */
export function NestedEach(cls: new () => object, max: number): PropertyDecorator {
  return applyDecorators(
    ValidateIf((_obj, value) => Array.isArray(value)),
    ArrayMaxSize(max),
    ValidateNested({ each: true }),
    Type(() => cls)
  );
}

/** The key the strict-body step hangs on: exposed so it runs on EVERY body, even one with no key. */
const STRICT_STEP = '__strictBodyKeys';

/**
 * A request body that refuses the keys it does not declare (the class-level form of
 * {@link NoStrayKeys}). The global pipe's `whitelist` would DROP such a key silently; a key no
 * caller should send is a signal (an old client, a probe, a typo), so it is a 400 instead, and the
 * warn line names the class and the key NAMES, never a value. Allowed keys are the properties the
 * class declares to class-validator or class-transformer, so a new field is allowed by declaring it.
 *
 * Apply it right after the class (`StrictBody()(Dto)`) or as a class decorator, below its property
 * decorators. It registers one exposed step that class-transformer runs on every body, a body with
 * no key at all included.
 */
export function StrictBody(): ClassDecorator {
  return (target) => {
    const declared = new Set<string>(
      getMetadataStorage()
        .getTargetValidationMetadatas(target, null as never, false, false)
        .map((m) => m.propertyName)
    );
    const name = target.name;
    Expose()(target.prototype, STRICT_STEP);
    Transform(
      ({ value, obj }: TransformFnParams) => {
        if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return value;
        const stray = Object.keys(obj as object).filter(
          (k) => k !== STRICT_STEP && !declared.has(k)
        );
        if (stray.length > 0) {
          looseBodyLogger.warn(
            `[BODY] ${name} refused: ${stray.length} key(s) outside the declared set: ${stray
              .slice(0, 8)
              .map((k) => JSON.stringify(k.slice(0, 40)))
              .join(',')}`
          );
          throw new BadRequestException('Request body carries a field this route does not accept');
        }
        return value;
      },
      { toClassOnly: true }
    )(target.prototype, STRICT_STEP);
  };
}
