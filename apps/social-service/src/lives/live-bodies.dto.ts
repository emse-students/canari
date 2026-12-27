import { BadRequestException } from '@nestjs/common';
import { IsOptional } from 'class-validator';
import { LIVE_REACTION_KINDS } from './live.constants';
import { BoundedArray, NestedIfObject, OnlyKeys } from '../common/loose-body';

/**
 * The JSON bodies of the live routes that were typed inline, declared so the WAF leaf guard
 * (`request-body-leaves.spec.ts`) can MEASURE them and the global `ValidationPipe` whitelist keeps
 * exactly the fields a handler reads (docs/wiki/infrastructure/request-body-ceiling.md).
 *
 * Every field is `@IsOptional()` on purpose: the service already checks each value and answers its
 * own typed 400 (`LIVE_MESSAGE_INVALID`, `LIVE_REACTION_INVALID`, `LIVE_TITLE_INVALID`, ...), so the
 * decorators only declare the properties and bound the arrays, without changing what a handler
 * accepts. A cap sits at the leaf budget (1000 less the other leaves of the body), above the
 * handler's own bound, so the handler's typed refusal stays the one a caller sees.
 */

/** The mentions a chat line may declare: the WAF ceiling less the three other leaves of the body. */
export const LIVE_CHAT_MENTIONS_BODY_MAX = 997;

/** The ids an `@` picker question may carry: the whole ceiling, the array is the only leaf holder. */
export const LIVE_MENTION_AUDIENCE_IDS_MAX = 1000;

/** `{ reason, details }`: a moderator's cut of a live, or a withdrawal of a broadcaster. */
export class LiveModerationNoteBodyDto {
  @IsOptional()
  reason?: unknown;

  @IsOptional()
  details?: unknown;
}

/** `{ key, associationId, acceptedRulesVersion, title, replay }`: a live's start. */
export class LiveStartBodyDto {
  @IsOptional()
  key?: unknown;

  @IsOptional()
  associationId?: unknown;

  @IsOptional()
  acceptedRulesVersion?: unknown;

  @IsOptional()
  title?: unknown;

  @IsOptional()
  replay?: unknown;
}

/** `{ title }`: the title edit of a running live. */
export class LiveTitleBodyDto {
  @IsOptional()
  title?: unknown;
}

/** `{ viewerId }`: the broadcaster removes one viewer. */
export class LiveRemoveViewerBodyDto {
  @IsOptional()
  viewerId?: unknown;
}

/** `{ clientId, sealed, mentions, replayNotice }`: one sealed chat line. */
export class LiveChatPostBodyDto {
  @IsOptional()
  clientId?: unknown;

  @IsOptional()
  sealed?: unknown;

  @BoundedArray(LIVE_CHAT_MENTIONS_BODY_MAX)
  mentions?: unknown;

  @IsOptional()
  replayNotice?: unknown;
}

/** `{ ids }`: the candidates the `@` picker asks about. */
export class LiveMentionAudienceBodyDto {
  @BoundedArray(LIVE_MENTION_AUDIENCE_IDS_MAX)
  ids?: unknown;
}

/**
 * The taps of a reaction burst, one count per kind. A key outside the kinds is refused at the
 * parent (`OnlyKeys`) with the typed `LIVE_REACTION_INVALID`, never dropped by the whitelist.
 */
export class LiveReactionCountsBodyDto {
  @IsOptional()
  like?: unknown;

  @IsOptional()
  laugh?: unknown;

  @IsOptional()
  clap?: unknown;

  @IsOptional()
  fire?: unknown;

  @IsOptional()
  canari?: unknown;
}

/** `{ burstId, counts }`: a reaction burst. */
export class LiveReactionBodyDto {
  @IsOptional()
  burstId?: unknown;

  @OnlyKeys(
    LIVE_REACTION_KINDS,
    () => new BadRequestException({ code: 'LIVE_REACTION_INVALID', field: 'counts' })
  )
  @NestedIfObject(LiveReactionCountsBodyDto)
  counts?: unknown;
}
