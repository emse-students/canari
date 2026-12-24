import { IsOptional } from 'class-validator';
import { BoundedArray } from '../../common/loose-body';
import { CHANNEL_VOTE_OPTIONS_MAX } from './channel.dto';

/**
 * The small JSON bodies of the channel routes that were typed inline (`{ at?: unknown }`), declared
 * so the WAF leaf guard can measure them and the whitelist keeps exactly the fields a handler reads.
 * Every field is `@IsOptional()` alone: each handler still decides what a wrong value means.
 */

/** `{ upTo }`: "mark everything read" on a community. */
export class ClearWorkspaceUnreadBodyDto {
  @IsOptional()
  upTo?: unknown;
}

/** `{ confirmationName }`: the name typed to delete a community (absent from an older client). */
export class DeleteWorkspaceBodyDto {
  @IsOptional()
  confirmationName?: string;
}

/** `{ typing }`: the ephemeral typing signal. */
export class TypingBodyDto {
  @IsOptional()
  typing?: boolean;
}

/** `{ pinned }`: pin or unpin a message. */
export class PinMessageBodyDto {
  @IsOptional()
  pinned?: boolean;
}

/** `{ optionIds }`: a poll vote; empty retracts it. */
export class ChannelVoteBodyDto {
  @BoundedArray(CHANNEL_VOTE_OPTIONS_MAX)
  optionIds?: string[];
}

/** `{ at }`: the cross-device "I read this salon" signal. */
export class MarkChannelReadBodyDto {
  @IsOptional()
  at?: unknown;
}

/** `{ at, serverAt }`: the read receipt of a salon. */
export class AdvanceReadMarkBodyDto {
  @IsOptional()
  at?: unknown;

  @IsOptional()
  serverAt?: unknown;
}
