import {
  type ArgumentMetadata,
  BadRequestException,
  Injectable,
  type PipeTransform,
  ValidationPipe,
} from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  type ValidationError,
} from 'class-validator';
import { BioErasureTakesNoTextError } from '../bio-erasure.errors';

/**
 * Body of `POST /users/:id/bio/erase`: a REQUIRED reason, an optional `reasonShown`, and NOTHING else -
 * the route takes no text.
 */
export class EraseBioDto {
  /** Why the bio was erased: REQUIRED, recorded with the erased text (`bio_erasures`). */
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;

  /**
   * True when the dialog told the moderator that the person reads this reason (decision 14). Absent or
   * false (an older build): the notice is sent without the reason.
   */
  @IsOptional()
  @IsBoolean()
  reasonShown?: boolean;
}

/**
 * The route's own validation: unlike the global pipe, which silently STRIPS unknown fields, a field
 * other than `reason` and `reasonShown` is refused with a typed 400 - a `bio` sent to an erasure must be heard, not
 * dropped. A malformed `reason` is the ordinary 400.
 */
@Injectable()
class EraseBioPipe implements PipeTransform {
  private readonly inner = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    exceptionFactory: (errors: ValidationError[]) => {
      const extra = errors.filter((e) => e.constraints && 'whitelistValidation' in e.constraints);
      if (extra.length > 0) return new BioErasureTakesNoTextError(extra.map((e) => e.property));
      return new BadRequestException(errors.flatMap((e) => Object.values(e.constraints ?? {})));
    },
  });

  transform(value: unknown, metadata: ArgumentMetadata): Promise<unknown> {
    // The metatype is named HERE, not read from the handler's parameter: the handler types its body
    // `unknown`, so the GLOBAL pipe (which runs first and strips unknown fields) sees a plain Object
    // and passes the body through untouched, leaving this pipe the raw body to refuse.
    return this.inner.transform(value ?? {}, { ...metadata, metatype: EraseBioDto });
  }
}

/** The pipe `@Body(eraseBioPipe)` takes. */
export const eraseBioPipe = new EraseBioPipe();
