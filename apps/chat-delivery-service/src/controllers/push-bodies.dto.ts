import { IsOptional } from 'class-validator';
import { BoundedArray, BoundedString, StrictBody } from '../common/loose-body';

/**
 * The request bodies of the `mls/push/*` routes that carry no DTO of their own. Every field is
 * `@IsOptional()` only, so each handler keeps its typed 400 (a missing or wrongly typed value is
 * answered by the handler, never by the pipe), and every class is `StrictBody`: a key a caller has no
 * reason to send is a 400 that logs the class and the key names. The callers are the web client
 * (`PushNotificationService.ts`, `mailCheckSubscription.ts`), the Android background service
 * (`CanariFirebaseMessagingService.kt`) and the iOS extension and app (`NotificationService.swift`,
 * `canari_push.mm`); a native build in the field cannot change, so each field one of them sends is
 * declared here. Opaque MLS payloads are strings the server never parses, capped at the request
 * body limit (`bodyParser.json` in `main.ts`). Request-body ceiling: docs/wiki/infrastructure/request-body-ceiling.md.
 */

/** Largest opaque payload a body may carry: the JSON parser's own 10 MB ceiling, in characters. */
export const PUSH_OPAQUE_MAX = 10 * 1024 * 1024;
/** Largest identifier (user, device, group, channel, message id, token): well above any real one. */
const ID_MAX = 1024;
/** Most terms a blind-banner report may list (`BLIND_BANNER_TERMS` has a handful). */
export const BLIND_BANNER_MISSING_MAX = 100;

/** `POST mls/push/unavailable`: the web client's report of a missing push token. */
export class PushUnavailableBodyDto {
  @IsOptional()
  @BoundedString(ID_MAX)
  deviceId?: unknown;

  @IsOptional()
  platform?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX)
  reason?: unknown;
}
StrictBody()(PushUnavailableBodyDto);

/** `POST mls/push/blind-banner`: a salon banner that went up without its plaintext. */
export class BlindBannerBodyDto {
  @IsOptional()
  @BoundedString(ID_MAX)
  userId?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX)
  deviceId?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX)
  channelId?: unknown;

  @IsOptional()
  platform?: unknown;

  @IsOptional()
  @BoundedArray(BLIND_BANNER_MISSING_MAX)
  missing?: unknown;

  @IsOptional()
  held?: unknown;

  @IsOptional()
  refused?: unknown;
}
StrictBody()(BlindBannerBodyDto);

/** `POST mls/push/channel-read`: the "mark as read" quick action of a shut Android phone. */
export class ChannelReadPushBodyDto {
  @IsOptional()
  @BoundedString(ID_MAX)
  userId?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX)
  deviceId?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX)
  channelId?: unknown;

  @IsOptional()
  at?: unknown;
}
StrictBody()(ChannelReadPushBodyDto);

/** `POST mls/push/register`: a device's push token and the capabilities of its build. */
export class RegisterPushTokenBodyDto {
  @IsOptional()
  @BoundedString(ID_MAX * 8)
  token?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX)
  deviceId?: unknown;

  @IsOptional()
  platform?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX * 8)
  voipToken?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX)
  locale?: unknown;

  @IsOptional()
  wake?: unknown;

  @IsOptional()
  wakeVersion?: unknown;

  @IsOptional()
  groupCallVersion?: unknown;
}
StrictBody()(RegisterPushTokenBodyDto);

/** `POST mls/push/mail-check`: the iPhone's want to be woken for new school mail. */
export class MailCheckBodyDto {
  @IsOptional()
  @BoundedString(ID_MAX)
  deviceId?: unknown;

  @IsOptional()
  subscribed?: unknown;
}
StrictBody()(MailCheckBodyDto);

/** `POST mls/push/refresh-token`: a new FCM token or PushKit VoIP token, under the PushSecret. */
export class RefreshPushTokenBodyDto {
  @IsOptional()
  @BoundedString(ID_MAX)
  userId?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX)
  deviceId?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX * 8)
  token?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX * 8)
  voipToken?: unknown;
}
StrictBody()(RefreshPushTokenBodyDto);

/**
 * The body of the PushSecret routes that name only a device and a group: `membership-active`,
 * `acquire-add-lock` and `key-group-base`. The three are separate classes so each can grow its own
 * field without loosening the others.
 */
abstract class DeviceGroupPushBody {
  @IsOptional()
  @BoundedString(ID_MAX)
  userId?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX)
  deviceId?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX)
  groupId?: unknown;
}

/** `POST mls/push/membership-active`: a background Welcome join promoted to `active`. */
export class MembershipActivePushBodyDto extends DeviceGroupPushBody {}
StrictBody()(MembershipActivePushBodyDto);

/** `POST mls/push/acquire-add-lock`: the background Add's seat lock. */
export class AcquireAddLockPushBodyDto extends DeviceGroupPushBody {}
StrictBody()(AcquireAddLockPushBodyDto);

/** `POST mls/push/key-group-base`: the external-join base of a key group. */
export class KeyGroupBasePushBodyDto extends DeviceGroupPushBody {}
StrictBody()(KeyGroupBasePushBodyDto);

/** `DELETE mls/push/release-add-lock`: the seat lock given back, with the token its acquire answered. */
export class ReleaseAddLockPushBodyDto extends DeviceGroupPushBody {
  @IsOptional()
  @BoundedString(ID_MAX)
  token?: unknown;

  @IsOptional()
  owed?: unknown;
}
StrictBody()(ReleaseAddLockPushBodyDto);

/** `POST mls/push/send-welcome-and-commit`: a background re-add (Welcome and Commit, opaque base64). */
export class SendWelcomeAndCommitPushBodyDto extends DeviceGroupPushBody {
  @IsOptional()
  @BoundedString(ID_MAX)
  targetUserId?: unknown;

  @IsOptional()
  @BoundedString(ID_MAX)
  targetDeviceId?: unknown;

  @IsOptional()
  @BoundedString(PUSH_OPAQUE_MAX)
  welcomePayload?: unknown;

  @IsOptional()
  @BoundedString(PUSH_OPAQUE_MAX)
  ratchetTreePayload?: unknown;

  @IsOptional()
  @BoundedString(PUSH_OPAQUE_MAX)
  commitPayload?: unknown;

  @IsOptional()
  baseEpoch?: unknown;

  @IsOptional()
  @BoundedString(PUSH_OPAQUE_MAX)
  groupInfo?: unknown;
}
StrictBody()(SendWelcomeAndCommitPushBodyDto);

/** `POST mls/push/commits`: the commits a shut phone is behind by. */
export class CommitsPushBodyDto extends DeviceGroupPushBody {
  @IsOptional()
  sinceEpoch?: unknown;
}
StrictBody()(CommitsPushBodyDto);

/** `POST mls/push/key-group-join`: a key group's external commit (opaque base64) and its next base. */
export class KeyGroupJoinPushBodyDto extends DeviceGroupPushBody {
  @IsOptional()
  baseEpoch?: number;

  @IsOptional()
  @BoundedString(PUSH_OPAQUE_MAX)
  proto?: string;

  @IsOptional()
  @BoundedString(PUSH_OPAQUE_MAX)
  groupInfo?: string;
}
StrictBody()(KeyGroupJoinPushBodyDto);

/** `POST mls/push/send`: a queued outbound message (opaque MLS ciphertext) sent for a shut app. */
export class SendMessagePushBodyDto extends DeviceGroupPushBody {
  @IsOptional()
  @BoundedString(PUSH_OPAQUE_MAX)
  proto?: string;

  @IsOptional()
  @BoundedString(ID_MAX)
  messageId?: string;

  @IsOptional()
  silent?: boolean;

  @IsOptional()
  durable?: boolean;

  /** Only a reaction placement: the author whose devices the frame rings (see `readNotifyUserId`). */
  @IsOptional()
  @BoundedString(ID_MAX)
  notifyUserId?: string;
}
StrictBody()(SendMessagePushBodyDto);
