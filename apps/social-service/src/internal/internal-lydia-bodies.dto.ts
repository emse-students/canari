import { IsOptional } from 'class-validator';
import { VendorTokenBodyDto } from './internal-bodies.dto';

/**
 * The JSON bodies of the Lydia cashier and enrolment routes, the profile notifications and the
 * legacy cotisation claim, declared as classes so the WAF leaf guard (`request-body-leaves.spec.ts`)
 * measures them and the global `ValidationPipe` whitelist keeps exactly the fields a handler reads
 * (docs/wiki/infrastructure/request-body-ceiling.md).
 *
 * Every field is `@IsOptional()` on purpose and every body is scalars only (no array, so no
 * `@ArrayMaxSize`): each handler already checks the value and answers a typed 400 with its own
 * refusal code, so the decorators only declare the properties, without changing what a handler
 * accepts. The widest body here is eight leaves.
 */

/** `{ userId, phone, role }`: the checks and claim before a cashier add. */
export class CashierAddClaimBodyDto {
  @IsOptional()
  userId?: unknown;

  @IsOptional()
  phone?: unknown;

  @IsOptional()
  role?: unknown;
}

/** `{ vendorToken, userId, phone, claimToken }`: the trace of an add core is about to send. */
export class CashierAddAttemptBodyDto {
  @IsOptional()
  readDone?: unknown;

  @IsOptional()
  vendorToken?: unknown;

  @IsOptional()
  userId?: unknown;

  @IsOptional()
  phone?: unknown;

  @IsOptional()
  claimToken?: unknown;
}

/** `{ cashierId, role }`: the checks and claim before a role change. */
export class CashierRoleClaimBodyDto {
  @IsOptional()
  cashierId?: unknown;

  @IsOptional()
  role?: unknown;
}

/** `{ claimToken }`: releases an enrolment or cashier claim by its token. */
export class ClaimTokenBodyDto {
  @IsOptional()
  claimToken?: unknown;
}

/** `{ vendorToken, userId, phone, addedByUserId, confirmed, claimToken }`: a recorded Responsable. */
export class ResponsableRecordBodyDto extends VendorTokenBodyDto {
  @IsOptional()
  userId?: unknown;

  @IsOptional()
  phone?: unknown;

  @IsOptional()
  addedByUserId?: unknown;

  @IsOptional()
  confirmed?: unknown;

  @IsOptional()
  claimToken?: unknown;
}

/** The cashier add or role change Lydia answered: the Responsable fields plus `role`, `cashierId`. */
export class CashierRecordBodyDto extends ResponsableRecordBodyDto {
  @IsOptional()
  role?: unknown;

  @IsOptional()
  cashierId?: unknown;
}

/** `{ actorId, globalAdmin, userId, phone }`: the checks and claim before a hand-over. */
export class HandoverClaimBodyDto {
  @IsOptional()
  actorId?: unknown;

  @IsOptional()
  globalAdmin?: unknown;

  @IsOptional()
  userId?: unknown;

  @IsOptional()
  phone?: unknown;
}

/** The hand-over Lydia answered: the Responsable fields plus the previous Responsable and the actor. */
export class HandoverRecordBodyDto extends ResponsableRecordBodyDto {
  @IsOptional()
  previousResponsableId?: unknown;

  @IsOptional()
  actorId?: unknown;
}

/** `{ cashierId, number }`: the checks and claim before a number removal. */
export class RevokeClaimBodyDto {
  @IsOptional()
  cashierId?: unknown;

  @IsOptional()
  number?: unknown;
}

/** A removal's outcome: the claim fields plus `verified`, `actorId`, `cashierPhone`, `claimToken`. */
export class RecordRevokeBodyDto extends RevokeClaimBodyDto {
  @IsOptional()
  verified?: unknown;

  @IsOptional()
  actorId?: unknown;

  @IsOptional()
  cashierPhone?: unknown;

  @IsOptional()
  claimToken?: unknown;
}

/** `{ vendorToken, ready, cause }`: the validated-webhook readiness notice. */
export class LydiaReadinessBodyDto extends VendorTokenBodyDto {
  @IsOptional()
  ready?: unknown;

  @IsOptional()
  cause?: unknown;
}

/** `{ why }`: why an enrolment claim is released (`refused` or `admin`). */
export class EnrolmentReleaseBodyDto {
  @IsOptional()
  why?: unknown;
}

/** `{ userId, phone, mode, allowNumberChange }`: the Responsable claim. */
export class ResponsableClaimBodyDto {
  @IsOptional()
  userId?: unknown;

  @IsOptional()
  phone?: unknown;

  @IsOptional()
  mode?: unknown;

  @IsOptional()
  allowNumberChange?: unknown;
}

/** `{ requestId, requesterId }`: a profile correction was filed. */
export class ProfileCorrectionFiledBodyDto {
  @IsOptional()
  requestId?: string;

  @IsOptional()
  requesterId?: string;
}

/** `{ recipientId, outcome, requestId, note }`: a profile correction was answered. */
export class ProfileCorrectionBodyDto {
  @IsOptional()
  recipientId?: string;

  @IsOptional()
  outcome?: 'applied' | 'refused';

  /** The correction request this answers; the notification's `postId`, which opens `/profile`. */
  @IsOptional()
  requestId?: string;

  /** The admin's reason, for a refusal. */
  @IsOptional()
  note?: string;
}

/** `{ userId, firstName, lastName, promo }`: the identity core-service resolved for one sign-in. */
export class LegacyClaimBodyDto {
  @IsOptional()
  userId!: string;

  @IsOptional()
  firstName?: string | null;

  @IsOptional()
  lastName?: string | null;

  @IsOptional()
  promo?: number | null;
}
