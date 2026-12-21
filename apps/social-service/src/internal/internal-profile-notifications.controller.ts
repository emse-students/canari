import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
} from '@nestjs/common';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { PostNotificationsService } from '../posts/post-notifications.service';
import { SYSTEM_ACTOR_ID, SYSTEM_ACTOR_NAME } from '../posts/system-actor';
import { assertInternalSecret } from './internal-secret.util';
import { AdminQueuesService } from '../admin-queues/admin-queues.service';
import { internalAreaRefusal } from '../common/internal-refusal-codes';

/** The two answers an admin can give to a profile correction request (D10). */
export const PROFILE_CORRECTION_OUTCOMES = ['applied', 'refused'] as const;
type ProfileCorrectionOutcome = (typeof PROFILE_CORRECTION_OUTCOMES)[number];

/** The notification type an alumnus gets when an admin's merge of their old account completes. */
export const ALUMNI_MERGE_DONE_TYPE = 'alumni_merge_done';

/**
 * The body core-service posts when a merge closes: two identifiers, each bounded (an account id and
 * a merge row id are a UUID or a short slug, never more than 64 characters).
 */
export class AlumniMergeDoneBody {
  /** The Canari account of the merge target: who is told. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  recipientId!: string;

  /** The closed merge row; the notification's `postId`, which opens `/profile`. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  mergeId!: string;
}

/** The longest refusal note a notification row carries. */
const NOTE_MAX = 500;

interface ProfileCorrectionBody {
  recipientId: string;
  outcome: ProfileCorrectionOutcome;
  /** The correction request this answers; the notification's `postId`, which opens `/profile`. */
  requestId: string;
  /** The admin's reason, for a refusal. Optional. */
  note?: string;
}

/**
 * Tells a person that their profile correction request was applied or refused (WP4b).
 *
 * Internal-only, like every route in this module: core-service owns the request and calls here once
 * it is answered. It reuses the notifications the app already has - the same table, the same
 * notifications page - rather than a parallel channel: the in-app row is the notification, and NO
 * system push is sent (`skipPush`), because the native push tables have no sentence for these two
 * types yet and an unknown type would only log a warning per call. The push is the follow-up.
 *
 * The actor is the platform, not the admin who answered: the person asked Canari, and an admin's
 * identity is not theirs to see. An empty `actorId` is what the client already reads as "draw
 * initials from the name".
 */
@Controller('internal/notifications')
export class InternalProfileNotificationsController {
  private readonly logger = new Logger(InternalProfileNotificationsController.name);

  constructor(
    private readonly notifications: PostNotificationsService,
    private readonly adminQueues: AdminQueuesService
  ) {}

  /**
   * A profile correction was FILED (core-service, `ProfileCorrectionService.create`): every global
   * admin but the requester gets the bell row and the push of `admin_profile_correction`, which
   * clears for all of them once one answers (owner, 2026-11-18; `AdminQueuesService`). Answers how
   * many admins have the bell row (a failed PUSH alone is logged here and still answers them); a
   * failure to write the rows is a 500 the caller logs at ERROR - the request itself is saved.
   */
  @Post('profile-correction-filed')
  @HttpCode(200)
  async profileCorrectionFiled(
    @Headers('x-internal-secret') secret: string | undefined,
    @Body() body: { requestId?: string; requesterId?: string }
  ): Promise<{ told: number }> {
    assertInternalSecret(secret);
    if (!body?.requestId || !body.requesterId) {
      this.logger.warn('[PROFILE_NOTIFY] filed notice refused: malformed body');
      throw new BadRequestException(internalAreaRefusal('PROFILE_NOTIFICATION_REQUEST_REQUIRED'));
    }
    const told = await this.adminQueues.announceProfileCorrection(body.requestId, body.requesterId);
    return { told };
  }

  @Post('profile-correction')
  @HttpCode(200)
  async profileCorrection(
    @Headers('x-internal-secret') secret: string | undefined,
    @Body() body: ProfileCorrectionBody
  ): Promise<{ ok: true }> {
    assertInternalSecret(secret);
    if (
      !body?.recipientId ||
      !body.requestId ||
      !PROFILE_CORRECTION_OUTCOMES.includes(body.outcome)
    ) {
      this.logger.warn(
        `[PROFILE_NOTIFY] refused: malformed body (outcome=${String(body?.outcome)})`
      );
      throw new BadRequestException(internalAreaRefusal('PROFILE_NOTIFICATION_OUTCOME_REQUIRED'));
    }
    // The request left the admins' queue: every global admin recounts (never throws: logged).
    await this.adminQueues.queueChanged({ queue: 'profile-corrections' });
    await this.notifications.createNotification({
      recipientId: body.recipientId,
      type: `profile_correction_${body.outcome}`,
      postId: body.requestId,
      actorId: SYSTEM_ACTOR_ID,
      actorName: SYSTEM_ACTOR_NAME,
      text: (body.note ?? '').slice(0, NOTE_MAX),
      skipPush: true,
    });
    this.logger.log(
      `[PROFILE_NOTIFY] ${body.outcome} for ${body.recipientId.slice(0, 8)} request=${body.requestId.slice(0, 8)}`
    );
    return { ok: true };
  }

  /**
   * An admin's "Rattacher" (D48) completed: MiConnect merged the duplicate into the person's Alumni
   * account, and core-service (`AlumniMergeService.complete`) tells the merge TARGET, whose
   * account now holds the old data. In-app row only (`skipPush`), like the correction answers: the
   * native push tables have no sentence for the type yet. The row's `postId` is the merge id.
   */
  @Post('alumni-merge-done')
  @HttpCode(200)
  async alumniMergeDone(
    @Headers('x-internal-secret') secret: string | undefined,
    @Body() body: AlumniMergeDoneBody
  ): Promise<{ ok: true }> {
    assertInternalSecret(secret);
    if (!body?.recipientId || !body.mergeId) {
      this.logger.warn('[ALUMNI_MERGE_NOTIFY] refused: malformed body');
      throw new BadRequestException(internalAreaRefusal('PROFILE_NOTIFICATION_MERGE_REQUIRED'));
    }
    await this.notifications.createNotification({
      recipientId: body.recipientId,
      type: ALUMNI_MERGE_DONE_TYPE,
      postId: body.mergeId,
      actorId: SYSTEM_ACTOR_ID,
      actorName: SYSTEM_ACTOR_NAME,
      text: '',
      skipPush: true,
    });
    this.logger.log(
      `[ALUMNI_MERGE_NOTIFY] done notice for ${body.recipientId.slice(0, 8)} merge=${body.mergeId.slice(0, 8)}`
    );
    return { ok: true };
  }
}
