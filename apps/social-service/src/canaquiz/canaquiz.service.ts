import { quizNotFoundBody } from '../common/refusal-codes';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Repository } from 'typeorm';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { AssociationsService } from '../associations/associations.service';
import { managesForm, managesFormInside, rewritesForm, type MayAct } from '../forms/form-ownership';
import {
  CANAQUIZ_ASSOCIATION_NOT_YOURS,
  CANAQUIZ_DEFAULT_TIME_LIMIT_SEC,
  CANAQUIZ_MAX_DESCRIPTION_LENGTH,
  CANAQUIZ_MAX_TIME_LIMIT_SEC,
  CANAQUIZ_MAX_TITLE_LENGTH,
  CANAQUIZ_MIN_TIME_LIMIT_SEC,
  CANAQUIZ_REVISION_CONFLICT,
  CANAQUIZ_REWRITE_OWNER_ONLY,
} from './canaquiz.constants';
import { CanaquizImagesService } from './canaquiz-images.service';
import {
  canaquizImageIds,
  questionRefusal,
  validateQuestions,
  type ValidQuestion,
} from './canaquiz-question';
import type { SaveQuizDto } from './dto/quiz.dto';
import { QuizQuestion } from './entities/quiz-question.entity';
import { Quiz } from './entities/quiz.entity';

/** A quiz as the API returns it: the row, its questions in order, and what the caller may do. */
export interface QuizView {
  id: string;
  title: string;
  description: string | null;
  defaultTimeLimitSec: number;
  revision: number;
  associationId: string | null;
  ownerId: string;
  questionCount: number;
  createdAt: Date;
  updatedAt: Date;
  /** Only on a single read: the questions in play order. */
  questions?: ValidQuestion[];
}

/** The metadata of a save once judged. */
interface ValidMeta {
  title: string;
  description: string | null;
  defaultTimeLimitSec: number;
}

/**
 * Authoring of CanaQuiz quizzes (slice 1): create, edit, read, list, retire. The authority is the
 * forms one: a PERSONAL quiz belongs to its owner, an ASSOCIATION's to the members holding
 * MANAGE_FORMS (`form-ownership.ts`, reused as is), and rewriting never passes through a platform
 * admin or a parent BDE (decision 8 of `moderation-authority.md`).
 */
@Injectable()
export class CanaquizService {
  private readonly logger = new Logger(CanaquizService.name);

  constructor(
    @InjectRepository(Quiz) private readonly quizRepo: Repository<Quiz>,
    @InjectRepository(QuizQuestion) private readonly questionRepo: Repository<QuizQuestion>,
    private readonly dataSource: DataSource,
    private readonly associations: AssociationsService,
    private readonly images: CanaquizImagesService
  ) {}

  /** `mayAct` of the associations service, in the shape the ownership rules take. */
  private readonly mayActFor: MayAct = (userId, associationId, flag, opts) =>
    this.associations.mayAct(userId, associationId, flag, opts);

  /** Judges the metadata of a save; refuses with a typed reason. */
  private validMeta(dto: SaveQuizDto): ValidMeta {
    const title = typeof dto.title === 'string' ? dto.title.trim() : '';
    if (!title) throw questionRefusal('title_required');
    if (title.length > CANAQUIZ_MAX_TITLE_LENGTH) throw questionRefusal('title_too_long');
    let description: string | null = null;
    if (dto.description !== undefined && dto.description !== null) {
      if (typeof dto.description !== 'string') throw questionRefusal('config_invalid');
      description = dto.description.trim() || null;
      if (description && description.length > CANAQUIZ_MAX_DESCRIPTION_LENGTH) {
        throw questionRefusal('description_too_long');
      }
    }
    let defaultTimeLimitSec = CANAQUIZ_DEFAULT_TIME_LIMIT_SEC;
    if (dto.defaultTimeLimitSec !== undefined && dto.defaultTimeLimitSec !== null) {
      const t = dto.defaultTimeLimitSec;
      if (
        typeof t !== 'number' ||
        !Number.isInteger(t) ||
        t < CANAQUIZ_MIN_TIME_LIMIT_SEC ||
        t > CANAQUIZ_MAX_TIME_LIMIT_SEC
      ) {
        throw questionRefusal('default_time_invalid');
      }
      defaultTimeLimitSec = t;
    }
    return { title, description, defaultTimeLimitSec };
  }

  /** Creates a quiz: personal, or for an association whose forms the caller manages. */
  async create(userId: string, dto: SaveQuizDto): Promise<QuizView> {
    this.logger.debug(
      `[CANAQUIZ] create by user=${userId.slice(0, 8)} ${dto.associationId ? 'for an association' : 'personal'}`
    );
    const meta = this.validMeta(dto);
    const questions = validateQuestions(dto.questions);
    if (dto.associationId) {
      const may = await this.associations.mayAct(
        userId,
        dto.associationId,
        AssociationPermissionFlag.MANAGE_FORMS
      );
      if (!may) {
        this.logger.log(
          `[CANAQUIZ] create refused: user=${userId.slice(0, 8)} does not manage the forms of association ${dto.associationId.slice(0, 8)}`
        );
        throw new ForbiddenException({
          statusCode: 403,
          code: CANAQUIZ_ASSOCIATION_NOT_YOURS,
          message: "Only a member allowed to manage this association's forms may create its quiz.",
        });
      }
    }
    const saved = await this.dataSource.transaction(async (m) => {
      const quiz = await m.getRepository(Quiz).save(
        m.getRepository(Quiz).create({
          ownerId: userId,
          associationId: dto.associationId ?? null,
          ...meta,
          revision: 1,
        })
      );
      // A create has no quiz id until the row is written: claim (the caller's unbound uploads only), then bind.
      const imageIds = await this.images.claimForSave(m, questions, null, userId);
      await this.writeQuestions(m.getRepository(QuizQuestion), quiz.id, questions);
      await this.images.bindToQuiz(m, imageIds, quiz.id);
      return quiz;
    });
    this.logger.log(
      `[CANAQUIZ] quiz ${saved.id.slice(0, 8)} created by user=${userId.slice(0, 8)} (${questions.length} questions)`
    );
    return this.toView(saved, questions.length, questions);
  }

  /** Replaces a quiz's metadata and questions, when the caller rewrites it and the revision is current. */
  async update(
    quizId: string,
    userId: string,
    dto: SaveQuizDto,
    isGlobalAdmin = false
  ): Promise<QuizView> {
    this.logger.debug(`[CANAQUIZ] update ${quizId.slice(0, 8)} by user=${userId.slice(0, 8)}`);
    const quiz = await this.findLive(quizId);
    await this.assertRewriter(quiz, userId, isGlobalAdmin);
    if (typeof dto.revision !== 'number' || !Number.isInteger(dto.revision)) {
      this.logger.log(`[CANAQUIZ] update of ${quizId.slice(0, 8)} refused: no revision named`);
      throw questionRefusal('config_invalid');
    }
    const meta = this.validMeta(dto);
    const questions = validateQuestions(dto.questions);
    const next = await this.dataSource.transaction(async (m) => {
      // The revision is the guard, written in the statement itself: a concurrent save that got there
      // first leaves zero rows to update, whatever the order the two reads happened in.
      const result = await m
        .getRepository(Quiz)
        .createQueryBuilder()
        .update(Quiz)
        .set({ ...meta, revision: () => '"revision" + 1' })
        .where('"id" = :id AND "revision" = :revision AND "deletedAt" IS NULL', {
          id: quizId,
          revision: dto.revision,
        })
        .execute();
      if (!result.affected) {
        this.logger.log(
          `[CANAQUIZ] update of ${quizId.slice(0, 8)} refused: stale revision ${String(dto.revision)}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: CANAQUIZ_REVISION_CONFLICT,
          message: 'The quiz was saved by someone else since this editor was opened.',
        });
      }
      const before = await m.getRepository(QuizQuestion).find({ where: { quizId } });
      await this.images.claimForSave(m, questions, quizId, userId);
      await m.getRepository(QuizQuestion).delete({ quizId });
      await this.writeQuestions(m.getRepository(QuizQuestion), quizId, questions);
      return { quiz: await m.getRepository(Quiz).findOneOrFail({ where: { id: quizId } }), before };
    });
    // The images the save dropped are released once nothing cites them (best-effort, after the commit).
    const kept = new Set(canaquizImageIds(questions));
    await this.images.releaseUncited(
      canaquizImageIds(next.before).filter((id) => !kept.has(id)),
      'quiz edit'
    );
    this.logger.log(
      `[CANAQUIZ] quiz ${quizId.slice(0, 8)} saved by user=${userId.slice(0, 8)} (revision ${next.quiz.revision}, ${questions.length} questions)`
    );
    return this.toView(next.quiz, questions.length, questions);
  }

  /** One quiz with its questions, for a caller who manages it. */
  async get(quizId: string, userId: string, isGlobalAdmin: boolean): Promise<QuizView> {
    this.logger.debug(
      `[CANAQUIZ] read ${quizId.slice(0, 8)} by user=${userId.slice(0, 8)} admin=${isGlobalAdmin}`
    );
    const quiz = await this.findLive(quizId);
    // INSIDE the quiz (owner, 2026-12-24): the read carries the correct answers, so the platform
    // admin, unseated, does not pass (it keeps the removal: `remove`).
    if (!(await managesFormInside(quiz, { userId }, this.mayActFor))) {
      this.logger.log(
        `[CANAQUIZ] read of ${quizId.slice(0, 8)} refused: user=${userId.slice(0, 8)} does not manage it`
      );
      // The same answer as a quiz that does not exist: a stranger learns nothing about its id.
      throw new NotFoundException(quizNotFoundBody());
    }
    const rows = await this.questionRepo.find({ where: { quizId }, order: { position: 'ASC' } });
    const questions = rows.map((r) => ({
      kind: r.kind as ValidQuestion['kind'],
      prompt: r.prompt,
      points: r.points,
      timeLimitSec: r.timeLimitSec,
      config: r.config,
    }));
    return this.toView(quiz, rows.length, questions);
  }

  /** The caller's quizzes: the ones they own plus those of the associations whose forms they manage. */
  async listMine(userId: string): Promise<QuizView[]> {
    this.logger.debug(`[CANAQUIZ] list for user=${userId.slice(0, 8)}`);
    const managed = await this.associations.associationsWhereUserHasFlag(
      userId,
      AssociationPermissionFlag.MANAGE_FORMS
    );
    const managedIds = managed.map((a) => a.id);
    const quizzes = await this.quizRepo.find({
      where: [
        { ownerId: userId, associationId: IsNull(), deletedAt: IsNull() },
        ...(managedIds.length ? [{ associationId: In(managedIds), deletedAt: IsNull() }] : []),
      ],
      order: { updatedAt: 'DESC' },
    });
    const counts = await this.countQuestions(quizzes.map((q) => q.id));
    return quizzes.map((q) => this.toView(q, counts.get(q.id) ?? 0));
  }

  /** Retires a quiz (soft delete): whoever manages it, a regulator included. */
  async remove(quizId: string, userId: string, isGlobalAdmin: boolean): Promise<void> {
    this.logger.debug(`[CANAQUIZ] remove ${quizId.slice(0, 8)} by user=${userId.slice(0, 8)}`);
    const quiz = await this.findLive(quizId);
    if (!(await managesForm(quiz, { userId, isGlobalAdmin }, this.mayActFor))) {
      this.logger.log(
        `[CANAQUIZ] remove of ${quizId.slice(0, 8)} refused: user=${userId.slice(0, 8)} does not manage it`
      );
      throw new NotFoundException(quizNotFoundBody());
    }
    await this.quizRepo.update({ id: quizId }, { deletedAt: new Date() });
    this.logger.log(`[CANAQUIZ] quiz ${quizId.slice(0, 8)} retired by user=${userId.slice(0, 8)}`);
    // The quiz's images go with it, once no game in progress still shows them.
    const rows = await this.questionRepo.find({ where: { quizId } });
    await this.images.releaseUncited(canaquizImageIds(rows), 'quiz retired');
  }

  /**
   * Uploads the image of a question of quiz `quizId` (`null`: a quiz not created yet, the create page).
   * Only someone who may REWRITE the quiz uploads for it - a player, a stranger, a regulator are
   * answered as for any quiz they do not manage; a new quiz needs only a signed-in member, as a
   * create does, and its image is citable by that caller alone.
   */
  async uploadImage(
    quizId: string | null,
    file: { buffer: Buffer; mimetype: string },
    userId: string,
    isGlobalAdmin: boolean,
    authorization: string | undefined
  ): Promise<{ imageUrl: string }> {
    this.logger.debug(
      `[CANAQUIZ] image upload by user=${userId.slice(0, 8)} for ${quizId ? `quiz ${quizId.slice(0, 8)}` : 'a new quiz'}`
    );
    if (quizId !== null) {
      const quiz = await this.findLive(quizId);
      await this.assertRewriter(quiz, userId, isGlobalAdmin);
    }
    return this.images.upload(quizId, file, userId, authorization);
  }

  private async findLive(quizId: string): Promise<Quiz> {
    const quiz = await this.quizRepo.findOne({ where: { id: quizId, deletedAt: IsNull() } });
    if (!quiz) throw new NotFoundException(quizNotFoundBody());
    return quiz;
  }

  /**
   * Rewriting is the organiser's own members' or the personal owner's, never a regulator's. A caller
   * who does not even manage the quiz gets 404 (no probing of ids); only one who manages it without
   * the right to rewrite (a platform admin, a parent BDE) gets the typed 403.
   */
  private async assertRewriter(quiz: Quiz, userId: string, isGlobalAdmin: boolean): Promise<void> {
    if (await rewritesForm(quiz, { userId }, this.mayActFor)) return;
    if (!(await managesForm(quiz, { userId, isGlobalAdmin }, this.mayActFor))) {
      this.logger.log(
        `[CANAQUIZ] rewrite of ${quiz.id.slice(0, 8)} refused: user=${userId.slice(0, 8)} does not manage it, answered 404`
      );
      throw new NotFoundException(quizNotFoundBody());
    }
    this.logger.log(
      `[CANAQUIZ] rewrite of ${quiz.id.slice(0, 8)} refused: user=${userId.slice(0, 8)} regulates it but is not its organiser's own member`
    );
    throw new ForbiddenException({
      statusCode: 403,
      code: CANAQUIZ_REWRITE_OWNER_ONLY,
      message:
        "Only the organising association's members allowed to manage its forms, or a personal quiz's owner, may rewrite a quiz.",
    });
  }

  private async writeQuestions(
    repo: Repository<QuizQuestion>,
    quizId: string,
    questions: ValidQuestion[]
  ): Promise<void> {
    if (!questions.length) return;
    await repo.insert(questions.map((q, position) => ({ quizId, position, ...q })));
  }

  private async countQuestions(quizIds: string[]): Promise<Map<string, number>> {
    if (!quizIds.length) return new Map();
    const rows = await this.questionRepo
      .createQueryBuilder('q')
      .select('q."quizId"', 'quizId')
      .addSelect('COUNT(*)', 'n')
      .where('q."quizId" IN (:...quizIds)', { quizIds })
      .groupBy('q."quizId"')
      .getRawMany<{ quizId: string; n: string }>();
    return new Map(rows.map((r) => [r.quizId, Number(r.n)]));
  }

  private toView(quiz: Quiz, questionCount: number, questions?: ValidQuestion[]): QuizView {
    return {
      id: quiz.id,
      title: quiz.title,
      description: quiz.description,
      defaultTimeLimitSec: quiz.defaultTimeLimitSec,
      revision: quiz.revision,
      associationId: quiz.associationId,
      ownerId: quiz.ownerId,
      questionCount,
      createdAt: quiz.createdAt,
      updatedAt: quiz.updatedAt,
      ...(questions ? { questions } : {}),
    };
  }
}
