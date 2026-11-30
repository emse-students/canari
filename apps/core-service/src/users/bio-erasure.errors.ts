import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';

/**
 * Every way a moderator's erasure of a bio can be refused, as a TYPE with a stable `code` in the
 * body (a distinction carried in prose is a distinction exactly one call site will make). The client
 * words each from its code and never from `message`.
 */
export const BIO_ERASURE_CODES = {
  /** 400 - the body carried a field other than `reason`: an erasure takes no text, never a rewrite. */
  takesNoText: 'BIO_ERASURE_TAKES_NO_TEXT',
  /** 409 - the person's account is being erased: nothing is recorded about it. */
  accountBeingErased: 'BIO_ERASURE_ACCOUNT_BEING_ERASED',
  /** 503 - social-service could not be asked whether the caller moderates the person. */
  scopeUnavailable: 'BIO_ERASURE_SCOPE_UNAVAILABLE',
} as const;

/**
 * The typed codes of a refused moderation act that social-service may answer a scope question with
 * (`apps/social-service/src/spaces/bde-moderation.ts`, pinned by `bio-erasure.spec.ts`). A 403 carrying
 * anything else is no verdict on the scope.
 */
export const BIO_SCOPE_REFUSAL_CODES: readonly string[] = [
  'MODERATOR_REQUIRED',
  'MODERATION_OUT_OF_SCOPE',
  'MODERATION_OUTSIDE_OWN_INSTITUTION',
  'MODERATION_RESERVED_TO_PLATFORM_ADMIN',
];

/** A bio is ERASED, never rewritten (owner, 2026-11-15, decision 16): any field but `reason` is refused. */
export class BioErasureTakesNoTextError extends BadRequestException {
  constructor(readonly fields: string[]) {
    super({
      code: BIO_ERASURE_CODES.takesNoText,
      message: 'A bio is erased, never rewritten: the request takes a reason and nothing else.',
    });
  }
}

/**
 * social-service answered that the caller does not moderate this person. `code` is ITS typed code,
 * one of {@link BIO_SCOPE_REFUSAL_CODES} (`MODERATOR_REQUIRED`, `MODERATION_OUT_OF_SCOPE`,
 * `MODERATION_OUTSIDE_OWN_INSTITUTION`, `MODERATION_RESERVED_TO_PLATFORM_ADMIN`), forwarded
 * untouched so the one client wording of a refused moderation act covers this route too.
 */
export class BioErasureOutOfScopeError extends ForbiddenException {
  constructor(
    readonly code: string,
    message: string
  ) {
    super({ code, message });
  }
}

/**
 * The question "does the caller moderate this person" got no answer (social-service down, a timeout,
 * a malformed reply). A failure to ASK is not an answer: nothing is erased.
 */
export class BioErasureScopeUnavailableError extends HttpException {
  constructor(detail: string) {
    super(
      {
        code: BIO_ERASURE_CODES.scopeUnavailable,
        message: `The moderation scope could not be verified: ${detail}`,
      },
      HttpStatus.SERVICE_UNAVAILABLE
    );
  }
}

/**
 * The person's account is being erased (an `account_erasure_jobs` row is open). Recording the erased
 * text now would leave it behind an account that is leaving, so nothing is written (409).
 */
export class BioErasureAccountBeingErasedError extends ConflictException {
  constructor() {
    super({
      code: BIO_ERASURE_CODES.accountBeingErased,
      message: 'This account is being erased: its bio is not recorded and nothing is changed.',
    });
  }
}
