import { IsOptional } from 'class-validator';
import { BoundedString, StrictBody } from '../common/loose-body';

/**
 * Request bodies of the PIN routes of `security.controller.ts`. Every field is `@IsOptional()` alone:
 * the handler keeps its typed 400 and its LEGACY shapes (a body with no `intent`, no `attempt`, no
 * `deviceId`, no `salt`: apps older than those fields still send them that way, see
 * legacy-compatibility.md). A verifier is a 64-char hex string the handler checks; here it is only
 * capped, never logged. `StrictBody` refuses a key the class does not declare; the keys are those of
 * `sessionAuth.ts`, `pinReset.ts` and `ChatBackgroundService.svelte`.
 */

/** Longest value a field may carry: a verifier is 64 characters, an id at most 128 once sanitized. */
const FIELD_MAX = 1024;

/** `POST mls/security/pin-check`: register or compare the account's PIN verifier. */
export class CheckPinVerifierBodyDto {
  @IsOptional()
  @BoundedString(FIELD_MAX)
  userId?: string;

  @IsOptional()
  @BoundedString(FIELD_MAX)
  verifier?: string;

  @IsOptional()
  @BoundedString(FIELD_MAX)
  deviceId?: string;

  @IsOptional()
  @BoundedString(FIELD_MAX)
  salt?: string;

  @IsOptional()
  intent?: 'create' | 'unlock';
}
StrictBody()(CheckPinVerifierBodyDto);

/** `POST mls/security/pin-change`: rotate the account verifier. */
export class ChangePinBodyDto {
  @IsOptional()
  @BoundedString(FIELD_MAX)
  userId?: string;

  @IsOptional()
  @BoundedString(FIELD_MAX)
  oldVerifier?: string;

  @IsOptional()
  @BoundedString(FIELD_MAX)
  newVerifier?: string;
}
StrictBody()(ChangePinBodyDto);

/** `POST mls/security/pin-reset`: `attempt` and `deviceId` are absent from older apps. */
export class ResetPinBodyDto {
  @IsOptional()
  @BoundedString(FIELD_MAX)
  userId?: string;

  @IsOptional()
  @BoundedString(FIELD_MAX)
  attempt?: string;

  @IsOptional()
  @BoundedString(FIELD_MAX)
  deviceId?: string;
}
StrictBody()(ResetPinBodyDto);

/** `POST mls/security/pin-reset-fence`: settle the fate of one reset attempt. */
export class FenceResetAttemptBodyDto {
  @IsOptional()
  @BoundedString(FIELD_MAX)
  userId?: string;

  @IsOptional()
  @BoundedString(FIELD_MAX)
  attempt?: string;
}
StrictBody()(FenceResetAttemptBodyDto);

/**
 * `POST mls/link-safety/hashes`: the 4-byte SHA-256 prefixes (8 lowercase hex characters each) of the
 * expressions a link canonicalises to. Only the SHAPE is declared here - the handler owns the typed
 * 400 for a bad entry, so a client of another vintage gets a reason, not a validation dump.
 */
export class LinkSafetyHashesBodyDto {
  @IsOptional()
  prefixes?: unknown;
}
StrictBody()(LinkSafetyHashesBodyDto);
