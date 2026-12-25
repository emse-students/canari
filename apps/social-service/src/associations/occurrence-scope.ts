import { BadRequestException } from '@nestjs/common';
import { associationRefusal } from '../common/association-refusal-codes';

/**
 * The `?scope=` of an occurrence route: absent means "this session only", `one` and `following` are
 * the two scopes, anything else is a typed 400 - a typo must never silently change one session when
 * the caller meant the following ones.
 */
export function occurrenceScopeOf(raw: string | undefined): 'one' | 'following' {
  if (raw === undefined || raw === '' || raw === 'one') return 'one';
  if (raw === 'following') return 'following';
  throw new BadRequestException(associationRefusal('OCCURRENCE_SCOPE_INVALID'));
}
