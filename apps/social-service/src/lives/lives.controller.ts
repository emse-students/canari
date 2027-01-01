import {
  BadRequestException,
  Body,
  ForbiddenException,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  LiveModerationNoteBodyDto,
  LiveRemoveViewerBodyDto,
  LiveStartBodyDto,
  LiveTitleBodyDto,
} from './live-bodies.dto';
import type { Request } from 'express';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { AssociationsService } from '../associations/associations.service';
import { LiveDeletionRight, LiveEnabledGuard } from './live-enabled.guard';
import { LIVE_POSTER_MAX_BYTES, LIVE_SEGMENT_MAX_BYTES, liveLimits } from './live.constants';
import { LiveChatService, type LiveChatBlock } from './live-chat.service';
import {
  LivesService,
  type LiveArrivalsBlock,
  type LiveManifest,
  type LiveReplayChatPage,
  type LiveReplayPage,
} from './lives.service';
import { readBoundedBody } from './read-bounded-body';
import { RouteParams } from '../common/route-params';

/** The caller nginx authenticated, as every account id is compared: trimmed, lower case. */
export const callerOf = (userId: string): string => userId.trim().toLowerCase();

/** A segment index or a manifest offset: digits only, so `''`, `-1` and `0x10` are refused. */
function indexOf(value: string, field: string): number {
  if (!/^[0-9]{1,6}$/.test(value)) throw new BadRequestException({ code: `LIVE_${field}_INVALID` });
  return Number(value);
}

/** A chat cursor (WP-L6): a sequence number, digits only, within a `integer` column. */
function seqOf(value: string, field: string): number {
  if (!/^[0-9]{1,9}$/.test(value)) throw new BadRequestException({ code: `LIVE_${field}_INVALID` });
  return Number(value);
}

/**
 * The live API (WP-L2, WP-L3; contract in docs/wiki/services/lives.md).
 *
 * BEHIND TWO GUARDS, IN THIS ORDER: the feature switch (`LIVE_ENABLED`, off on production, so a
 * stable release reaches nothing here and every route is a 404), then a signed-in account - a live is
 * the network's (L2), never a signed-out visitor's.
 */
@RouteParams({ id: 'uuid', userId: 'opaque', index: 'opaque', messageId: 'uuid' })
@Controller('lives')
@UseGuards(LiveEnabledGuard, NginxAuthGuard)
export class LivesController {
  constructor(
    private readonly lives: LivesService,
    private readonly associations: AssociationsService,
    private readonly chat: LiveChatService
  ) {}

  /** The live's numbers, so a client carries no copy of them. Declared before `:id`. */
  @Get('limits')
  limits() {
    return liveLimits();
  }

  /**
   * The caller's standing with the first-live rules (L11): `{ version, acceptedVersion, acceptedAt }`.
   * The pre-live screen shows the rules when `acceptedVersion` is below `version`, and the start then
   * carries `acceptedRulesVersion`. Declared before `:id`.
   */
  @Get('rules')
  rules(@Headers('x-user-id') userId: string) {
    return this.lives.rulesStatus(callerOf(userId));
  }

  /**
   * The caller's own place on the strike ladder (WP-L8b): `{ cutsOnRecord, suspendedUntil,
   * withdrawnAt }` - what the pre-live screen says before a start would be refused
   * `LIVE_BROADCAST_SUSPENDED` / `LIVE_BROADCAST_WITHDRAWN`. Declared before `:id`.
   */
  @Get('standing')
  standing(@Headers('x-user-id') userId: string) {
    return this.lives.standing(callerOf(userId));
  }

  /**
   * STAFF WITHDRAW an account's right to broadcast (the ladder's 3rd step, WP-L8b):
   * `{ reason, details? }`. `isContentModerator` only (403 `LIVE_WITHDRAWAL_FORBIDDEN`, asked
   * first); 409 `LIVE_WITHDRAWAL_NOT_DUE` below `LIVE_WITHDRAWAL_FROM_CUTS` cuts on record.
   * Idempotent.
   */
  @Post('broadcasters/:userId/withdrawal')
  @HttpCode(200)
  async withdraw(
    @Param('userId') target: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined,
    @Body() body: LiveModerationNoteBodyDto
  ) {
    const caller = await this.assertStaff(userId, globalAdmin, 'LIVE_WITHDRAWAL_FORBIDDEN');
    await this.assertModeratesBroadcaster(caller, globalAdmin, target);
    return this.lives.withdraw(caller, target, body ?? {}, globalAdmin === 'true');
  }

  /**
   * STAFF READ the accounts whose right to broadcast is withdrawn - newest first, narrowed to the
   * people the caller may act on (the lift's scope), so the list never offers a lift that would be
   * refused. The door is `assertStaff` (403 `LIVE_WITHDRAWAL_FORBIDDEN`), asked first.
   */
  @Get('broadcasters/withdrawn')
  @Header('Cache-Control', 'no-store')
  async withdrawn(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined
  ) {
    const caller = await this.assertStaff(userId, globalAdmin, 'LIVE_WITHDRAWAL_FORBIDDEN');
    return this.lives.listWithdrawn((ids) =>
      this.associations.moderatedUserIds(caller, ids, { isGlobalAdmin: globalAdmin === 'true' })
    );
  }

  /**
   * STAFF READ one account's standing without a report (cuts on record, suspension, withdrawal):
   * the same door and scope as the withdrawal it precedes (403 `LIVE_WITHDRAWAL_FORBIDDEN`,
   * `MODERATION_OUT_OF_SCOPE`); 404 `LIVE_BROADCASTER_NOT_FOUND` for an id that is no account.
   */
  @Get('broadcasters/:userId/standing')
  @Header('Cache-Control', 'no-store')
  async broadcasterStanding(
    @Param('userId') target: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined
  ) {
    const caller = await this.assertStaff(userId, globalAdmin, 'LIVE_WITHDRAWAL_FORBIDDEN');
    await this.assertModeratesBroadcaster(caller, globalAdmin, target);
    return this.lives.broadcasterStanding(target);
  }

  /** STAFF LIFT a withdrawal: `{ userId, lifted }`, idempotent. Same predicate as the withdrawal. */
  @Delete('broadcasters/:userId/withdrawal')
  @HttpCode(200)
  async liftWithdrawal(
    @Param('userId') target: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined
  ) {
    const caller = await this.assertStaff(userId, globalAdmin, 'LIVE_WITHDRAWAL_FORBIDDEN');
    await this.assertModeratesBroadcaster(caller, globalAdmin, target);
    return this.lives.liftWithdrawal(caller, target, globalAdmin === 'true');
  }

  /**
   * The ONE staff predicate of this API (`isContentModerator`: a platform admin, or a member holding
   * `MODERATE` in a BDE or an institution - the posts' moderation controls'), asked before anything
   * is read. Returns the caller; refuses 403 with `code`. The scope is asked after it, per act.
   */
  private async assertStaff(
    userId: string,
    globalAdmin: string | undefined,
    code: string
  ): Promise<string> {
    const caller = callerOf(userId);
    const mayModerate = await this.associations.isContentModerator(caller, {
      isGlobalAdmin: globalAdmin === 'true',
    });
    if (!mayModerate) throw new ForbiddenException({ code });
    return caller;
  }

  /**
   * After `assertStaff` (the door): the SCOPE of a person-directed act (owner, 2026-11-02) - a BDE
   * moderator withdraws or restores the broadcast right of a person of its own spaces only, else
   * 403 `MODERATION_OUT_OF_SCOPE`. A platform admin is not asked.
   */
  private async assertModeratesBroadcaster(
    caller: string,
    globalAdmin: string | undefined,
    target: string
  ): Promise<void> {
    const isGlobalAdmin = globalAdmin === 'true';
    if (await this.associations.mayModerateUser(caller, target, { isGlobalAdmin })) return;
    await this.associations.refuseModeration(caller, { kind: 'broadcaster', id: target });
  }

  /**
   * The open lives the caller may watch, newest first, with each one's preview key. `no-store`: the
   * answer is per reader, and a key never sits in any cache.
   */
  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Headers('x-user-id') userId: string) {
    return this.lives.listOpen(callerOf(userId));
  }

  /**
   * Starts a live: `{ key: <64 hex>, associationId?: <uuid>, acceptedRulesVersion?: <int>, title?,
   * replay?: boolean }` (`replay` is the organiser's "Rediffusion" switch, absent = on; 400
   * `LIVE_REPLAY_INVALID`). 409 if
   * the caller has one open; 403 `LIVE_RULES_NOT_ACCEPTED` while the first-live rules are not
   * accepted (send `acceptedRulesVersion` when the member tapped Start on them). `no-store`: the
   * answer echoes the live key, and a key never sits in any cache (review G7, 2026-11-17).
   */
  @Post()
  @Header('Cache-Control', 'no-store')
  start(@Headers('x-user-id') userId: string, @Body() body: LiveStartBodyDto) {
    return this.lives.start(callerOf(userId), body ?? {});
  }

  /**
   * The broadcaster sets or clears the live's title while on air: `{ title: string | null }` (owner,
   * 2026-11-07). 400 `LIVE_TITLE_INVALID` (with `maxChars`), 403 `LIVE_MUTED`, 404 `LIVE_NOT_FOUND`
   * for another member's live, 410 once ended. Answers `{ id, title }`.
   */
  @Patch(':id')
  @HttpCode(200)
  setTitle(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Body() body: LiveTitleBodyDto
  ) {
    return this.lives.setTitle(callerOf(userId), id.toLowerCase(), body ?? {});
  }

  /**
   * The live's PREVIEW IMAGE, raw `application/octet-stream`, sealed under the POSTER key (HKDF of
   * the live key, `live-poster-key.ts`), at most
   * {@link LIVE_POSTER_MAX_BYTES} (owner, 2026-11-07). Broadcaster only; replaces the previous one.
   * Refusals in `LivesService.ingestPoster`; over the bound 413 `LIVE_POSTER_TOO_LARGE`.
   */
  @Put(':id/poster')
  async putPoster(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Req() req: Request
  ) {
    const data = await readBoundedBody(req, LIVE_POSTER_MAX_BYTES, {
      what: 'a poster',
      tooLargeCode: 'LIVE_POSTER_TOO_LARGE',
      emptyCode: 'LIVE_POSTER_EMPTY',
    });
    return this.lives.ingestPoster(callerOf(userId), id.toLowerCase(), data);
  }

  /**
   * One live and its key: 404 absent, not in its audience (spaces, as a post) or blocked, 410 ended,
   * 403 removed viewer, 503 `LIVE_FULL` past the host's viewer cap (the read takes a seat).
   * `no-store`: a key never sits in any cache.
   */
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  get(@Param('id') id: string, @Headers('x-user-id') userId: string) {
    return this.lives.get(callerOf(userId), id);
  }

  /**
   * What a viewer polls; `?from=<index>` lists from that segment on. Refused as the key is, and each
   * poll renews the viewer's seat. `no-store`: the manifest is the live edge, so the shortest cache
   * is none - a copy one poll old is a viewer one segment behind, and the answer is per viewer
   * (a removed one is refused), so no shared cache may hold it. The SEGMENTS are the cached half.
   */
  /**
   * One page of a live's three-day REPLAY (docs/wiki/live-replays.md): the key, the segments from
   * `from` with their place on the time line, `nextFrom`. No seat. 404 `LIVE_NOT_FOUND` to anyone the
   * replay post is not visible to, and once it has expired. `?moderation=true` is the moderation
   * read (`LivesService.replay`): it opens the replay to whoever moderates its post, and changes
   * nothing for anyone else.
   */
  @Get(':id/replay')
  @Header('Cache-Control', 'no-store')
  async replay(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined,
    @Query('from') from?: string,
    @Query('moderation') moderation?: string
  ): Promise<LiveReplayPage> {
    return this.lives.replay(
      callerOf(userId),
      id,
      from === undefined ? 0 : indexOf(from, 'REPLAY_FROM'),
      { moderate: moderation === 'true', isGlobalAdmin: globalAdmin === 'true' }
    );
  }

  /**
   * One page of the chat kept WITH the replay (owner, 2026-12-17): lines sealed under the live key the
   * replay route returned, each with its place on the time line. The replay's own gate; `no-store`.
   */
  @Get(':id/replay/chat')
  @Header('Cache-Control', 'no-store')
  async replayChat(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined,
    @Query('from') from?: string,
    @Query('moderation') moderation?: string
  ): Promise<LiveReplayChatPage> {
    return this.lives.replayChat(
      callerOf(userId),
      id,
      from === undefined ? 0 : indexOf(from, 'REPLAY_CHAT_FROM'),
      { moderate: moderation === 'true', isGlobalAdmin: globalAdmin === 'true' }
    );
  }

  /**
   * The author deletes their own line from the replay. Idempotent, always 204: it never tells whether
   * the line existed or was theirs.
   */
  @Delete(':id/replay/chat/:messageId')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async deleteReplayChatLine(
    @Param('id') id: string,
    @Param('messageId') messageId: string,
    @Headers('x-user-id') userId: string
  ): Promise<void> {
    await this.lives.deleteOwnReplayChatLine(
      callerOf(userId),
      id.toLowerCase(),
      messageId.toLowerCase()
    );
  }

  /**
   * The organiser switches the replay OFF, on air or after the live (owner, 2026-11-20): what was
   * kept is deleted, and it can never be switched back on. Broadcaster only, idempotent; 404
   * `LIVE_NOT_FOUND` for another member's live and once the live is purged. Answers
   * `{ liveId, keepsReplay: false }`.
   */
  @Delete(':id/replay')
  @LiveDeletionRight()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  switchReplayOff(@Param('id') id: string, @Headers('x-user-id') userId: string) {
    return this.lives.switchReplayOff(callerOf(userId), id.toLowerCase());
  }

  @Get(':id/manifest')
  @Header('Cache-Control', 'no-store')
  async manifest(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Query('from') from?: string,
    @Query('chat') chat?: string,
    @Query('messagesAfter') messagesAfter?: string,
    @Query('reactionsAfter') reactionsAfter?: string,
    @Query('arrivalsAfter') arrivalsAfter?: string
  ): Promise<LiveManifest & { chat?: LiveChatBlock & Partial<LiveArrivalsBlock> }> {
    const caller = callerOf(userId);
    // The cursors are checked BEFORE the manifest, so a malformed one never costs a seat renewal.
    const cursors =
      chat === '1'
        ? {
            messagesAfter:
              messagesAfter === undefined ? undefined : seqOf(messagesAfter, 'MESSAGES_AFTER'),
            reactionsAfter:
              reactionsAfter === undefined ? undefined : seqOf(reactionsAfter, 'REACTIONS_AFTER'),
            arrivalsAfter:
              arrivalsAfter === undefined ? undefined : seqOf(arrivalsAfter, 'ARRIVALS_AFTER'),
          }
        : null;
    const { chatWithheld, tail, ...manifest } = await this.lives.manifest(
      caller,
      id,
      from === undefined ? undefined : indexOf(from, 'FROM')
    );
    if (!cursors) return manifest;
    // THE CHAT RIDES THE POLL THE VIEWER ALREADY MAKES (WP-L6, C3): one request a tick, read after
    // the manifest let this viewer watch. Whether it is WITHHELD from them (a named reader, owner
    // 2026-11-04) was decided by that same watch statement, so it is asked again on every poll and a
    // grant given or revoked holds from the next one, without a reconnect.
    // ONE read of the block list per poll, for the chat and the arrivals alike - and only if a row
    // has to be filtered: an idle poll (every cursor at the live's counters) reads none.
    let blockedRead: Promise<ReadonlySet<string>> | null = null;
    const blocked = () => (blockedRead ??= this.lives.blockedFor(caller));
    const block = await this.chat.read(caller, id, cursors, {
      withheld: chatWithheld,
      blocked,
      tail,
    });
    // THE ARRIVAL LINES (owner, 2026-11-07) ride the same block - and are NOT served to a reader the
    // chat is withheld from: they take no part in it, so they are shown none and announced to none.
    const arrivals = chatWithheld
      ? null
      : await this.lives.readArrivals(caller, id, cursors.arrivalsAfter, blocked);
    return { ...manifest, chat: { ...block, ...arrivals } };
  }

  /**
   * One sealed segment, raw `application/octet-stream`, at most {@link LIVE_SEGMENT_MAX_BYTES}.
   * Broadcaster only; `index` must be the live's `nextIndex` (or a repeat with the same bytes).
   */
  @Put(':id/segments/:index')
  async putSegment(
    @Param('id') id: string,
    @Param('index') index: string,
    @Headers('x-user-id') userId: string,
    @Req() req: Request
  ) {
    const at = indexOf(index, 'INDEX');
    const data = await readBoundedBody(req, LIVE_SEGMENT_MAX_BYTES);
    return this.lives.ingest(callerOf(userId), id, at, data);
  }

  /** The viewer leaves: its seat goes back to the host's cap now rather than when its lease lapses. */
  @Delete(':id/seat')
  @HttpCode(204)
  async leave(@Param('id') id: string, @Headers('x-user-id') userId: string): Promise<void> {
    await this.lives.leave(callerOf(userId), id);
  }

  /**
   * Ends the live, by whoever speaks for it (its broadcaster, or a holder of its association -
   * decision 7, `LivesService.speaksFor`): idempotent while the row exists, 404 once it is deleted
   * and to anyone who does not speak for it.
   */
  @Post(':id/end')
  @HttpCode(200)
  end(@Param('id') id: string, @Headers('x-user-id') userId: string) {
    return this.lives.end(callerOf(userId), id);
  }

  /** Removes a viewer from the live, by whoever speaks for it (decision 7): `{ viewerId }`. Idempotent. */
  @Post(':id/removed-viewers')
  @HttpCode(200)
  removeViewer(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Body() body: LiveRemoveViewerBodyDto
  ) {
    return this.lives.removeViewer(callerOf(userId), id, body?.viewerId);
  }

  /**
   * STAFF CUT a live (WP-L8): `{ reason: 'spam'|'harassment'|'inappropriate'|'other', details? }`.
   * Who may: `isContentModerator` - a platform admin, or a member holding `MODERATE` in a BDE or an
   * institution, the ONE predicate of the posts' moderation controls and of `/api/moderation` - and
   * then only a live it moderates (`mayModerateLive`: a BDE's governed spaces, an institution's own
   * live; refused 403 `MODERATION_OUT_OF_SCOPE` or `MODERATION_OUTSIDE_OWN_INSTITUTION`). Anyone else is 403
   * `LIVE_CUT_FORBIDDEN`, asked BEFORE the live is looked up, so the refusal says nothing about
   * whether the live exists. Idempotent: a repeat answers the first cut with `newlyCut: false`.
   */
  @Post(':id/cut')
  @HttpCode(200)
  async cut(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined,
    @Body() body: LiveModerationNoteBodyDto
  ) {
    const caller = await this.assertStaff(userId, globalAdmin, 'LIVE_CUT_FORBIDDEN');
    // The scope (owner, 2026-11-02): a BDE cuts the lives of its governed spaces only. Asked after
    // the door, so a non-moderator still learns nothing of whether the live exists.
    const liveId = id.toLowerCase();
    const isGlobalAdmin = globalAdmin === 'true';
    if (!(await this.associations.mayModerateLive(caller, liveId, { isGlobalAdmin }))) {
      await this.associations.refuseModeration(caller, { kind: 'live', id: liveId });
    }
    return this.lives.cut(caller, liveId, body ?? {}, isGlobalAdmin);
  }
}
