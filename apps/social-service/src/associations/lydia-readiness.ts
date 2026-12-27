import { ConflictException } from '@nestjs/common';

/**
 * Why an association's `lydiaOnboardingComplete` last changed (migration 118). The two `request-*`
 * causes are Lydia's own answer to a real `request/do` (error 5, the Business is not validated;
 * error 2701, the Business is blocked), the only fact Lydia gives about a Business's state
 * (lydia-api.md); `request-key-invalid` is error 102 or 103 on a real `request/do` (the association's own
 * payment credentials refused, 2026-12-27); `webhook-validated` is the UNSIGNED `BUSINESS_VALIDATED` webhook (risk accepted by
 * the owner, 2026-10-30), `admin` the global admin's "Valider l'onboarding".
 */
export type LydiaReadinessCause =
  | 'webhook-validated'
  | 'admin'
  | 'request-refused'
  | 'request-blocked'
  | 'request-key-invalid';

/** The causes that are Lydia's OWN refusal of a Business on a real `request/do` (error 5, 2701, 102 or 103). */
export type LydiaRefusalCause = Extract<
  LydiaReadinessCause,
  'request-refused' | 'request-blocked' | 'request-key-invalid'
>;

/** Every cause, for the readers that check a value they did not write. */
export const LYDIA_READINESS_CAUSES: readonly LydiaReadinessCause[] = [
  'webhook-validated',
  'admin',
  'request-refused',
  'request-blocked',
  'request-key-invalid',
];

/** Whether `cause` is Lydia's own refusal of a Business (error 5, 2701, 102 or 103 on a real request). */
export function isLydiaRefusalCause(
  cause: LydiaReadinessCause | null | undefined
): cause is LydiaRefusalCause {
  return (
    cause === 'request-refused' || cause === 'request-blocked' || cause === 'request-key-invalid'
  );
}

/** The tag of every readiness line: a transition, a replay and a revert. */
export const LYDIA_READINESS_LOG_TAG = '[LYDIA-READINESS]';

/**
 * The `code` of the 409 answered when an association's payments cannot be taken because its Lydia
 * Business (or its approved parent's) is not validated or not linked. Mirrored in
 * `libs/contracts/lydia-refusal-codes.json` and the frontend's `paymentRefusal.ts`.
 */
export const PAYMENTS_NOT_ACTIVATED = 'PAYMENTS_NOT_ACTIVATED';

/** The `code` of the same 409 when Lydia itself refused the Business (error 5 or 2701 on a real request). */
export const PAYMENTS_BLOCKED = 'PAYMENTS_BLOCKED';

/**
 * The `code` of the same 409 when Lydia refused the association's OWN payment credentials (error 102
 * or 103 on a real `request/do`: "Token marchand invalide"). The payer is told the association's
 * payment setup has a problem and its organisers are warned, never Lydia's sentence; the answer
 * they gave is kept and resumes once the credentials are fixed. Mirrored in
 * `libs/contracts/lydia-refusal-codes.json` and the frontend's `paymentRefusal.ts`.
 */
export const PAYMENTS_CREDENTIALS_INVALID = 'PAYMENTS_CREDENTIALS_INVALID';

/**
 * The `code` of the 409 refusing to start a `business/create` while another one's outcome is not
 * known (`associations."lydiaEnrolmentStartedAt"`, migration 118).
 */
export const LYDIA_ENROLMENT_IN_FLIGHT = 'LYDIA_ENROLMENT_IN_FLIGHT';

/**
 * The `code` of the 503 the internal readiness route answers for a `BUSINESS_VALIDATED` naming the
 * PENDING token of an enrolment not linked yet: an expected retry, which core logs at WARN. Every
 * other failure to apply carries no such code and stays an ERROR.
 */
export const LYDIA_ENROLMENT_PENDING = 'LYDIA_ENROLMENT_PENDING';

/**
 * The longest refusal sentence kept (`lydiaReadinessDetail`, migration 207). Lydia's sentences are
 * short; the cap only bounds what a hostile or broken answer can write.
 */
export const LYDIA_READINESS_DETAIL_MAX = 300;

/**
 * Lydia's refusal sentence as stored: control characters folded to spaces, trimmed, capped; null when
 * nothing readable is left. DISPLAY ONLY - the decision is the typed cause, never this text.
 */
export function cleanLydiaRefusalDetail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // oxlint-disable-next-line no-control-regex -- stripping control characters is the point
  const text = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  // Capped on a code-point boundary, never through a surrogate pair.
  return text ? Array.from(text).slice(0, LYDIA_READINESS_DETAIL_MAX).join('') : null;
}

/**
 * The typed 409 for a payment target that is not ready: `PAYMENTS_CREDENTIALS_INVALID` when Lydia
 * refused the Business's credentials (`request-key-invalid`), `PAYMENTS_BLOCKED` when Lydia ITSELF
 * refused the Business (error 5 or 2701 on a real `request/do`), and
 * `PAYMENTS_NOT_ACTIVATED` otherwise (the Business is not validated yet: an enrolment in progress).
 * The payer is told the two apart and never Lydia's sentence (owner, 2026-12-10); the managers read
 * it on their payments card. ONE builder for `assertPaymentsReady`, `preparePurchase`,
 * `decidePurchase` and the checkout refusals, so the payer reads the same sentence whichever path
 * refused.
 */
export function paymentsNotReady(
  cause: LydiaReadinessCause | null | undefined,
  delegated: boolean
): ConflictException {
  if (cause === 'request-key-invalid') {
    return new ConflictException({
      statusCode: 409,
      code: PAYMENTS_CREDENTIALS_INVALID,
      delegated,
      message: 'The payment credentials of this association were refused by the payment provider',
    });
  }
  if (cause === 'request-blocked' || cause === 'request-refused') {
    return new ConflictException({
      statusCode: 409,
      code: PAYMENTS_BLOCKED,
      delegated,
      message: 'Lydia refused the payment account of this association',
    });
  }
  return new ConflictException({
    statusCode: 409,
    code: PAYMENTS_NOT_ACTIVATED,
    delegated,
    message: 'This association cannot receive online payments yet',
  });
}
