import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Logger,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { IsString, MaxLength } from 'class-validator';
import { AuthSessionsService } from '../auth/auth-sessions.service';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RefusalCode, refusalBody } from '../common/refusal-codes';
import { RouteParams } from '../common/route-params';
import { AccountSuspensionService, SUSPENSION_REASON_MAX } from './account-suspension.service';
import { SuspendedSocketsService } from './suspended-sockets.service';

/** Body of `POST /users/:id/suspension`: the text the suspended person is shown. */
export class SuspendAccountDto {
  @IsString()
  @MaxLength(SUSPENSION_REASON_MAX)
  reason!: string;
}

/**
 * THE PLATFORM ADMIN'S ACCOUNT SUSPENSION AND END-SESSIONS ROUTES (owner decision of 2026-11-19;
 * docs/wiki/services/account-suspension.md). Global admin only, never a BDE or an association admin
 * ([moderation-authority](docs/wiki/moderation-authority.md#sanctions)). Charter principle 3: the
 * admin acts on one named account for a written reason the person reads - nothing here measures or
 * ranks anybody.
 *
 * A suspension ENDS EVERY SESSION of the person, after the column and the journal row are committed:
 * the refusals at `/api/auth/verify`, the refresh, the sign-in and the restore read the column, so a
 * failure of the second step leaves the account refused all the same, and a retry finishes it.
 */
@RouteParams({ id: 'opaque' })
@Controller('users')
export class AccountSuspensionController {
  private readonly logger = new Logger(AccountSuspensionController.name);

  constructor(
    private readonly suspensions: AccountSuspensionService,
    private readonly sessions: AuthSessionsService,
    private readonly sockets: SuspendedSocketsService
  ) {}

  /** Whether `id` is suspended, since when and why: what the person page's Moderation tab shows. */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/people/:id/suspension')
  async state(@Param('id') id: string): Promise<{
    suspended: boolean;
    suspendedAt: string | null;
    reason: string | null;
  }> {
    this.logger.debug(`[SUSPENSION] state read target=${id.slice(0, 8)}`);
    const found = await this.suspensions.suspensionOf(id);
    return {
      suspended: found !== null,
      suspendedAt: found ? found.suspendedAt.toISOString() : null,
      reason: found ? found.reason : null,
    };
  }

  /**
   * Suspends the account `id` with a REQUIRED reason, then ends all its sessions. Never one's own
   * account (403 `SUSPENSION_SELF`), never a platform admin's (403 `SUSPENSION_OF_ADMIN`, from the
   * service, under the row lock). A retry on a suspended account writes nothing new but still ends
   * the sessions, so a failure between the two steps is finished by asking again.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Post(':id/suspension')
  @HttpCode(200)
  async suspend(
    @Param('id') targetId: string,
    @Headers('x-user-id') actorId: string,
    @Body() body: SuspendAccountDto
  ) {
    if (sameAccount(targetId, actorId)) {
      this.logger.warn(`[SUSPENSION] refused: user=${targetId.slice(0, 8)} suspending themselves`);
      throw new ForbiddenException(
        refusalBody(
          RefusalCode.SUSPENSION_SELF,
          'An administrator cannot suspend their own account; another administrator must.'
        )
      );
    }
    const reason = (body?.reason ?? '').trim();
    if (reason.length === 0) {
      this.logger.warn('[SUSPENSION] refused: the reason is empty');
      throw new BadRequestException('A suspension needs a reason, which the person is shown');
    }
    const change = await this.suspensions.suspend(targetId, actorId, reason);
    const sessionsEnded = await this.sessions.revokeOthers(targetId, null);
    // The third step, an event: the gateways close the sockets the account already holds. Run on a
    // retry too. A failure does NOT undo or fail the suspension (it is committed and the sessions are
    // ended): the answer says `socketsClosed: false`, and the person page offers "close their open
    // connections" (`POST :id/sockets/close`), which sends the event again.
    let socketsClosed = true;
    let gatewaysHeard = 0;
    try {
      gatewaysHeard = await this.sockets.announce(targetId);
    } catch (err) {
      socketsClosed = false;
      this.logger.error(
        `[SUSPENSION] target=${targetId.slice(0, 8)} suspended but its sockets were NOT told: ${String(err)}`
      );
    }
    this.logger.log(
      `[SUSPENSION] target=${targetId.slice(0, 8)} suspended (changed=${change.changed}) - ${sessionsEnded} session(s) ended, ${gatewaysHeard} gateway(s) told, socketsClosed=${socketsClosed}`
    );
    return {
      ok: true,
      userId: targetId,
      suspendedAt: change.suspendedAt.toISOString(),
      sessionsEnded,
      socketsClosed,
    };
  }

  /**
   * Sends the socket-close event of a SUSPENDED account again: the admin's retry when the suspension
   * answered `socketsClosed: false`, or a doubt about a connection that stayed open. Idempotent, and
   * it writes nothing: no second journal row, no second end of sessions, the suspension itself is
   * untouched. Refused (409) for an account that is not suspended - this route never closes the
   * sockets of a live account. A failure to send is the 503 of {@link SuspendedSocketsService}.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Post(':id/sockets/close')
  @HttpCode(200)
  async closeSockets(@Param('id') targetId: string, @Headers('x-user-id') actorId: string) {
    this.logger.log(
      `[SUSPENSION] sockets close re-announced requested target=${targetId.slice(0, 8)} by=${(actorId ?? '').slice(0, 8)}`
    );
    if ((await this.suspensions.suspensionOf(targetId)) === null) {
      this.logger.warn(
        `[SUSPENSION] sockets close refused: target=${targetId.slice(0, 8)} is not suspended`
      );
      throw new ConflictException(
        refusalBody(
          RefusalCode.ACCOUNT_NOT_SUSPENDED,
          'The account is not suspended: its sockets are not closed.'
        )
      );
    }
    const gatewaysHeard = await this.sockets.announce(targetId);
    this.logger.log(
      `[SUSPENSION] target=${targetId.slice(0, 8)} sockets re-announced by=${(actorId ?? '').slice(0, 8)}: ${gatewaysHeard} gateway(s) told`
    );
    return { ok: true, userId: targetId, socketsClosed: true };
  }

  /** Lifts the suspension of `id`. The sessions it ended are not restored: the person signs in again. */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Delete(':id/suspension')
  async lift(@Param('id') targetId: string, @Headers('x-user-id') actorId: string) {
    const change = await this.suspensions.lift(targetId, actorId);
    this.logger.log(
      `[SUSPENSION] target=${targetId.slice(0, 8)} lifted (changed=${change.changed})`
    );
    return { ok: true, userId: targetId };
  }

  /**
   * The S8 end-sessions action: ends every session of `id` (an admin's own, the one making the call
   * kept), and nothing else - no refusal, no journal row: the person signs in again, as after a
   * sign-out everywhere. The stored sessions' push registrations end with them (the outbox).
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Post(':id/sessions/end')
  @HttpCode(200)
  async endSessions(
    @Param('id') targetId: string,
    @Headers('x-user-id') actorId: string,
    @Headers('x-session-id') callerSessionId: string | undefined
  ) {
    const own = sameAccount(targetId, actorId);
    // Another administrator's sessions are not ended from here (their own are, the caller's kept).
    if (!own) await this.suspensions.refuseSessionsEndOfAdmin(targetId);
    const keep = own && callerSessionId ? callerSessionId : null;
    const ended = await this.sessions.revokeOthers(targetId, keep);
    this.logger.log(
      `[SUSPENSION] sessions of target=${targetId.slice(0, 8)} ended by=${(actorId ?? '').slice(0, 8)}: ${ended}`
    );
    return { ok: true, ended };
  }
}

/** Two ids name the same account (ids are compared trimmed and lower-cased, like the admin flag's). */
function sameAccount(a: string, b: string | undefined): boolean {
  return a.trim().toLowerCase() === (b ?? '').trim().toLowerCase();
}
