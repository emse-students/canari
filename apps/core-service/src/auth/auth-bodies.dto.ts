import { IsOptional } from 'class-validator';

/**
 * Scalar bodies of the auth routes that were typed by an interface (which erases at runtime, so the
 * guard could not see them), declared so the WAF leaf guard can MEASURE them. Every field is
 * `@IsOptional()`: the handler keeps its own checks and refusals.
 */

/** `{ code, redirect_uri, code_verifier, visitor }`: the MiConnect callback. */
export class OidcCallbackBodyDto {
  @IsOptional()
  code?: string;

  @IsOptional()
  redirect_uri?: string;

  /** The PKCE verifier; absent from a build that predates PKCE. */
  @IsOptional()
  code_verifier?: string;

  /** A passing-computer sign-in (docs/wiki/visitor-sign-in.md). */
  @IsOptional()
  visitor?: boolean;
}

/** `{ deviceId }`: binds the current session to a device. */
export class BindDeviceBodyDto {
  @IsOptional()
  deviceId?: unknown;
}

/** `{ deviceId?, sock? }`: the socket ticket mint. `sock` is `ws` (default, needs `deviceId`) or `mail`. */
export class SocketTicketBodyDto {
  @IsOptional()
  deviceId?: unknown;

  @IsOptional()
  sock?: unknown;
}
