/**
 * THE STABLE `code` OF THE REFUSALS OF THE INTERNAL ROUTES (SERVICE-TO-SERVICE CALLS: LYDIA CASHIERS AND ENROLMENT, MODERATION, PAYMENTS, PROFILE NOTIFICATIONS, MEDIA).
 *
 * Each used to be a bare English sentence thrown at one site, so a client could tell it from another
 * only by its prose. A code is a TYPE: the client words it (or ignores it) by the code and never reads
 * the sentence. One code per cause, additive, never renamed. The row is `[status, sentence]`: the
 * status is the one the exception class carries and the sentence is the dev-facing English old
 * clients already read, kept for logs. A site with a dynamic detail passes it as `message`; the code
 * does not move. No code here repeats one of another registry (`refusal-body.spec.ts` checks it).
 */
import { defineRefusals } from './refusal-body';

export const INTERNAL_REFUSALS = {
  DUPLICATE_UUIDS_INVALID: [400, 'duplicateUuids must be 1 to ... uuids'],
  USER_ID_REQUIRED: [400, 'userId is required'],
  CHANNEL_READ_USER_AND_AT_REQUIRED: [400, 'userId and a positive integer at are required'],
  ENTITLEMENT_DEPARTURE_REQUIRED: [
    400,
    'groupId (uuid), userId and departure (integer >= 1) are required',
  ],
  ENTITLEMENT_SCOPE_REQUIRED: [400, 'kind (workspace|channel), scopeId and userId are required'],
  LYDIA_VENDOR_TOKEN_REQUIRED: [400, 'vendorToken is required'],
  LYDIA_CASHIER_PHONE_REQUIRED: [400, 'cashierPhone is required'],
  LYDIA_VERIFIED_REQUIRED: [400, 'verified is required'],
  LYDIA_NUMBER_INVALID: [400, 'number must be current or previous'],
  LYDIA_CLAIM_TOKEN_REQUIRED: [400, 'claimToken is required'],
  LYDIA_CASHIER_ID_REQUIRED: [400, 'cashierId is required'],
  LYDIA_USER_AND_PHONE_REQUIRED: [400, 'userId and phone are required'],
  LYDIA_WHY_INVALID: [400, 'why must be refused or admin'],
  LYDIA_ENROLMENT_BODY_INVALID: [400, 'Only {vendorToken, ready: true, cause: webhook-validated}'],
  ERASURE_ID_REQUIRED: [400, 'erasureId (uuid) is required'],
  MODERATOR_ID_REQUIRED: [400, 'moderatorId is required'],
  PAYMENTS_DATE_RANGE_INVALID: [400, 'from and to must be two ordered YYYY-MM-DD dates'],
  PROFILE_NOTIFICATION_MERGE_REQUIRED: [400, 'recipientId and mergeId are required'],
  PROFILE_NOTIFICATION_OUTCOME_REQUIRED: [
    400,
    'recipientId, requestId and a known outcome are required',
  ],
  PROFILE_NOTIFICATION_REQUEST_REQUIRED: [400, 'requestId and requesterId are required'],
  SUCCESSOR_INVALID: [400, 'successor must be another live account id'],
  ERASURE_PARAM_UNKNOWN: [400, 'the erasure call carries a parameter this service does not know'],
  IMAGE_UNCHECKABLE: [503, 'The image could not be checked, try again'],
  MEDIA_IDS_INVALID: [400, 'mediaIds must hold 1 to 50 ids'],
  MEDIA_CURSOR_INVALID: [400, 'after must be the next value of a previous dry run'],
  MEDIA_JOB_RUNNING: [409, 'This media job is already running'],
} as const;

export type InternalRefusalCode = keyof typeof INTERNAL_REFUSALS;

/**
 * Builds the body of a refusal of the internal routes (service-to-service calls: Lydia cashiers and enrolment, moderation, payments, profile notifications, media).
 *
 * @param code A key of `INTERNAL_REFUSALS`; it decides the status and the default sentence.
 * @param message A site's own sentence (a key, a number) for logs, when it must say more.
 */
export const internalAreaRefusal = defineRefusals(INTERNAL_REFUSALS);
