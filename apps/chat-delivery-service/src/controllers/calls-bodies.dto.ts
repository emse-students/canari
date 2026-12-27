import { IsOptional } from 'class-validator';
import { StrictBody } from '../common/loose-body';

/**
 * The request bodies of `calls.controller.ts`. Every field is `@IsOptional()` only: each handler
 * keeps its own typed 400 (`sanitizeQueryValue`), the class declares the fields for the global
 * pipe's whitelist and the request-body guard, and `StrictBody` refuses any other key with a 400
 * (docs/wiki/infrastructure/request-body-ceiling.md). Shapes read off `CallService.ts`,
 * `callPresence.ts` and the native answer (`CanariFirebaseMessagingService.kt`, `canari_push.mm`).
 */

/** `POST calls/initiate`: the group, whether the call opens with video, the client's group-call version. */
@StrictBody()
export class InitiateCallBodyDto {
  @IsOptional()
  groupId!: string;
  @IsOptional()
  video?: boolean;
  @IsOptional()
  groupCallVersion?: number;
}

/** `POST calls/ring`: the group, the call, whether it is a video call. */
@StrictBody()
export class RingGroupBodyDto {
  @IsOptional()
  groupId!: string;
  @IsOptional()
  callId!: string;
  @IsOptional()
  hasVideo?: boolean;
}

/** `POST calls/ring-end`: the group, the call and why the ring ends. */
@StrictBody()
export class EndRingBodyDto {
  @IsOptional()
  groupId!: string;
  @IsOptional()
  callId!: string;
  @IsOptional()
  reason?: string;
}

/**
 * `POST mls/push/call-answered` (PushSecret): the group and the call. The native answer (Android,
 * iOS) also states `userId` and `deviceId`; the handler reads neither - the proven user and device
 * come from the PushSecret - but they are declared because those builds send them.
 */
@StrictBody()
export class CallAnsweredBodyDto {
  @IsOptional()
  groupId?: unknown;
  @IsOptional()
  callId?: unknown;
  @IsOptional()
  userId?: unknown;
  @IsOptional()
  deviceId?: unknown;
}

/** `POST calls/presence`: this device, whether it is in a call, and which. */
@StrictBody()
export class CallPresenceBodyDto {
  @IsOptional()
  deviceId!: string;
  @IsOptional()
  active!: boolean;
  @IsOptional()
  callId?: string;
  @IsOptional()
  groupId?: string;
}
