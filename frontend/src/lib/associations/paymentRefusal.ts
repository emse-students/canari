import { m } from '$lib/paraglide/messages';
import { SocialApiError } from '$lib/associations/api';
import { formatAmount } from '$lib/forms/fillAnswers';

/** The body `code` of a write that sells or collects money on an institution. */
const ASSOCIATION_KIND_DOES_NOT_SELL = 'ASSOCIATION_KIND_DOES_NOT_SELL';

/** The body `code` of a paid write on a list with no APPROVED payment delegation (owner, 2026-11-02). */
const LIST_DELEGATE_REQUIRED = 'LIST_DELEGATE_REQUIRED';

/** The body `code` refusing a Lydia account of a list's own: it collects through a delegate. */
const LIST_NO_OWN_LYDIA_ACCOUNT = 'LIST_NO_OWN_LYDIA_ACCOUNT';

/** The body `code` refusing an acceptance by anyone but the receiver's own managers or the admin. */
const DELEGATION_ACCEPT_RECEIVER_ONLY = 'DELEGATION_ACCEPT_RECEIVER_ONLY';

/** The body `code` refusing a reject or revoke by anyone but the receiver's own managers or the admin. */
const DELEGATION_REVOKE_RECEIVER_ONLY = 'DELEGATION_REVOKE_RECEIVER_ONLY';

/**
 * The body `code` of the 409 refusing an acceptance that would chain delegations: the receiver
 * itself delegates, or the requester already receives one (review of #2967).
 */
const DELEGATION_CHAIN_REFUSED = 'DELEGATION_CHAIN_REFUSED';

/** The body `code` social-service sets when the payment provider itself declined a payment. */
const PAYMENT_PROVIDER_REFUSED = 'PAYMENT_PROVIDER_REFUSED';

/**
 * The sentence for a refusal BY THE PAYMENT PROVIDER, or `null` when `err` is anything else.
 *
 * ONE function for every surface that starts a payment (the shop toast, the form's inline error):
 * a provider refusal (Lydia: blocked venue, bad phone...) is an answer about THIS payment and
 * carries a readable reason, and the reason alone - "Ce lieu n'est pas autorisé" - reads as an
 * unexplained fragment without the sentence that says who said it. Classified by the typed `code`,
 * never by the message.
 */
export function providerRefusalMessage(err: unknown, guest = false): string | null {
  if (err instanceof SocialApiError && err.code === PAYMENT_PROVIDER_REFUSED) {
    return m.shop_payment_refused({ reason: err.message });
  }
  if (err instanceof SocialApiError && err.code === ASSOCIATION_KIND_DOES_NOT_SELL) {
    return m.asso_kind_does_not_sell();
  }
  if (err instanceof SocialApiError && err.code === LIST_DELEGATE_REQUIRED) {
    return m.list_delegate_required_error();
  }
  if (err instanceof SocialApiError && err.code === LIST_NO_OWN_LYDIA_ACCOUNT) {
    return m.list_no_own_lydia_account();
  }
  if (err instanceof SocialApiError && err.code === DELEGATION_ACCEPT_RECEIVER_ONLY) {
    return m.delegation_accept_receiver_only();
  }
  if (err instanceof SocialApiError && err.code === DELEGATION_REVOKE_RECEIVER_ONLY) {
    return m.delegation_revoke_receiver_only();
  }
  if (err instanceof SocialApiError && err.code === DELEGATION_CHAIN_REFUSED) {
    return m.delegation_chain_refused();
  }
  if (err instanceof SocialApiError && err.code === PREVIOUS_PAYMENT_OPEN) {
    return guest ? m.form_guest_previous_payment_open() : m.form_previous_payment_open();
  }
  if (err instanceof SocialApiError && err.code === PREVIOUS_PAYMENT_UNVERIFIED) {
    return guest
      ? m.form_guest_previous_payment_unverified()
      : m.form_previous_payment_unverified();
  }
  if (err instanceof SocialApiError && err.code === PAYMENT_IN_PROGRESS) {
    return guest ? m.form_guest_payment_resume_in_progress() : m.form_payment_resume_in_progress();
  }
  if (err instanceof SocialApiError && err.code === PAYMENT_NOT_RESUMABLE) {
    return m.form_payment_not_resumable();
  }
  if (err instanceof SocialApiError && err.code === PAYMENT_PRICE_CHANGED) {
    return guest
      ? m.form_guest_payment_resume_price_changed()
      : m.form_payment_resume_price_changed();
  }
  if (err instanceof SocialApiError && err.code === PAYMENT_NOT_SWITCHABLE) {
    return m.form_payment_not_switchable();
  }
  if (err instanceof SocialApiError && err.code === FORM_BALANCE_NOT_ASKABLE) {
    return m.form_balance_not_askable();
  }
  if (err instanceof SocialApiError && err.code === FORM_BALANCE_REFUND_PENDING) {
    return m.form_balance_refund_pending();
  }
  if (err instanceof SocialApiError && err.code === FORM_DEPOSIT_CONFIG) {
    return m.form_deposit_config_refused();
  }
  if (err instanceof SocialApiError && err.code === FORM_CASH_NOT_OFFERED) {
    return m.form_cash_not_offered();
  }
  if (err instanceof SocialApiError && err.code === PAYMENT_ISSUE_WITHDRAWN) {
    return guest ? m.form_guest_payment_issue_withdrawn() : m.form_payment_issue_withdrawn();
  }
  if (err instanceof SocialApiError && err.code === CASH_SWITCH_LOST_AFTER_CANCEL) {
    return guest
      ? m.form_guest_cash_switch_lost_after_cancel()
      : m.form_cash_switch_lost_after_cancel();
  }
  if (err instanceof SocialApiError && err.code === AMOUNT_OUT_OF_RANGE && err.amountBounds) {
    const { minCents, maxCents } = err.amountBounds;
    const min = formatAmount(minCents);
    return maxCents === null
      ? m.shop_payment_amount_min({ min })
      : m.shop_payment_amount_range({ min, max: formatAmount(maxCents) });
  }
  if (err instanceof SocialApiError && err.code === ALREADY_ANSWERED) {
    return m.form_already_answered();
  }
  if (err instanceof SocialApiError && err.code === GUEST_PENDING_LIMIT) {
    return m.form_guest_pending_limit();
  }
  if (err instanceof SocialApiError && err.code === PREVIOUS_CHECKOUT_OPEN) {
    return m.shop_previous_checkout_open();
  }
  if (err instanceof SocialApiError && err.code === PRODUCT_ALREADY_PURCHASED) {
    return m.shop_already_purchased();
  }
  if (err instanceof SocialApiError && err.code === PRODUCT_COTISANTS_ONLY) {
    return m.shop_members_only_hint();
  }
  if (err instanceof SocialApiError && err.code === TIER_NOT_A_RISE) {
    return m.shop_tier_not_a_rise();
  }
  if (err instanceof SocialApiError && err.code === TIER_NOT_RANKABLE) {
    return m.shop_tier_not_rankable();
  }
  if (
    err instanceof SocialApiError &&
    (err.code === COTISATION_DISABLED || err.code === MEMBERSHIP_PRODUCT_UNGRANTABLE)
  ) {
    return m.shop_cotisation_disabled();
  }
  if (err instanceof SocialApiError && err.code === ASSOCIATION_ARCHIVED) {
    return m.shop_association_archived();
  }
  if (err instanceof SocialApiError && err.code === FORM_TIER_ALREADY_HELD) {
    return m.form_tier_already_held();
  }
  if (err instanceof SocialApiError && err.code === FORM_TIER_NOT_SOLD) {
    return m.form_tier_not_sold();
  }
  if (err instanceof SocialApiError && err.code === FORM_COTISATION_HELD) {
    return m.form_cotisation_held();
  }
  if (err instanceof SocialApiError && err.code === FORM_NOT_OPEN_TO_YOU) {
    return m.form_view_not_open_to_you_title();
  }
  if (err instanceof SocialApiError && err.code === AUDIENCE_COTISATION_BOTH_MODES) {
    return m.form_condition_cotisation_both_modes();
  }
  if (err instanceof SocialApiError && err.code === AUDIENCE_FORMATION_UNKNOWN) {
    return m.form_condition_formation_unknown();
  }
  if (err instanceof SocialApiError && err.code === PAYMENT_ROUTING_CHANGED) {
    return m.shop_payment_routing_changed();
  }
  if (err instanceof SocialApiError && err.code === PURCHASE_PRICING_CHANGED) {
    return m.shop_purchase_pricing_changed();
  }
  if (err instanceof SocialApiError && err.code === CHECKOUT_IN_PROGRESS) {
    return m.shop_checkout_in_progress();
  }
  if (err instanceof SocialApiError && err.code === PAYMENTS_NOT_ACTIVATED) {
    return m.shop_payments_not_activated();
  }
  if (err instanceof SocialApiError && err.code === PAYMENTS_BLOCKED) {
    return m.shop_payments_blocked();
  }
  if (err instanceof SocialApiError && err.code === PAYMENTS_CREDENTIALS_INVALID) {
    return m.shop_payments_credentials_invalid();
  }
  return null;
}

/**
 * The body `code` of social-service's 409 when the association's Lydia Business is not validated
 * yet (payments not active): nothing is opened, the payer is told it is not available yet.
 */
export const PAYMENTS_NOT_ACTIVATED = 'PAYMENTS_NOT_ACTIVATED';

/** The body `code` of social-service's 409 when Lydia blocked the association's Business. */
export const PAYMENTS_BLOCKED = 'PAYMENTS_BLOCKED';

/**
 * The body `code` of social-service's 409 when Lydia refused the association's own payment credentials:
 * the payer is told the setup has a problem, its organisers are warned, and their answer is kept.
 */
export const PAYMENTS_CREDENTIALS_INVALID = 'PAYMENTS_CREDENTIALS_INVALID';

/**
 * The body `code` of a refusal because the amount is outside what can be paid (the provider's
 * range, or a product's own bounds). Mirrors social-service's `core-payment-error.ts`; its
 * `minCents` / `maxCents` ride beside it and become {@link SocialApiError.amountBounds}.
 */
const AMOUNT_OUT_OF_RANGE = 'AMOUNT_OUT_OF_RANGE';

/**
 * The body `code` of social-service's 409 when a single-answer form already holds an answer for
 * this person (paid, free, cash, or an online one still pending): no second answer is written and
 * no payment is requested (`seat-hold.ts`).
 */
const ALREADY_ANSWERED = 'ALREADY_ANSWERED';

/**
 * The body `code` of social-service's 429 when one visitor (one network address) already has three
 * paid answers waiting for payment on a public form (`guest-visitor.ts`, decision PP5). The
 * sentence says how the place comes back: a payment, or the 30-minute hold ending.
 */
const GUEST_PENDING_LIMIT = 'GUEST_PENDING_LIMIT';

/**
 * The body `code` of social-service's 409 when the buyer already bought this non-repeatable
 * product: decided by Canari from its purchase records, before any payment request is issued.
 */
const PRODUCT_ALREADY_PURCHASED = 'PRODUCT_ALREADY_PURCHASED';

/**
 * The body `code` of social-service's 403 when the product is reserved to the association's
 * cotisants (`membersOnly`, the Cercle top-up's box included) and the buyer holds no active tier of
 * it. The card already greys its button from `viewerIsCotisant`; this is the sentence for the click
 * that the listing could not foresee (a cotisation that ended since the page was drawn).
 */
const PRODUCT_COTISANTS_ONLY = 'PRODUCT_COTISANTS_ONLY';

/**
 * The body `code` of social-service's 409 when the buyer holds, active, a sibling cotisation tier
 * priced at least as high as this one: buying it would replace the held tier (`product-checkout.ts`).
 */
const TIER_NOT_A_RISE = 'TIER_NOT_A_RISE';

/**
 * The body `code` of social-service's 409 when the buyer holds a sibling cotisation tier and one of
 * the two has no fixed price (a grid or a free amount), so no rank can be established online.
 */
const TIER_NOT_RANKABLE = 'TIER_NOT_RANKABLE';

/**
 * The body `code` of social-service's 409 when a membership product is bought (or sold for cash)
 * while its association's cotisations are disabled: nothing could be granted, so nothing is taken.
 */
const COTISATION_DISABLED = 'COTISATION_DISABLED';

/**
 * The body `code` of social-service's 409 for a membership product that stores no tag (a legacy
 * row): it could grant nothing. Worded like `COTISATION_DISABLED`: the buyer can do nothing else.
 */
const MEMBERSHIP_PRODUCT_UNGRANTABLE = 'MEMBERSHIP_PRODUCT_UNGRANTABLE';

/**
 * The body `code` of social-service's 409 when the product's association is ARCHIVED: its page and
 * its products stay reachable by link, and the purchase is what refuses it, before any money.
 */
const ASSOCIATION_ARCHIVED = 'ASSOCIATION_ARCHIVED';

/**
 * The body `code` of social-service's 400 when a product or a partnership card is saved reserved to
 * cotisants (`membersOnly`) by an association with no cotisation mode: no tier exists to hold, so it
 * would be offered to nobody (`members-only-gate.ts`).
 */
const MEMBERS_ONLY_WITHOUT_COTISATION = 'MEMBERS_ONLY_WITHOUT_COTISATION';

/**
 * The body `code` of social-service's 400 when a product is saved with nothing to price it: no fixed
 * amount, no free amount, no grid (`product-save-rules.ts`).
 */
const PRODUCT_HAS_NO_PRICE = 'PRODUCT_HAS_NO_PRICE';

/**
 * The sentence for a refusal of a product or partnership-card SAVE that the admin can act on, or
 * `null` for anything else (the caller keeps its generic error). Classified by the typed `code`,
 * never by the message. `AMOUNT_OUT_OF_RANGE` on a SAVE is a free-amount limit outside what the
 * payment provider takes (its range rides on the refusal); at checkout the same code is worded by
 * `providerRefusalMessage`.
 */
export function membersOnlySaveRefusalMessage(err: unknown): string | null {
  if (err instanceof SocialApiError && err.code === MEMBERS_ONLY_WITHOUT_COTISATION) {
    return m.admin_members_only_without_cotisation();
  }
  if (err instanceof SocialApiError && err.code === PRODUCT_HAS_NO_PRICE) {
    return m.admin_product_has_no_price();
  }
  if (err instanceof SocialApiError && err.code === AMOUNT_OUT_OF_RANGE && err.amountBounds) {
    const { minCents, maxCents } = err.amountBounds;
    return m.admin_product_bounds_not_payable({
      min: formatAmount(minCents),
      max: formatAmount(maxCents ?? minCents),
    });
  }
  return null;
}

/**
 * The body `code` of social-service's 409 when an association clears its cotisation mode while an
 * active product or partnership card is still reserved to cotisants (`members-only-gate.ts`): the
 * rows must be unticked first. The body also lists them, for API clients.
 */
export const COTISATION_MODE_IN_USE = 'COTISATION_MODE_IN_USE';

/** The sentence for a clear of the cotisation mode refused for a members-only row, or `null`. */
export function cotisationModeInUseMessage(err: unknown): string | null {
  if (err instanceof SocialApiError && err.code === COTISATION_MODE_IN_USE) {
    return m.admin_cotisation_mode_in_use();
  }
  return null;
}

/**
 * The body `code` of social-service's 409 when a paid answer's form grants the cotisation tier the
 * submitter already holds (`tier-pricing.ts`): a form words it apart from a product already bought.
 */
const FORM_TIER_ALREADY_HELD = 'FORM_TIER_ALREADY_HELD';

/**
 * The body `code` of social-service's 409 when a paid answer's form grants a cotisation tier that
 * no longer exists (its product was deleted): refused to everybody, a holder of no membership included, so the
 * sentence speaks of the form, not of the submitter's membership.
 */
const FORM_TIER_NOT_SOLD = 'FORM_TIER_NOT_SOLD';

/**
 * The body `code` of social-service's 403 when the form is reserved to people who do NOT hold a
 * cotisation and the submitter holds it (`forms/submit-refusal.ts`). Also `refusalCode` of the
 * form's check, which is how the page says so before anyone clicks.
 */
export const FORM_COTISATION_HELD = 'FORM_COTISATION_HELD';

/** The body `code` of the same 403 for any other criterion of the form's `submitCondition`. */
const FORM_NOT_OPEN_TO_YOU = 'FORM_NOT_OPEN_TO_YOU';

/**
 * The body `code` of social-service's 400 when a saved condition names a cotisation both as held
 * and as not held (`pricing/validate.ts`) - what an older editor sends after ticking a held tier on
 * a "ne detient pas" condition; this editor moves the tiers instead.
 */
const AUDIENCE_COTISATION_BOTH_MODES = 'AUDIENCE_COTISATION_BOTH_MODES';

/**
 * The body `code` of social-service's 400 when a criterion names a formation no profile can carry
 * (`pricing/validate.ts`): it would match nobody, so it is refused when the form is saved.
 */
const AUDIENCE_FORMATION_UNKNOWN = 'AUDIENCE_FORMATION_UNKNOWN';

/**
 * The body `code` of social-service's 409 when the association's payment account changed while
 * the checkout was being opened: nothing was opened, and trying again uses the new account.
 */
const PAYMENT_ROUTING_CHANGED = 'PAYMENT_ROUTING_CHANGED';

/**
 * The body `code` of social-service's 409 when the product's price grid came to depend on the
 * buyer's profile while the checkout was being opened: nothing was opened, and trying again prices
 * it from the profile it now needs.
 */
const PURCHASE_PRICING_CHANGED = 'PURCHASE_PRICING_CHANGED';

/**
 * The body `code` of the 409 a boutique checkout gets while the buyer's previous attempt of that
 * product is still payable or unproven (`product-checkout.ts`). social-service stops refusing 35
 * minutes after that attempt was opened (its 30-minute expiry plus a margin), so the sentence says 35.
 */
const PREVIOUS_CHECKOUT_OPEN = 'PREVIOUS_CHECKOUT_OPEN';

/** The body `code` of the 409 a second click gets while the first one's payment is being opened. */
const CHECKOUT_IN_PROGRESS = 'CHECKOUT_IN_PROGRESS';

/**
 * The body `code` of social-service's 409 when a form answer's previous payment request could not
 * be shown dead or paid, so no second one was issued (`seat-hold.ts`). It can last until that
 * request's 30-minute hold ends - counted from when it was issued, and for a row older than
 * migration 084 from when the answer was created - so the sentence names that bound rather than
 * "a moment", and is localized rather than echoing the server's English.
 */
export const PREVIOUS_PAYMENT_OPEN = 'PREVIOUS_PAYMENT_OPEN';

/**
 * The 409 a submit, resume or switch gets when an EARLIER payment request of the person's answer is
 * past its hold and still could not be verified at Lydia (read open, unknown or unreadable): not a
 * wait of "at most 30 minutes" - the organisers are the way out. Mirrors social-service
 * `PREVIOUS_PAYMENT_UNVERIFIED`.
 */
const PREVIOUS_PAYMENT_UNVERIFIED = 'PREVIOUS_PAYMENT_UNVERIFIED';

/**
 * The body `code` of social-service's 409 when a payment resume finds the answer's payment already
 * in progress (`payment-resume.ts`): a second click, another tab - the row is `pending` and the
 * first request is the one to pay.
 */
export const PAYMENT_IN_PROGRESS = 'PAYMENT_IN_PROGRESS';

/** The body `code` of the 409 a resume gets on an answer with no payment to resume (`payment-resume.ts`). */
const PAYMENT_NOT_RESUMABLE = 'PAYMENT_NOT_RESUMABLE';

/**
 * The body `code` of the 409 a resume gets when the stored answer no longer prices at what it was
 * charged (`payment-resume.ts`): the member fills the form again, as anyone would.
 */
const PAYMENT_PRICE_CHANGED = 'PAYMENT_PRICE_CHANGED';

/**
 * The body `code` of the 409 a switch to cash ("Payer en direct") gets on an answer with no failed
 * online payment to settle in person (`payment-cash-switch.ts`).
 */
const PAYMENT_NOT_SWITCHABLE = 'PAYMENT_NOT_SWITCHABLE';

/**
 * The body `code` of the 409 a switch to cash gets on a form that does not take cash - or, for a
 * guest, takes it with no deadline (`payment-cash-switch.ts`).
 */
const FORM_CASH_NOT_OFFERED = 'FORM_CASH_NOT_OFFERED';

/** The body `code` of the 409 a balance request gets on an answer with no balance to ask (`form-instalments.ts`). */
const FORM_BALANCE_NOT_ASKABLE = 'FORM_BALANCE_NOT_ASKABLE';

/** The body `code` of the 409 a balance request gets while a refund of the answer is being processed (`forms.service.ts`). */
const FORM_BALANCE_REFUND_PENDING = 'FORM_BALANCE_REFUND_PENDING';

/** The body `code` of the 400 a form save gets when its payment plan fits no form (`form-instalments.ts`). */
const FORM_DEPOSIT_CONFIG = 'FORM_DEPOSIT_CONFIG';

/**
 * The body `code` of the 409 a manager's cash validation gets on an answer paid ONLINE meanwhile (a
 * switched answer's late confirmation, `payment-cash-switch.ts`): no cash is owed, and any taken
 * must go back. The panels word it and reload, never "already processed" in silence.
 */
export const CASH_ALREADY_PAID_ONLINE = 'CASH_ALREADY_PAID_ONLINE';

/**
 * The body `code` of the 409 a submit gets when its answer moved while its payment request was
 * being created (`payment-cash-switch.ts`): nothing was charged, the form is to be reloaded.
 */
const PAYMENT_ISSUE_WITHDRAWN = 'PAYMENT_ISSUE_WITHDRAWN';

/**
 * The body `code` of a switch to cash refused AFTER its card request was cancelled at Lydia (the
 * form filled up or closed during the call): the card request is gone, nothing was charged.
 */
const CASH_SWITCH_LOST_AFTER_CANCEL = 'CASH_SWITCH_LOST_AFTER_CANCEL';
