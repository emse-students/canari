/**
 * The typed Lydia codes this screen reads are the ones in `libs/contracts/lydia-refusal-codes.json`,
 * which the servers assert against too - so a rename on one side fails a test on the other.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LYDIA_ENROLMENT_IN_FLIGHT,
  LYDIA_RESPONSABLE_REFUSAL,
  LYDIA_RESPONSABLE_SOCIAL_REFUSAL,
} from './lydiaResponsableRefusal';
import {
  PAYMENTS_BLOCKED,
  PAYMENTS_CREDENTIALS_INVALID,
  PAYMENTS_NOT_ACTIVATED,
} from './paymentRefusal';
import { LYDIA_BUSINESS_HOLDS_PAYMENTS, LYDIA_ONBOARDING_REFUSAL } from './lydiaOnboardingRefusal';
import { LYDIA_CASHIER_REFUSAL, LYDIA_CASHIER_SOCIAL_REFUSAL } from './lydiaCashierCodes';
import { LYDIA_CASHIER_ADD_ENABLED, LYDIA_RESPONSABLE_HANDOVER_ENABLED } from './lydiaCashiers';
import { LEAVE_REFUSAL } from './api';
import { isKnownNotificationType } from '$lib/posts/notificationTarget';

const CONTRACT = JSON.parse(
  readFileSync(
    join(__dirname, '..', '..', '..', '..', 'libs', 'contracts', 'lydia-refusal-codes.json'),
    'utf8'
  )
) as {
  core: Record<string, string>;
  social: Record<string, string>;
  notificationTypes: Record<string, string>;
  switches: { cashierAddEnabled: boolean; responsableHandoverEnabled: boolean };
};

describe('Lydia codes follow the shared contract', () => {
  it('the Responsable refusals are the contract core codes', () => {
    expect(LYDIA_RESPONSABLE_REFUSAL).toEqual({
      PHONE_INVALID: CONTRACT.core.cashierPhoneInvalid,
      NOT_A_MEMBER: CONTRACT.core.responsableNotAMember,
      NO_BUSINESS: CONTRACT.core.noBusiness,
      NOT_A_CASHIER: CONTRACT.core.responsableNotACashier,
      SIGNATURE_REFUSED: CONTRACT.core.signatureRefused,
      PERMISSIONS_INVALID: CONTRACT.core.cashierPermissionsInvalid,
      TOKEN_REJECTED: CONTRACT.core.businessTokenRejected,
      RIGHTS_INCOMPLETE: CONTRACT.core.cashierRightsIncomplete,
      NOT_CONFIGURED: CONTRACT.core.cashierNotConfigured,
      UNREACHABLE: CONTRACT.core.unreachable,
    });
  });
  it('the social codes are the contract social codes', () => {
    expect(PAYMENTS_NOT_ACTIVATED).toBe(CONTRACT.social.paymentsNotActivated);
    expect(PAYMENTS_BLOCKED).toBe(CONTRACT.social.paymentsBlocked);
    expect(PAYMENTS_CREDENTIALS_INVALID).toBe(CONTRACT.social.paymentsCredentialsInvalid);
    expect(LYDIA_ENROLMENT_IN_FLIGHT).toBe(CONTRACT.social.enrolmentInFlight);
    expect(LYDIA_ONBOARDING_REFUSAL.PENDING_VALIDATION).toBe(
      CONTRACT.social.businessPendingValidation
    );
    expect(LYDIA_BUSINESS_HOLDS_PAYMENTS).toBe(CONTRACT.social.businessHoldsPayments);
    expect(LYDIA_RESPONSABLE_SOCIAL_REFUSAL).toEqual({
      ALREADY_SET: CONTRACT.social.responsableAlreadySet,
      PHONE_LOCKED: CONTRACT.social.responsablePhoneLocked,
      IN_FLIGHT: CONTRACT.social.responsableInFlight,
      BUSINESS_CHANGED: CONTRACT.social.businessChanged,
    });
  });
  it('the cashier refusals of lot 3 are the contract codes', () => {
    expect(LYDIA_CASHIER_REFUSAL).toEqual({
      ADD_DISABLED: CONTRACT.core.cashierAddDisabled,
      REVOKE_UNCONFIRMED: CONTRACT.core.cashierRevokeUnconfirmed,
      READBACK_INVALID: CONTRACT.core.cashierReadbackInvalid,
      REMOVAL_PRECONDITION: CONTRACT.core.cashierRemovalPrecondition,
      NUMBER_HAS_RIGHTS: CONTRACT.core.cashierNumberHasRights,
      PRECHECK_UNREADABLE: CONTRACT.core.cashierPrecheckUnreadable,
      RESPONSABLE_NUMBER_CHANGE_FORBIDDEN: CONTRACT.core.responsableNumberChangeForbidden,
      RESPONSABLE_HANDOVER_DISABLED: CONTRACT.core.responsableHandoverDisabled,
      RESPONSABLE_HANDOVER_HEIR_CASHIER_REMOVED:
        CONTRACT.core.responsableHandoverHeirCashierRemoved,
      RESPONSABLE_HANDOVER_HEIR_CASHIER_ON_CARD: CONTRACT.core.responsableHandoverHeirCashierOnCard,
    });
    expect(LYDIA_CASHIER_SOCIAL_REFUSAL).toEqual({
      IN_FLIGHT: CONTRACT.social.cashierInFlight,
      NOT_A_MEMBER: CONTRACT.social.cashierNotAMember,
      ALREADY_SET: CONTRACT.social.cashierAlreadySet,
      PHONE_IN_USE: CONTRACT.social.cashierPhoneInUse,
      NO_RESPONSABLE: CONTRACT.social.cashierNoResponsable,
      RESPONSABLE_NUMBER: CONTRACT.social.cashierResponsableNumber,
      NOT_FOUND: CONTRACT.social.cashierNotFound,
      ROLE_FIXED: CONTRACT.social.cashierRoleFixed,
      CLAIM_LOST: CONTRACT.social.cashierClaimLost,
      NUMBER_CHANGED: CONTRACT.social.cashierNumberChanged,
      CONFIRMED_REQUIRED: CONTRACT.social.cashierConfirmedRequired,
      LIVE_ON_DELETE: CONTRACT.social.cashiersLiveOnDelete,
      RESPONSABLE_HANDOVER_FORBIDDEN: CONTRACT.social.responsableHandoverForbidden,
      RESPONSABLE_HANDOVER_SAME_PERSON: CONTRACT.social.responsableHandoverSamePerson,
      RESPONSABLE_HANDOVER_HEIR_NOT_PAYOUT_MANAGER:
        CONTRACT.social.responsableHandoverHeirNotPayoutManager,
      RESPONSABLE_HANDOVER_CASHIER_NUMBER: CONTRACT.social.responsableHandoverCashierNumber,
    });
    expect(LEAVE_REFUSAL.RESPONSABLE_MUST_HAND_OVER).toBe(CONTRACT.social.responsableMustHandOver);
  });
  it('the bell knows the cashier and the Responsable notices by their contract types', () => {
    expect(isKnownNotificationType(CONTRACT.notificationTypes.cashierAdded)).toBe(true);
    expect(isKnownNotificationType(CONTRACT.notificationTypes.responsableHandedOver)).toBe(true);
  });
  it('the add gate is the one the servers read', () => {
    expect(LYDIA_CASHIER_ADD_ENABLED).toBe(CONTRACT.switches.cashierAddEnabled);
  });
  it('the hand-over gate is the one the servers read', () => {
    expect(LYDIA_RESPONSABLE_HANDOVER_ENABLED).toBe(CONTRACT.switches.responsableHandoverEnabled);
  });
});
