/**
 * CANAQUIZ QUESTION IMAGES AGAINST A REAL POSTGRESQL - migration 265, the claim, the release, the
 * reconciliation and the account erasure of an uploader.
 *
 * The unit spec proves the wiring; this proves the SQL: a save claims only its own images under the
 * lock, a release keeps an image a live quiz or an unfinished game cites and deletes the rest, the
 * reconciliation finds an upload nothing cites, and the erasure statements strip the picture from the
 * questions and the frozen game questions before dropping the rows.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files (CI's `test-social-integration`).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { of } from 'rxjs';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { ERASURE_STATEMENTS, erasureParams } from '../internal/account-erasure';
import { CanaquizImagesService } from './canaquiz-images.service';
import { CanaquizService } from './canaquiz.service';
import { QuizQuestionImage } from './entities/quiz-question-image.entity';
import { QuizQuestion } from './entities/quiz-question.entity';
import { Quiz } from './entities/quiz.entity';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const A = '0b6a6d3e-1c2f-4a55-9a1e-3f4d5c6b7a89';
const B = '1c7b7e4f-2d3a-4b66-8b2f-4a5e6d7c8b9a';
const url = (id: string) => `/api/media/public/${id}`;
const question = (id?: string) => ({
  kind: 'true_false',
  prompt: 'Q',
  points: 1000,
  timeLimitSec: null,
  config: { correct: true, ...(id ? { imageUrl: url(id), imageAlt: 'alt' } : {}) },
});

const choiceQuestion = (id: string) => ({
  kind: 'multiple_choice',
  prompt: 'Q',
  points: 1000,
  timeLimitSec: null,
  config: {
    multi: false,
    answers: [
      { text: 'Yes', correct: true, imageUrl: url(id) },
      { text: 'No', correct: false },
    ],
  },
});

maybe('CanaQuiz question images against PostgreSQL (migration 265)', () => {
  const schema = `canaquiz_img_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: CanaquizService;
  let images: CanaquizImagesService;
  const deletes: string[][] = [];

  const migration = (file: string) =>
    readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');
  const row = (id: string) =>
    ds.query('SELECT * FROM quiz_question_images WHERE "mediaId" = $1', [id]);
  const record = (id: string, quizId: string | null, uploaderId: string, ageHours = 0) =>
    ds.query(
      `INSERT INTO quiz_question_images ("mediaId", "quizId", "uploaderId", "createdAt")
       VALUES ($1, $2, $3, now() - make_interval(hours => $4))`,
      [id, quizId, uploaderId, ageHours]
    );

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Quiz, QuizQuestion, QuizQuestionImage],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    await ds.query(migration('208_canaquiz.sql'));
    await ds.query(migration('211_canaquiz_games.sql'));
    await ds.query(migration('265_canaquiz_question_images.sql'));
    await ds.query(migration('265_canaquiz_question_images.sql')); // idempotent
    const http = {
      post: jest.fn((_url: string, body: { mediaIds: string[] }) => {
        deletes.push(body.mediaIds);
        return of({ data: { deleted: body.mediaIds, refused: [] } });
      }),
    };
    images = new CanaquizImagesService(
      http as never,
      { uploadPublicImage: async () => A } as never,
      ds.getRepository(QuizQuestionImage)
    );
    service = new CanaquizService(
      ds.getRepository(Quiz),
      ds.getRepository(QuizQuestion),
      ds,
      { mayAct: async () => false, associationsWhereUserHasFlag: async () => [] } as never,
      images
    );
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  beforeEach(async () => {
    deletes.length = 0;
    await ds.query('DELETE FROM quiz_games');
    await ds.query('DELETE FROM quizzes');
    await ds.query('DELETE FROM quiz_question_images');
  });

  it("binds the caller's unbound upload to the quiz a create writes, and refuses a stranger's", async () => {
    await record(A, null, 'alice');
    await record(B, null, 'bob');
    await expect(
      service.create('alice', { title: 'T', questions: [question(B)] })
    ).rejects.toMatchObject({
      response: { code: 'CANAQUIZ_IMAGE_NOT_YOURS' },
    });
    takeLogged('warn', /^\[CANAQUIZ_IMAGE\] save refused: .*$/);
    const made = await service.create('alice', { title: 'T', questions: [question(A)] });
    expect((await row(A))[0].quizId).toBe(made.id);
    // Another quiz may not cite it now that it is bound.
    await expect(
      service.create('alice', { title: 'U', questions: [question(A)] })
    ).rejects.toMatchObject({
      response: { code: 'CANAQUIZ_IMAGE_NOT_YOURS' },
    });
    takeLogged('warn', /^\[CANAQUIZ_IMAGE\] save refused: .*$/);
  });

  it('deletes an image with its quiz, and an image an edit dropped', async () => {
    await record(A, null, 'alice');
    await record(B, null, 'alice');
    const made = await service.create('alice', {
      title: 'T',
      questions: [question(A), question(B)],
    });
    await service.update(made.id, 'alice', { title: 'T', revision: 1, questions: [question(A)] });
    expect(deletes).toEqual([[B]]);
    expect(await row(B)).toHaveLength(0);
    expect(await row(A)).toHaveLength(1);

    await service.remove(made.id, 'alice', false);
    expect(deletes).toEqual([[B], [A]]);
    expect(await row(A)).toHaveLength(0);
  });

  it('keeps the image of a retired quiz while a game in progress still shows it', async () => {
    await record(A, null, 'alice');
    const made = await service.create('alice', { title: 'T', questions: [question(A)] });
    await ds.query(
      `INSERT INTO quiz_games ("quizId", "hostId", "code", "status", "questions")
       VALUES ($1, 'alice', 'ABC123', 'question', $2::jsonb)`,
      [made.id, JSON.stringify([question(A)])]
    );
    await service.remove(made.id, 'alice', false);
    expect(deletes).toEqual([]);
    expect(await row(A)).toHaveLength(1);

    await ds.query(`UPDATE quiz_games SET status = 'finished'`);
    await images.releaseUncited([A], 'test');
    expect(deletes).toEqual([[A]]);
  });

  it('never deletes an id it has no row for', async () => {
    await images.releaseUncited([A], 'test');
    expect(deletes).toEqual([]);
  });

  it('reconciles an upload nothing cites after the grace, and spares a fresh one and a cited one', async () => {
    await record(A, null, 'alice', 48); // abandoned
    await record(B, null, 'alice', 1); // fresh: the save that will cite it may still come
    expect(await images.reconcileOnce()).toBe(1);
    expect(deletes).toEqual([[A]]);
    expect(await row(B)).toHaveLength(1);
  });

  it("strips an erased uploader's pictures from questions and frozen games, then drops the rows", async () => {
    await record(A, null, 'alice');
    await record(B, null, 'bob');
    const made = await service.create('alice', {
      title: 'T',
      questions: [question(A)],
    });
    const other = await service.create('bob', { title: 'U', questions: [question(B)] });
    await ds.query(
      `INSERT INTO quiz_games ("quizId", "hostId", "code", "status", "questions")
       VALUES ($1, 'alice', 'ABC123', 'lobby', $2::jsonb)`,
      [made.id, JSON.stringify([question(A), question(B)])]
    );
    for (const statement of ERASURE_STATEMENTS.filter((s) =>
      s.label.startsWith('quiz_question_images')
    )) {
      await ds.query(statement.sql, erasureParams(statement, 'alice'));
    }
    const mine = await service.get(made.id, 'alice', false);
    expect(mine.questions?.[0].config).toEqual({ correct: true });
    const theirs = await service.get(other.id, 'bob', false);
    expect(theirs.questions?.[0].config.imageUrl).toBe(url(B));
    const [game] = await ds.query('SELECT questions FROM quiz_games');
    expect(game.questions[0].config).toEqual({ correct: true });
    expect(game.questions[1].config.imageUrl).toBe(url(B));
    expect(await row(A)).toHaveLength(0);
    expect(await row(B)).toHaveLength(1);
  });

  it('treats the picture of an answer like a question picture: claimed, kept by a game, released, reconciled', async () => {
    await record(A, null, 'alice');
    await record(B, null, 'alice', 48);
    const made = await service.create('alice', { title: 'T', questions: [choiceQuestion(A)] });
    expect((await row(A))[0].quizId).toBe(made.id);
    // B is cited by nothing: only the answer-aware reconciliation spares A and releases B.
    expect(await images.reconcileOnce()).toBe(1);
    expect(deletes).toEqual([[B]]);
    await ds.query(
      `INSERT INTO quiz_games ("quizId", "hostId", "code", "status", "questions")
       VALUES ($1, 'alice', 'ABC123', 'question', $2::jsonb)`,
      [made.id, JSON.stringify([choiceQuestion(A)])]
    );
    await service.remove(made.id, 'alice', false);
    expect(await row(A)).toHaveLength(1); // the running game still shows it
    await ds.query(`UPDATE quiz_games SET status = 'finished'`);
    await images.releaseUncited([A], 'test');
    expect(deletes).toEqual([[B], [A]]);
  });

  it("strips an erased uploader's answer pictures from questions and frozen games", async () => {
    await record(A, null, 'alice');
    const made = await service.create('alice', { title: 'T', questions: [choiceQuestion(A)] });
    await ds.query(
      `INSERT INTO quiz_games ("quizId", "hostId", "code", "status", "questions")
       VALUES ($1, 'alice', 'ABC123', 'lobby', $2::jsonb)`,
      [made.id, JSON.stringify([choiceQuestion(A)])]
    );
    for (const statement of ERASURE_STATEMENTS.filter((s) =>
      s.label.startsWith('quiz_question_images')
    )) {
      await ds.query(statement.sql, erasureParams(statement, 'alice'));
    }
    const mine = await service.get(made.id, 'alice', false);
    expect(mine.questions?.[0].config.answers).toEqual([
      { text: 'Yes', correct: true },
      { text: 'No', correct: false },
    ]);
    const [game] = await ds.query('SELECT questions FROM quiz_games');
    expect(game.questions[0].config.answers[0]).toEqual({ text: 'Yes', correct: true });
    expect(await row(A)).toHaveLength(0);
  });
});
