import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { firstValueFrom } from 'rxjs';
import type { EntityManager, Repository } from 'typeorm';
import { AssociationsService } from '../associations/associations.service';
import { describeHttpError } from '../common/http-error-log';
import { mediaUrl } from '../internal/service-urls';
import { CANAQUIZ_IMAGE_NOT_YOURS } from './canaquiz.constants';
import { canaquizImageIds, canaquizImageUrl } from './canaquiz-question';
import { QuizQuestionImage } from './entities/quiz-question-image.entity';

const internalHeaders = () => ({ 'x-internal-secret': process.env.INTERNAL_SECRET ?? '' });

/** How long an upload no quiz cites is kept for the save that will cite it. */
export const CANAQUIZ_UNCITED_IMAGE_GRACE_HOURS = 24;

/**
 * Locks every image id, inside the caller's transaction, in sorted order (two saves never deadlock):
 * a save citing it is held until its quiz row commits, a release holds it across its re-read of the
 * citations and the delete. A release therefore never reads "uncited" while a save citing the image
 * is between its check and its commit.
 */
async function lockImages(m: Pick<EntityManager, 'query'>, mediaIds: string[]): Promise<void> {
  for (const id of [...mediaIds].sort()) {
    await m.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `quiz-question-image:${id}`,
    ]);
  }
}

/**
 * Whether a live quiz (not retired) cites `mediaId` in a question, or a game not yet finished
 * (its frozen questions) still shows it - a game in progress outlives an edit or a retirement of
 * its quiz and must keep its pictures until it ends.
 */
async function isCited(m: Pick<EntityManager, 'query'>, mediaId: string): Promise<boolean> {
  const url = canaquizImageUrl(mediaId);
  const rows = (await m.query(
    `SELECT 1 FROM quiz_questions q JOIN quizzes z ON z.id = q."quizId"
      WHERE z."deletedAt" IS NULL
        AND (q.config ->> 'imageUrl' = $1 OR q.config @> $3::jsonb)
     UNION ALL
     SELECT 1 FROM quiz_games g
      WHERE g.status <> 'finished' AND (g.questions @> $2::jsonb OR g.questions @> $4::jsonb)
     LIMIT 1`,
    [
      url,
      JSON.stringify([{ config: { imageUrl: url } }]),
      // An answer's picture (jsonb containment matches any element of the answers array).
      JSON.stringify({ answers: [{ imageUrl: url }] }),
      JSON.stringify([{ config: { answers: [{ imageUrl: url }] } }]),
    ]
  )) as unknown[];
  return rows.length > 0;
}

/**
 * THE LIFETIME OF A CANAQUIZ QUESTION'S IMAGE (owner, 2026-12-29: a question can carry an image,
 * stored as a public upload owned by the quiz author, like a post photo, deleted with the quiz or
 * with the author's account).
 *
 * The image is a PUBLIC asset at the media service (a guest player has no session), uploaded through
 * the SAME route as a form question's image (`AssociationsService.uploadPublicImage`, the 1600 px
 * `content` bound), so the uploader is the media owner and the account erasure deletes the blob.
 * `quiz_question_images` (migration 265) records each upload and is the allowlist of everything below:
 * - an UPLOAD records its row - on the quiz when it exists (`quizId`), unbound from the create page;
 * - a SAVE may cite only an image whose row is this quiz's, or an unbound one its caller uploaded,
 *   which the save then binds ({@link claimForSave}, inside the save's transaction, under each
 *   image's lock). An id is not a secret: without this a manager could cite another quiz's image,
 *   remove it, and have it deleted under the other quiz;
 * - a RELEASE deletes the blob, then the row, once nothing cites it - re-read under the lock: an
 *   image replaced or removed, its quiz retired, its game finished;
 * - the hourly RECONCILIATION releases every row older than a day that nothing cites;
 * - the ERASURE of the uploader's account removes its rows and strips the citations
 *   (`account-erasure.ts`), while the media service deletes the blobs it owned.
 * The 30-day results sweep never touches an image: it lives with the quiz, not with a game.
 */
@Injectable()
export class CanaquizImagesService {
  private readonly logger = new Logger(CanaquizImagesService.name);
  private reconciling = false;

  constructor(
    private readonly http: HttpService,
    private readonly associations: AssociationsService,
    @InjectRepository(QuizQuestionImage) private readonly images: Repository<QuizQuestionImage>
  ) {}

  /**
   * Uploads an image for a question: stores it as a public asset owned by the caller, records its
   * row (unbound when `quizId` is null) and returns the URL the question may store. The caller has
   * already been judged allowed to rewrite the quiz (or to author a new one).
   */
  async upload(
    quizId: string | null,
    file: { buffer: Buffer; mimetype: string },
    callerId: string,
    authorization: string | undefined
  ): Promise<{ imageUrl: string }> {
    this.logger.debug(
      `[CANAQUIZ_IMAGE] upload by user=${callerId.slice(0, 8)} for quiz=${quizId?.slice(0, 8) ?? 'unbound'}`
    );
    if (!authorization?.startsWith('Bearer ')) {
      this.logger.log(
        '[CANAQUIZ_IMAGE] upload refused: no bearer token to forward to the media service'
      );
      throw new BadRequestException({
        statusCode: 400,
        code: 'CANAQUIZ_AUTHORIZATION_HEADER_MISSING',
        message: 'The upload needs the caller session.',
      });
    }
    const mediaId = await this.associations.uploadPublicImage(file, authorization, 'content');
    try {
      await this.images.insert({ mediaId, quizId, uploaderId: callerId });
    } catch (err) {
      this.logger.error(
        `[CANAQUIZ_IMAGE] media=${mediaId.slice(0, 8)} stored but its row was not written - deleting it: ${err instanceof Error ? err.message : String(err)}`
      );
      await this.deleteUnrecorded(mediaId);
      throw new ServiceUnavailableException({ statusCode: 503, code: 'try-again' });
    }
    this.logger.log(
      `[CANAQUIZ_IMAGE] recorded media=${mediaId.slice(0, 8)} quiz=${quizId?.slice(0, 8) ?? 'unbound'} by=${callerId.slice(0, 8)}`
    );
    return { imageUrl: canaquizImageUrl(mediaId) };
  }

  /** Deletes a blob just uploaded whose row could not be written: with no row nothing would release it. */
  private async deleteUnrecorded(mediaId: string): Promise<void> {
    try {
      await firstValueFrom(
        this.http.post(
          mediaUrl('media/internal/public-asset-delete'),
          { mediaIds: [mediaId] },
          { headers: internalHeaders() }
        )
      );
    } catch (err) {
      this.logger.error(
        `[CANAQUIZ_IMAGE] media=${mediaId} stored with no row and NOT deleted - an orphan public asset: ${describeHttpError(err)}`
      );
    }
  }

  /**
   * Inside `m`, the transaction that stores the quiz: locks every image `questions` cite, refuses the
   * save (400 `CANAQUIZ_IMAGE_NOT_YOURS`) unless each one is this quiz's or an unbound upload of
   * `callerId`, and binds the unbound ones. `quizId` is null on a create (the row has no id yet):
   * call {@link bindToQuiz} once it does.
   */
  async claimForSave(
    m: Pick<EntityManager, 'query'>,
    questions: ReadonlyArray<{ config: Record<string, unknown> }>,
    quizId: string | null,
    callerId: string
  ): Promise<string[]> {
    const ids = canaquizImageIds(questions);
    if (ids.length === 0) return ids;
    await lockImages(m, ids);
    const rows = (await m.query(
      `SELECT "mediaId", "quizId", "uploaderId" FROM quiz_question_images WHERE "mediaId" = ANY($1)`,
      [ids]
    )) as Array<{ mediaId: string; quizId: string | null; uploaderId: string }>;
    const byId = new Map(rows.map((r) => [r.mediaId, r]));
    for (const id of ids) {
      const row = byId.get(id);
      const allowed =
        row !== undefined &&
        ((quizId !== null && row.quizId === quizId) ||
          (row.quizId === null && row.uploaderId === callerId));
      if (!allowed) {
        this.logger.warn(
          `[CANAQUIZ_IMAGE] save refused: media=${id.slice(0, 8)} is ${row ? `quiz=${row.quizId?.slice(0, 8) ?? 'unbound'}'s` : 'not a recorded quiz image'}, cited by user=${callerId.slice(0, 8)} on quiz=${quizId?.slice(0, 8) ?? 'new'}`
        );
        throw new BadRequestException({
          statusCode: 400,
          code: CANAQUIZ_IMAGE_NOT_YOURS,
          message: 'A question may show only an image uploaded for this quiz.',
        });
      }
    }
    if (quizId !== null) await this.bindToQuiz(m, ids, quizId);
    return ids;
  }

  /** Binds the unbound rows among `ids` to `quizId` - the claim's second half on a create. */
  async bindToQuiz(m: Pick<EntityManager, 'query'>, ids: string[], quizId: string): Promise<void> {
    if (ids.length === 0) return;
    await m.query(
      `UPDATE quiz_question_images SET "quizId" = $2 WHERE "mediaId" = ANY($1) AND "quizId" IS NULL`,
      [ids, quizId]
    );
  }

  /**
   * Releases the images among `mediaIds` that nothing cites any more: the blob first, then the row,
   * each in its own transaction under its lock. Best-effort and never throws: a failure is logged
   * with its id and the hourly reconciliation finds it again.
   */
  async releaseUncited(mediaIds: string[], why: string): Promise<void> {
    let released = 0;
    let kept = 0;
    for (const id of new Set(mediaIds)) {
      try {
        const outcome = await this.images.manager.transaction(async (m) => {
          await lockImages(m, [id]);
          const row = (await m.query(`SELECT 1 FROM quiz_question_images WHERE "mediaId" = $1`, [
            id,
          ])) as unknown[];
          // The allowlist: an id with no row was never a quiz image, whatever a quiz says.
          if (row.length === 0) return 'unlisted' as const;
          if (await isCited(m, id)) return 'cited' as const;
          const res = await firstValueFrom(
            this.http.post<{ deleted: string[]; refused: string[] }>(
              mediaUrl('media/internal/public-asset-delete'),
              { mediaIds: [id] },
              { headers: internalHeaders() }
            )
          );
          if (!(res.data?.deleted ?? []).includes(id)) return 'refused' as const;
          await m.query(`DELETE FROM quiz_question_images WHERE "mediaId" = $1`, [id]);
          return 'released' as const;
        });
        if (outcome === 'released') {
          released++;
          this.logger.log(`[CANAQUIZ_IMAGE] media=${id} (${why}): nothing cites it - deleted`);
        } else if (outcome === 'cited') {
          kept++;
        } else if (outcome === 'refused') {
          this.logger.error(
            `[CANAQUIZ_IMAGE] media=${id} (${why}): the media service refused the delete - not a public asset, so the row is wrong; left for a look`
          );
        } else {
          this.logger.debug(`[CANAQUIZ_IMAGE] media=${id} (${why}): not a recorded quiz image`);
        }
      } catch (err) {
        this.logger.warn(
          `[CANAQUIZ_IMAGE] media=${id} NOT released (${why}) - retried by the hourly reconciliation: ${describeHttpError(err)}`
        );
      }
    }
    if (released + kept > 0) {
      this.logger.log(
        `[CANAQUIZ_IMAGE] (${why}): ${released} released, ${kept} kept (still cited)`
      );
    }
  }

  /** Hourly, at :23 - off the minutes the other purges use. */
  @Cron('23 * * * *')
  async reconcile(): Promise<void> {
    if (this.reconciling) {
      this.logger.warn('[CANAQUIZ_IMAGE] reconciliation still running - this tick is skipped');
      return;
    }
    this.reconciling = true;
    try {
      await this.reconcileOnce();
    } catch (e) {
      this.logger.warn(
        `[CANAQUIZ_IMAGE] reconciliation failed - retried next hour: ${e instanceof Error ? e.message : String(e)}`
      );
    } finally {
      this.reconciling = false;
    }
  }

  /**
   * Hands every row older than the grace that no live quiz or unfinished game cites to
   * {@link releaseUncited}, which re-reads each under its lock. Returns how many were handed over.
   */
  async reconcileOnce(): Promise<number> {
    const rows = (await this.images.query(
      `SELECT i."mediaId" FROM quiz_question_images i
        WHERE i."createdAt" <= NOW() - make_interval(hours => $1)
          AND NOT EXISTS (
            SELECT 1 FROM quiz_questions q JOIN quizzes z ON z.id = q."quizId"
             WHERE z."deletedAt" IS NULL
               AND (q.config ->> 'imageUrl' = '/api/media/public/' || i."mediaId"::text
                    OR q.config @> jsonb_build_object('answers', jsonb_build_array(
                         jsonb_build_object('imageUrl', '/api/media/public/' || i."mediaId"::text))))
          )
          AND NOT EXISTS (
            SELECT 1 FROM quiz_games g
             WHERE g.status <> 'finished'
               AND (g.questions @> jsonb_build_array(jsonb_build_object('config',
                      jsonb_build_object('imageUrl', '/api/media/public/' || i."mediaId"::text)))
                    OR g.questions @> jsonb_build_array(jsonb_build_object('config',
                      jsonb_build_object('answers', jsonb_build_array(
                        jsonb_build_object('imageUrl', '/api/media/public/' || i."mediaId"::text))))))
          )`,
      [CANAQUIZ_UNCITED_IMAGE_GRACE_HOURS]
    )) as Array<{ mediaId: string }>;
    if (rows.length === 0) return 0;
    this.logger.log(
      `[CANAQUIZ_IMAGE] reconciliation: ${rows.length} image(s) nothing cites after ${CANAQUIZ_UNCITED_IMAGE_GRACE_HOURS} h - released`
    );
    await this.releaseUncited(
      rows.map((r) => r.mediaId),
      'reconciliation'
    );
    return rows.length;
  }
}
