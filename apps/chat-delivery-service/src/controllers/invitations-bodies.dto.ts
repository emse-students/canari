import { IsOptional } from 'class-validator';
import { BoundedString, NestedEach, StrictBody } from '../common/loose-body';

/**
 * Request bodies of `invitations.controller.ts`, typed so the global pipe sees them (an inline type
 * erases to `Object`, which the pipe neither whitelists nor bounds). Every field is `@IsOptional()`
 * alone: each handler keeps its own typed 400. `StrictBody` refuses a key the class does not declare
 * (logged by class and key names, never values). The keys are the ones the web client and the
 * cross-client harness send (`mlsDeliveryApi.ts`, `groupInvites.ts`, `BaseMlsService.ts`).
 */

/** Longest id-like string a field may carry; the handlers' own sanitizers are stricter (128). */
const ID_MAX = 1024;

/** `POST mls/groups/:groupId/invites`: the optional lifetime and use cap (an empty `{}` is the norm). */
export class CreateGroupInviteBodyDto {
  @IsOptional()
  @BoundedString(64)
  expiresAt?: string | null;

  @IsOptional()
  maxUses?: number | null;
}
StrictBody()(CreateGroupInviteBodyDto);

/** `POST mls/invitations/status`: one device's seat state. */
export class UpdateInvitationStatusBodyDto {
  @IsOptional()
  @BoundedString(ID_MAX)
  deviceId?: string;

  @IsOptional()
  @BoundedString(ID_MAX)
  userId?: string;

  @IsOptional()
  @BoundedString(ID_MAX)
  groupId?: string;

  @IsOptional()
  status?: 'pending' | 'active';

  /** A self-demotion only: the stamp its ask was answered with. */
  @IsOptional()
  @BoundedString(ID_MAX)
  seatStamp?: string;
}
StrictBody()(UpdateInvitationStatusBodyDto);

/** One skipped device of a skipped-KeyPackage report. */
export class SkippedKeyPackageEntryDto {
  @IsOptional()
  @BoundedString(ID_MAX)
  deviceId?: string;

  @IsOptional()
  @BoundedString(ID_MAX)
  reason?: string;
}
StrictBody()(SkippedKeyPackageEntryDto);

/** The most entries a skipped report may carry (the handler's own bound is 200: this is the leaf budget). */
export const SKIPPED_REPORT_BODY_MAX = 400;

/** `POST mls/invitations/skipped`: the devices an Add had to skip, with the typed reason each. */
export class ReportSkippedKeyPackagesBodyDto {
  @IsOptional()
  @BoundedString(ID_MAX)
  groupId?: string;

  @NestedEach(SkippedKeyPackageEntryDto, SKIPPED_REPORT_BODY_MAX)
  skipped?: unknown;
}
StrictBody()(ReportSkippedKeyPackagesBodyDto);

/** `POST mls/kick-stale-device`: the device membership to reset to `pending`. */
export class KickStaleDeviceBodyDto {
  @IsOptional()
  @BoundedString(ID_MAX)
  deviceId?: string;

  @IsOptional()
  @BoundedString(ID_MAX)
  userId?: string;

  @IsOptional()
  @BoundedString(ID_MAX)
  groupId?: string;
}
StrictBody()(KickStaleDeviceBodyDto);

/** `POST mls/groups/:groupId/force_leave`: the device leaving (the caller is the user). */
export class ForceLeaveBodyDto {
  @IsOptional()
  @BoundedString(ID_MAX)
  deviceId?: string;
}
StrictBody()(ForceLeaveBodyDto);
