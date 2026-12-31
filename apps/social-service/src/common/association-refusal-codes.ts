/**
 * THE STABLE `code` OF THE REFUSALS OF THE ASSOCIATIONS AREA (shop, vault, Lydia cashiers, payment
 * delegation, partnerships, posters, refunds, role history, calendar, guards).
 *
 * Each used to be a bare English sentence thrown at one site. A code is a TYPE: the client words it
 * (or ignores it) by the code and never reads the sentence. One code per cause, additive, never
 * renamed. The row is `[status, sentence]`: the status is the one the exception class carries and
 * the sentence is the dev-facing English old clients already read, kept for logs. A site with a
 * dynamic detail passes it as `message`; the code does not move. The "not found" family of an
 * association, an event, a space or a user lives in `refusal-codes.ts`.
 */
import { refusalBody } from './refusal-body';

export const ASSOCIATION_REFUSALS = {
  AGENDA_EVENT_NOT_AVAILABLE: [400, 'Agenda event not found or not validated yet'],
  AGENDA_LINK_ASSOCIATION_REQUIRED: [400, 'associationId is required to link an agenda event'],
  PAYMENTS_DISABLED: [400, 'Payments are disabled on this platform'],
  PRODUCT_PARENT_ONBOARDING_INCOMPLETE: [
    400,
    'The parent association this club delegates payments to has not completed onboarding, so nothing can be put on sale yet.',
  ],
  PRODUCT_PAYMENT_ONBOARDING_INCOMPLETE: [
    400,
    'Complete the online-payment onboarding before putting a product on sale.',
  ],
  TIER_BASE_EXISTS: [400, 'This association already has a base tier'],
  TIER_VARIANT_EXISTS: [400, 'Tier "..." already exists for this association'],
  AUTHORIZATION_HEADER_MISSING: [400, 'Missing authorization header'],
  BALANCE_TOPUP_CASH_GRANT_REFUSED: [
    400,
    'A balance top-up cannot be granted as a cash sale: it would not credit the Cercle account. Credit the member from the Cercle instead.',
  ],
  BEARER_TOKEN_MISSING: [400, 'Missing Bearer token'],
  CALENDAR_RANGE_INVALID: [400, 'Invalid from or to'],
  CALENDAR_RANGE_REVERSED: [400, 'from must be before or equal to to'],
  CALENDAR_RANGE_TOO_LARGE: [400, 'Date range too large (max ~18 months)'],
  RECURRENCE_UNTIL_REQUIRED: [400, 'A recurring event needs an end date'],
  RECURRENCE_UNTIL_INVALID: [400, 'The end date of a recurring event is not a date'],
  RECURRENCE_UNTIL_BEFORE_START: [400, 'The end date of a recurring event is before its start'],
  RECURRENCE_UNTIL_TOO_FAR: [400, 'A recurring event lasts at most 400 days'],
  RECURRENCE_WEEKDAYS_INVALID: [400, 'Pick between one and seven weekdays'],
  RECURRENCE_INTERVAL_INVALID: [400, 'Repeat every 1 to 12 weeks'],
  RECURRENCE_START_NOT_ON_WEEKDAY: [
    400,
    'The first session must fall on one of the chosen weekdays',
  ],
  RECURRENCE_TIME_IN_DST_GAP: [
    400,
    'A session would fall in the hour skipped at the spring clock change',
  ],
  RECURRENCE_TOO_MANY_SESSIONS: [400, 'A recurring event holds at most 200 sessions'],
  RECURRENCE_NOT_FOR_BREAK: [400, 'A break cannot be recurring'],
  OCCURRENCE_KEY_INVALID: [400, 'The session key is not a t<ms> key'],
  OCCURRENCE_NOT_FOUND: [404, 'That session is not part of this series'],
  OCCURRENCE_NOT_RECURRING: [400, 'This event is not a recurring series'],
  OCCURRENCE_SHIFT_TOO_FAR: [400, 'A session moves by at most one week'],
  OCCURRENCE_DURATION_INVALID: [400, 'A session lasts between 1 minute and 7 days'],
  OCCURRENCE_MOVE_NOT_PENDING: [400, 'That move is not waiting for a validator'],
  OCCURRENCE_SCOPE_INVALID: [400, 'The scope is one or following'],
  OCCURRENCE_CANCEL_ALL: [400, 'Cancelling every session is deleting the event'],
  CASHIER_ACTOR_USER_PHONE_REQUIRED: [400, 'actorId, userId and an E.164 phone are required'],
  CASHIER_ADD_FIELDS_REQUIRED: [
    400,
    'vendorToken, userId, addedByUserId and an E.164 phone are required',
  ],
  CASHIER_ADD_WITH_ROLE_FIELDS_REQUIRED: [
    400,
    'vendorToken, userId, addedByUserId, an E.164 phone and a role are required',
  ],
  CASHIER_CLAIM_TOKEN_REQUIRED: [400, 'claimToken is required'],
  CASHIER_HANDOVER_FIELDS_REQUIRED: [
    400,
    'vendorToken, userId, actorId, previousResponsableId and an E.164 phone are required',
  ],
  CASHIER_PHONE_AND_ROLE_REQUIRED: [
    400,
    'An E.164 phone and a role (tresorier | vendeur) are required',
  ],
  CASHIER_PHONE_REQUIRED: [400, 'An E.164 phone is required'],
  CASHIER_ROLE_INVALID: [400, 'role must be tresorier or vendeur'],
  CHECKOUT_URL_MISSING: [400, 'Payment service did not return a checkout URL'],
  COTISATION_LAST_TIER_DELETE: [
    400,
    'Cannot delete the last cotisation tier while cotisations are enabled',
  ],
  COTISATION_MODE_REQUIRED: [400, 'cotisationMode is required when cotisationEnabled is true'],
  COTISATION_OFF_TIER_ADD: [400, 'Cotisation must be enabled before adding a tier product'],
  COTISATION_OFF_TIER_CHANGE: [400, 'Cotisation must be enabled to change a tier'],
  COTISATION_PREFERENTIAL_PRICE_INVALID: [
    400,
    'The preferential price must be more than zero and less than the full price',
  ],
  COTISATION_SLUG_TOO_LONG: [
    400,
    'The association slug is too long to name a cotisation tier within the tag length',
  ],
  DELEGATION_ALREADY_A_PARENT: [
    400,
    'This association already receives delegated payments from others and cannot delegate its own',
  ],
  DELEGATION_NO_PENDING_REQUEST: [400, 'No pending delegation request from this association'],
  DELEGATION_NOT_TO_YOU: [400, 'This association does not delegate payments to you'],
  DELEGATION_ONBOARDING_INCOMPLETE: [
    400,
    'Complete your payment account onboarding before accepting delegated payments',
  ],
  DELEGATION_PARENT_DELEGATES: [
    400,
    'The chosen parent association itself delegates its payments and cannot be a parent',
  ],
  DELEGATION_TO_SELF: [400, 'An association cannot delegate payments to itself'],
  DIRECTORY_CAMPUS_UNKNOWN: [400, 'Unknown campus: ...'],
  DIRECTORY_FORMATION_UNKNOWN: [400, 'Unknown formation: ...'],
  DIRECTORY_SCOPE_UNKNOWN: [400, 'Unknown scope: ...'],
  DOCUMENT_NAME_EMPTY: [400, 'Document name cannot be empty'],
  DOCUMENT_PROTECTED_NOT_PUBLIC: [400, 'A password-protected document cannot be made public'],
  EVENT_IMAGE_TOO_LARGE: [400, 'Event image must be at most 8 MB'],
  ICON_TOO_LARGE: [400, 'Icon must be at most ... bytes'],
  ICON_TYPE_UNSUPPORTED: [400, 'Icon must be JPEG, PNG, or WebP'],
  IMAGE_TYPE_UNSUPPORTED: [400, 'Image must be JPEG, PNG, or WebP'],
  LOGO_STORAGE_FAILED: [400, 'Logo storage failed: ...'],
  LOGO_TOO_LARGE: [400, 'Logo must be at most ... bytes'],
  LOGO_TYPE_UNSUPPORTED: [400, 'Logo must be JPEG, PNG, or WebP'],
  LYDIA_ACCOUNT_NOT_LINKED: [400, 'No Lydia account is linked to this association'],
  LYDIA_BUSINESS_LINK_TOKENS_REQUIRED: [
    400,
    'A Lydia Business link needs its vendor token and private token',
  ],
  LYDIA_CHECKOUT_FIELDS_REQUIRED: [400, 'checkoutId, requestId and vendorToken are required'],
  MEDIA_SERVICE_NO_MEDIA_ID: [400, 'Media service returned no mediaId'],
  MEMBER_ALREADY: [400, 'User is already a member'],
  MEMBER_USER_ID_REQUIRED: [400, 'userId is required'],
  PARTNERSHIP_NOT_CODE_POOL: [400, 'Codes can only be added to a code_pool partnership'],
  PARTNERSHIP_SHARED_CODE_MISPLACED: [
    400,
    'sharedCode may only be set on a shared_code partnership',
  ],
  PARTNERSHIP_SHARED_CODE_REQUIRED: [400, 'sharedCode is required for shared_code mode'],
  PARTNERSHIP_STATIC_TEXT_MISPLACED: [400, 'staticText may only be set on a text partnership'],
  PARTNERSHIP_STATIC_TEXT_REQUIRED: [400, 'staticText is required for text mode'],
  POSTER_LAYOUT_INVALID_JSON: [400, 'layoutText is not valid JSON'],
  POSTER_LAYOUT_NOT_OBJECT: [400, 'layoutText must be a JSON object'],
  POSTER_PUBLICATION_BODY_INVALID: [400, 'Publication body must be { carte, fingerprint }'],
  POSTER_PUBLICATION_CARTE_INVALID_JSON: [400, 'Publication carte text is not valid JSON'],
  POSTER_PUBLICATION_FINGERPRINT_INVALID: [
    400,
    'Publication body must be { carte, fingerprint } with a 64-character lowercase hex fingerprint',
  ],
  POSTER_PUBLICATION_PAYLOAD_INVALID: [400, 'Publication payload is empty or malformed'],
  PRICING_GRID_NO_AMOUNT: [
    400,
    'The pricing grid does not sell this product to that person, so there is no amount to record.',
  ],
  PRODUCT_AMOUNT_CENTS_REQUIRED: [400, 'amountCents is required for this product'],
  PRODUCT_AMOUNT_MISSING: [400, 'No amount provided for this product'],
  PRODUCT_CUSTOM_AMOUNT_RANGE_INVALID: [400, 'customAmountMinCents must be ≤ customAmountMaxCents'],
  PRODUCT_DERIVE_VARIANT_KEY_MISUSED: [
    400,
    'deriveVariantKey applies to a membership tier sent without a variantKey',
  ],
  PRODUCT_NOT_FOR_YOUR_SITUATION: [400, 'This is not available for your situation.'],
  PRODUCT_OUT_OF_STOCK: [400, 'Ce produit est en rupture de stock'],
  PRODUCT_PURCHASE_LIMIT_REACHED: [400, "Limite d'achats atteinte pour ce produit"],
  PRODUCT_WEBHOOK_NOT_CONFIGURED: [400, 'Product webhook not configured'],
  ROLE_HISTORY_YEARS_REVERSED: [400, 'startYear must be ≤ endYear'],
  UPDATE_EMPTY: [400, 'Nothing to update'],
  UPLOAD_FILE_MISSING: [400, 'Missing file'],
  UPLOAD_NO_FILE: [400, 'No file provided'],
  WEBHOOK_DELETE_NOT_FAILED: [400, 'Only a failed delivery can be deleted'],
  WEBHOOK_PAYER_ERASED: [400, 'The payer account of this delivery was erased: it is closed'],
  WEBHOOK_RETRY_NOT_FAILED: [400, 'Only a failed delivery can be retried'],
  ASSOCIATION_ADMIN_REQUIRED: [403, 'Association admin or global admin required'],
  ASSOCIATION_PERMISSION_MISSING: [403, 'Insufficient permissions in this association'],
  PLATFORM_ADMIN_ELEVATION_REQUIRED: [
    403,
    'A platform admin acts inside an association as one of its members: add yourself with the right first',
  ],
  PLATFORM_ADMIN_FLAG_NOT_APPLICABLE: [
    403,
    'This right does not exist on this kind of association: seating yourself would not help',
  ],
  BALANCE_TOPUP_CREATE_ADMIN_ONLY: [
    403,
    'Only platform global admins may create Cercle balance_topup products',
  ],
  BALANCE_TOPUP_MODIFY_ADMIN_ONLY: [
    403,
    'Only platform global admins may modify Cercle balance_topup products',
  ],
  BDE_MANAGE_ASSO_REQUIRED: [403, 'Global admin or BDE MANAGE_ASSO permission required'],
  BDE_SUPER_ADMIN_REQUIRED: [403, 'Global admin or BDE super-admin required'],
  BREAK_BDE_ONLY: [403, 'Only the BDE decides whether an entry is a school-wide break'],
  COORGANISER_CALLER_REQUIRED: [403, 'A co-organiser change needs a caller'],
  DELEGATION_NOT_TO_YOU_FORBIDDEN: [403, 'This association does not delegate its payments to you'],
  DOCUMENT_REVIEWER_REQUIRED: [403, 'Document reviewer access required'],
  EVENT_ID_TAKEN: [409, 'This event id is already taken'],
  EVENT_DELETED: [410, 'This event was deleted'],
  EVENT_REJECTED_BY_MODERATION: [410, 'This event was rejected by moderation'],
  EVENT_FILING_FORBIDDEN: [403, 'You may not file events for this association'],
  EVENT_TARGET_VALIDATE_REQUIRED: [
    403,
    "VALIDATE_EVENTS in the BDE of the target association's space required",
  ],
  EVENT_VALIDATE_OR_ADMIN_REQUIRED: [
    403,
    "VALIDATE_EVENTS in the BDE of the event association's space, or global admin, required",
  ],
  GUARD_ASSOCIATION_CONTEXT_MISSING: [403, 'Missing user or association context'],
  GUARD_USER_CONTEXT_MISSING: [403, 'Missing user context'],
  IMAGE_NOT_YOURS: [403, 'That image is not yours to use'],
  INSTITUTION_CREATE_ADMIN_ONLY: [403, 'Only a global admin creates an institution'],
  NOT_AN_ASSOCIATION_MEMBER: [403, 'You are not a member of this association'],
  PARENT_BDE_MANAGE_ASSO_REQUIRED: [
    403,
    "Global admin or MANAGE_ASSO in the association's parent BDE required",
  ],
  PAYOUT_ACCOUNT_PERMISSION_REQUIRED: [403, 'MANAGE_PAYOUT_ACCOUNT permission required'],
  PROPOSE_EVENT_REQUIRED: [403, 'PROPOSE_EVENT flag or BDE admin required'],
  ROLE_HISTORY_FORBIDDEN: [403, 'Forbidden'],
  VAULT_FILE_NOT_YOURS: [403, 'That file is not yours to add'],
  CASHIER_ROW_NOT_LIVE: [404, 'the row is no longer live on the Business of ...'],
  CHECKOUT_NOT_FOUND: [404, 'Checkout not found'],
  DOCUMENT_NOT_FOUND: [404, 'Document not found'],
  MEMBER_NOT_FOUND: [404, 'Member not found'],
  PAYMENT_NOT_FOUND: [404, 'Payment not found'],
  POSTER_PROJECT_NOT_FOUND: [404, 'Poster project not found'],
  POSTER_ZONE_NOT_FOUND: [404, 'Zone not found'],
  PRODUCT_RESERVED_TO_TAGS: [
    403,
    'This product is reserved to users holding one of the required tags',
  ],
  PRODUCT_NOT_AVAILABLE: [404, 'Product not found or inactive'],
  PRODUCT_NOT_FOUND: [404, 'Product not found'],
  PURCHASE_NOT_FOUND: [404, 'Purchase not found'],
  REFUND_NOT_FOUND: [404, 'Refund not found'],
  ROLE_HISTORY_NOT_FOUND: [404, 'Role history entry not found'],
  ROLE_HISTORY_VANISHED_AFTER_CREATE: [404, 'Role history entry not found after create'],
  ROLE_HISTORY_VANISHED_AFTER_UPDATE: [404, 'Role history entry not found after update'],
  WEBHOOK_DELIVERY_NOT_FOUND: [404, 'Webhook delivery not found'],
  // Association creation requests (owner, 2026-12-24): a student files, the BDE decides.
  ASSOCIATION_REQUEST_KIND_INVALID: [
    400,
    'A request is for an association or a list, never an institution',
  ],
  ASSOCIATION_REQUEST_NAME_REQUIRED: [400, 'A request needs a name'],
  ASSOCIATION_REQUEST_NO_BDE: [400, 'No BDE governs your space, so there is nobody to ask'],
  ASSOCIATION_REQUEST_BDE_CHOICE_REQUIRED: [400, 'Choose which BDE the new entity depends on'],
  ASSOCIATION_REQUEST_BDE_NOT_YOURS: [400, 'That BDE does not govern one of your spaces'],
  ASSOCIATION_REQUEST_DECIDE_FORBIDDEN: [
    403,
    'Only the BDE managers or a platform admin decide a request',
  ],
  ASSOCIATION_REQUEST_NOT_FOUND: [404, 'Association request not found'],
  ASSOCIATION_REQUEST_DUPLICATE_PENDING: [
    409,
    'You already have a pending request of this name for this BDE',
  ],
  ASSOCIATION_REQUEST_ALREADY_DECIDED: [409, 'This request was already decided'],
  ASSOCIATION_REQUEST_BDE_GONE: [409, 'The BDE of this request no longer governs a space'],
  ASSOCIATION_REQUEST_TOO_MANY_PENDING: [
    409,
    'Too many pending requests: wait for a decision or withdraw one',
  ],
  DOCUMENT_NAME_TAKEN: [409, 'A document named "..." already exists in this vault'],
  ROLE_HISTORY_CHANGED: [409, 'Role history entry changed meanwhile - reload and retry'],
  VAULT_QUOTA_EXCEEDED: [
    413,
    'Upload would exceed the vault quota (... bytes). Currently used: ... bytes.',
  ],
  SPACE_READER_FEED_AUDIENCE_MISSING: [500, 'A space-reader feed needs a campus and a formation'],
  AGENDA_SIGNING_NOT_CONFIGURED: [503, 'Agenda signing is not configured'],
  BUSINESS_KEY_STORAGE_NOT_CONFIGURED: [503, 'Business key storage is not configured'],
  LYDIA_BUSINESS_NOT_FOUND: [404, 'No single association holds that Lydia Business'],
  CASHIER_NUMBER_UNREADABLE: [503, "The cashier's number cannot be read"],
  CASHIER_PHONE_STORAGE_NOT_CONFIGURED: [503, 'Cashier phone storage is not configured'],
  HEIR_NUMBER_UNREADABLE: [503, "The heir's cashier number cannot be read"],
  NUMBER_UNREADABLE: [503, 'The number cannot be read'],
  RESPONSABLE_NUMBER_NOT_STORED: [503, "The Responsable's number is not stored"],
  RESPONSABLE_NUMBER_UNREADABLE: [503, "The Responsable's number cannot be read"],
  RESPONSABLE_OTHER_NUMBER_UNREADABLE: [503, "The Responsable's other number cannot be read"],
  VAULT_FILE_CHECK_FAILED: [503, 'The file could not be checked, try again'],
} as const;

export type AssociationRefusalCode = keyof typeof ASSOCIATION_REFUSALS;

/**
 * Builds the body of an associations-area refusal.
 *
 * @param code A key of `ASSOCIATION_REFUSALS`; it decides the status and the default sentence.
 * @param message A site's own sentence (a number, a name) for logs, when it must say more.
 */
export function associationRefusal(code: AssociationRefusalCode, message?: string) {
  const [statusCode, sentence] = ASSOCIATION_REFUSALS[code];
  return refusalBody(statusCode, code, message ?? sentence);
}
