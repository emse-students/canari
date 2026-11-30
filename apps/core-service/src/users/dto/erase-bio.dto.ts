import {
  type ArgumentMetadata,
  BadRequestException,
  Injectable,
  type PipeTransform,
  ValidationPipe,
} from '@nestjs/common';
import { IsOptional, IsString, MaxLength, type ValidationError } from 'class-validator';
import { BioErasureTakesNoTextError } from '../bio-erasure.errors';

/** Body of `POST /users/:id/bio/erase`: a reason, and NOTHING else - the route takes no text. */
export class EraseBioDto {
  /** Why the bio was erased; held for the moderation journal, never written to the profile. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/**
 * The route's own validation: unlike the global pipe, which silently STRIPS unknown fields, a field
 * other than `reason` is refused with a typed 400 - a `bio` sent to an erasure must be heard, not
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
    return this.inner.transform(value ?? {}, metadata);
  }
}

/** The pipe `@Body(eraseBioPipe)` takes. */
export const eraseBioPipe = new EraseBioPipe();
