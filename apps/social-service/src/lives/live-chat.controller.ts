import { Body, Controller, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import {
  LiveChatPostBodyDto,
  LiveMentionAudienceBodyDto,
  LiveReactionBodyDto,
} from './live-bodies.dto';
import { AssociationsService } from '../associations/associations.service';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { LiveEnabledGuard } from './live-enabled.guard';
import { LiveChatService } from './live-chat.service';
import { callerOf } from './lives.controller';
import { LivesService } from './lives.service';
import { RouteParams } from '../common/route-params';

/**
 * The live chat's WRITES (WP-L6; docs/wiki/services/lives-chat.md "How it works today").
 * The READ is the manifest poll's `chat` block (`LivesController.manifest`, C3): one request a tick.
 *
 * Behind the same two guards as every live route, in the same order: the switch, then an account.
 * A message and a burst are refused exactly as the key is (`LivesService.mayWatch`: absent, not in the
 * audience or blocked is 404, ended 410, removed 403) before the chat service takes the row lock.
 */
@RouteParams({ id: 'uuid', messageId: 'uuid' })
@Controller('lives')
@UseGuards(LiveEnabledGuard, NginxAuthGuard)
export class LiveChatController {
  constructor(
    private readonly lives: LivesService,
    private readonly chat: LiveChatService,
    private readonly associations: AssociationsService
  ) {}

  /**
   * Posts a message: `{ clientId: <uuid>, sealed: <base64 of iv + ciphertext + tag>, mentions?: <64-hex
   * user ids> }` - the mentions are CANDIDATES the server narrows to the live's audience. Refused
   * like the key, then 403 `LIVE_CHAT_WITHHELD` to a named reader the chat is withheld from
   * (`LivesService.mayChat`, owner 2026-11-04).
   */
  @Post(':id/messages')
  async post(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Body() body: LiveChatPostBodyDto
  ) {
    const caller = callerOf(userId);
    await this.lives.mayChat(caller, id);
    return this.chat.post(caller, id, body ?? {});
  }

  /**
   * Which of the declared `ids` the `@` picker of this live's chat may suggest (owner, 2026-11-09):
   * the subset who can see the live. Answers ids only - the client already resolves names. Open to
   * whoever may chat, and read-only.
   */
  @Post(':id/mention-audience')
  @HttpCode(200)
  async mentionAudience(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Body() body: LiveMentionAudienceBodyDto
  ) {
    const caller = callerOf(userId);
    await this.lives.mayChat(caller, id);
    return { ids: await this.chat.mentionAudience(caller, id.toLowerCase(), body?.ids) };
  }

  /**
   * Records a reaction burst: `{ burstId: <uuid>, counts: { like?: n, ... } }`. Open to whoever may
   * watch, a named reader the chat is withheld from included - they react to a live as to a post.
   */
  @Post(':id/reactions')
  async react(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Body() body: LiveReactionBodyDto
  ) {
    const caller = callerOf(userId);
    await this.lives.mayWatch(caller, id);
    return this.chat.react(caller, id, body ?? {});
  }

  /**
   * Hides a message - D6, C14 - by whoever speaks for the live (its broadcaster, or a holder of its
   * association: decision 7) or STAFF. Staff is `mayModerateLive` (a platform admin, a BDE member
   * holding `MODERATE` whose governed spaces hold the live - scoped since 2026-11-02, like the posts'
   * moderation controls - or a `MODERATE` member of the institution whose live it is, owner
   * 2026-11-15). After the end, staff and the holders still hide a line an open report names
   * (decision 18, `LiveChatService.hide`). No watch check: the live's own side and staff moderate
   * what they may not watch.
   */
  @Post(':id/messages/:messageId/hide')
  @HttpCode(200)
  async hide(
    @Param('id') id: string,
    @Param('messageId') messageId: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined
  ) {
    const caller = callerOf(userId);
    // The route-params guard accepts either case; the stored ids are lowercase, so the id is normalised ONCE
    // here, as `cut` does, and every comparison below reads the same value.
    const liveId = id.toLowerCase();
    const isGlobalAdmin = globalAdmin === 'true';
    const staff = await this.associations.mayModerateLive(caller, liveId, { isGlobalAdmin });
    return this.chat.hide(caller, staff, liveId, messageId.toLowerCase(), isGlobalAdmin);
  }
}
