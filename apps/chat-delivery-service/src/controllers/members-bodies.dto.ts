import { IsOptional } from 'class-validator';
import { BoundedArray, BoundedString, StrictBody } from '../common/loose-body';

/**
 * Request bodies of `members.controller.ts` that were inline types. Every field is `@IsOptional()`
 * alone (the handler keeps its typed 400); `StrictBody` refuses a key the class does not declare.
 * Callers: `mlsDeliveryApi.ts` (`dismissGroup`, `addGroupMember`, `declineJoinRequest`, the roster
 * batch and the revoked-leaves POST). The roster and revoked-leaves caps sit at the 1000-leaf WAF
 * budget; the handlers keep their own, lower, typed bounds.
 */

/** Longest id-like string a field may carry; the handlers' own sanitizers are stricter (128). */
const ID_MAX = 1024;

/** `POST mls/users/:userId/dismissed-groups`. */
export class DismissGroupBodyDto {
  @IsOptional()
  @BoundedString(ID_MAX)
  groupId?: string;
}
StrictBody()(DismissGroupBodyDto);

/** `POST mls/groups/:groupId/members`. */
export class AddGroupMemberBodyDto {
  @IsOptional()
  @BoundedString(ID_MAX)
  userId?: string;
}
StrictBody()(AddGroupMemberBodyDto);

/** `POST mls/group-rosters`: the groups to read (the handler's cap is 200 and answers a typed 400). */
export class GroupRostersBodyDto {
  @BoundedArray(1000)
  groupIds?: unknown;
}
StrictBody()(GroupRostersBodyDto);

/** `POST mls/groups/:groupId/revoked-leaves`: leaf identities (`userId:deviceId`) to classify. */
export class RevokedLeavesBodyDto {
  @BoundedArray(1000)
  identities?: unknown;
}
StrictBody()(RevokedLeavesBodyDto);

/** `POST mls/groups/:groupId/join-requests/:userId/decline`: the tree epoch the caller read (absent from older apps). */
export class DeclineJoinRequestBodyDto {
  @IsOptional()
  treeEpoch?: unknown;
}
StrictBody()(DeclineJoinRequestBodyDto);
