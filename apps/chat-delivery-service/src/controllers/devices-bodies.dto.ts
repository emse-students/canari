import { IsOptional } from 'class-validator';
import {
  BoundedArray,
  BoundedString,
  NestedEach,
  NestedIfObject,
  StrictBody,
} from '../common/loose-body';

/**
 * The request bodies of `devices.controller.ts`, read off `mlsDeliveryApi.ts`
 * (`registerDeviceKeyPackage`, `publishKeyPackages`, `updateDeviceMetadata`, `pruneOwnPrekeys`).
 * Every field is `@IsOptional()` only: the handler keeps its typed 400s. A KeyPackage is an opaque
 * base64 string the server stores and never parses (the handler refuses one over 16384 characters;
 * the pipe's cap sits above it so the handler's answer stays the one a caller sees).
 */

/** Longest KeyPackage string the pipe lets through (the handler's own bound is 16384). */
const KEY_PACKAGE_PIPE_MAX = 32768;

/**
 * What the OS lets notifications do (`NotificationStateReport` on the client, read by
 * `parseNotificationState`): `permission`, `enabled`, iOS `alerts`, Android `channels`. A nested
 * class drops a key it does not know, as `parseNotificationState` ignored it.
 */
export class NotificationChannelsBodyDto {
  @IsOptional()
  messages?: unknown;
  @IsOptional()
  posts?: unknown;
}

/** The `notificationState` object of `register-device` and of the metadata `PATCH`. */
export class NotificationStateBodyDto {
  @IsOptional()
  permission?: unknown;
  @IsOptional()
  enabled?: unknown;
  @IsOptional()
  alerts?: unknown;
  @IsOptional()
  @NestedIfObject(NotificationChannelsBodyDto)
  channels?: unknown;
}

/** `POST mls/register-device`. */
@StrictBody()
export class RegisterDeviceBodyDto {
  @IsOptional()
  userId!: string;
  @IsOptional()
  deviceId!: string;
  @IsOptional()
  @BoundedString(KEY_PACKAGE_PIPE_MAX)
  keyPackage!: string;
  @IsOptional()
  notAfter?: unknown;
  @IsOptional()
  deviceName?: string;
  @IsOptional()
  deviceOs?: string;
  @IsOptional()
  deviceAppVersion?: string;
  @IsOptional()
  pushOutcome?: unknown;
  @IsOptional()
  @NestedIfObject(NotificationStateBodyDto)
  notificationState?: unknown;
  @IsOptional()
  selfConversationVersion?: unknown;
  @IsOptional()
  composedTitlesVersion?: unknown;
}

/** One entry of the prekeys pool: a KeyPackage and its own lifetime end. */
@StrictBody()
export class PrekeyEntryBodyDto {
  @IsOptional()
  @BoundedString(KEY_PACKAGE_PIPE_MAX)
  keyPackage?: unknown;
  @IsOptional()
  notAfter?: unknown;
}

/** `POST mls/register-device/prekeys`: at most 200 entries (the handler's bound), two leaves each. */
@StrictBody()
export class RegisterPrekeysBodyDto {
  @IsOptional()
  userId!: string;
  @IsOptional()
  deviceId!: string;
  @IsOptional()
  @NestedEach(PrekeyEntryBodyDto, 200)
  keyPackages?: unknown;
}

/** `PATCH mls/devices/:userId/:deviceId/metadata`. */
@StrictBody()
export class UpdateDeviceMetadataBodyDto {
  @IsOptional()
  deviceName?: string;
  @IsOptional()
  deviceOs?: string;
  @IsOptional()
  deviceAppVersion?: string;
  @IsOptional()
  @NestedIfObject(NotificationStateBodyDto)
  notificationState?: unknown;
}

/** `POST mls/devices/:userId/:deviceId/prekeys/prune`: at most 200 ids (the handler's bound). */
@StrictBody()
export class PruneDevicePrekeysBodyDto {
  @IsOptional()
  @BoundedArray(200)
  ids?: unknown;
}
