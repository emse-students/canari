import { IsOptional } from 'class-validator';
import { StrictBody } from '../common/loose-body';

/**
 * The request bodies of `groups.controller.ts` that were inline types, read off
 * `mlsDeliveryApi.ts` (`createRemoteGroup`, `setGroupImage`). Every field is `@IsOptional()` only:
 * the handler keeps its typed 400s and refusals.
 */

/** `POST mls/groups`. `name` is only ever a DM's canonical key (a group's name is refused). */
@StrictBody()
export class CreateGroupBodyDto {
  @IsOptional()
  name?: string | null;
  @IsOptional()
  createdBy!: string;
  @IsOptional()
  isGroup?: boolean;
  @IsOptional()
  creatorDeviceId?: string;
  @IsOptional()
  kind?: string;
  @IsOptional()
  replaceUnheld?: boolean;
}

/** `PATCH mls/groups/:groupId/image`: the media id, or null to clear the picture. */
@StrictBody()
export class SetGroupImageBodyDto {
  @IsOptional()
  mediaId?: string | null;

  /** True when `mediaId` is an encrypted attachment of the caller (the sealed picture, 2026-12-30). */
  @IsOptional()
  sealed?: boolean;

  /**
   * The `messageId` of the group frame that carries this statement, which the caller sent FIRST.
   * Present on every statement of a client that sends the frame first (sealed sets and removals):
   * the server dates the statement by the receive time of ITS OWN receipt of that frame (never by a
   * number the caller names), and the row follows the devices' order (`writeDatedGroupImage`).
   */
  @IsOptional()
  frame?: string;
}
