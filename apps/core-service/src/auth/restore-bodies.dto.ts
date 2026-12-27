import { IsOptional } from 'class-validator';
import { BoundedArray, BoundedString, NestedIfObject, StrictBody } from '../common/loose-body';

/**
 * Bodies of `POST /auth/restore/registration` and `POST /auth/restore/assertion` (docs/wiki/account-restore.md).
 * Every field is `@IsOptional()`: the handler keeps its typed 400s.
 *
 * `response` is the WebAuthn credential JSON the phone's passkey plugin produced
 * (`RegistrationResponseJSON` / `AuthenticationResponseJSON`). The server never reads its content:
 * `@simplewebauthn/server` verifies it, so the blobs stay opaque strings with a size bound, and only
 * the keys the library reads are declared. The credential classes are NOT strict: WebAuthn lets an
 * authenticator or a platform add members (`clientExtensionResults` is open by specification), so an
 * unknown member is DROPPED by the whitelist, which the verifier does not read, instead of refused.
 * The two outer bodies are strict: the only caller (`frontend/src/lib/services/restoreCredential.ts`)
 * sends exactly `response`, `cloudBackup` and `previousCredentialId`.
 */
const WEBAUTHN_BLOB_MAX = 65_536;

/** The `response` member of a WebAuthn credential: one class for both ceremonies. */
export class WebAuthnAuthenticatorResponseDto {
  @IsOptional()
  @BoundedString(WEBAUTHN_BLOB_MAX)
  clientDataJSON?: unknown;

  /** Registration only. */
  @IsOptional()
  @BoundedString(WEBAUTHN_BLOB_MAX)
  attestationObject?: unknown;

  /** Assertion, and the registration's own copy. */
  @IsOptional()
  @BoundedString(WEBAUTHN_BLOB_MAX)
  authenticatorData?: unknown;

  /** Assertion only. */
  @IsOptional()
  @BoundedString(WEBAUTHN_BLOB_MAX)
  signature?: unknown;

  @IsOptional()
  @BoundedString(WEBAUTHN_BLOB_MAX)
  userHandle?: unknown;

  @IsOptional()
  @BoundedString(WEBAUTHN_BLOB_MAX)
  publicKey?: unknown;

  @IsOptional()
  publicKeyAlgorithm?: unknown;

  @BoundedArray(16)
  transports?: unknown;
}

/** A WebAuthn credential as the browser or the passkey plugin serialises it to JSON. */
export class WebAuthnCredentialDto {
  @IsOptional()
  @BoundedString(1024)
  id?: unknown;

  @IsOptional()
  @BoundedString(1024)
  rawId?: unknown;

  @IsOptional()
  @BoundedString(64)
  type?: unknown;

  @IsOptional()
  @BoundedString(64)
  authenticatorAttachment?: unknown;

  @IsOptional()
  @NestedIfObject(WebAuthnAuthenticatorResponseDto)
  response?: unknown;

  /** Open by specification (extension outputs): one leaf here, never read by the server. */
  @IsOptional()
  clientExtensionResults?: unknown;
}

/** `{ response, cloudBackup, previousCredentialId }`: registers the calling session's restore key. */
export class RestoreRegistrationBodyDto {
  @IsOptional()
  @NestedIfObject(WebAuthnCredentialDto)
  response?: unknown;

  /** True when the key went to the platform cloud backup, false on the second path. */
  @IsOptional()
  cloudBackup?: unknown;

  /** The id of the key THIS install registered last for the session, or null. */
  @IsOptional()
  @BoundedString(1024)
  previousCredentialId?: unknown;
}
StrictBody()(RestoreRegistrationBodyDto);

/** `{ response }`: the assertion that moves a session onto a restored phone. */
export class RestoreAssertionBodyDto {
  @IsOptional()
  @NestedIfObject(WebAuthnCredentialDto)
  response?: unknown;
}
StrictBody()(RestoreAssertionBodyDto);
