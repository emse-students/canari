/**
 * CANAQUIZ SLICE 1 AGAINST A REAL POSTGRESQL - migration 208 and the authoring service.
 *
 * The unit specs prove the rules; this proves the SQL: migration 208 applied twice (idempotent) to a
 * throwaway schema, a save that writes its questions in order, the revision guard that lets exactly
 * one of two concurrent saves win, the soft delete, and the list that holds a person's own quizzes
 * and those of the associations they manage.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's `test-social-integration`
 * sets it. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- canaquiz.integration
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { CanaquizService } from './canaquiz.service';
import { QuizQuestion } from './entities/quiz-question.entity';
import { Quiz } from './entities/quiz.entity';

/** These specs never carry an image: the images service is a no-op (its SQL has its own integration spec). */
const noImages = {
  claimForSave: async () => [],
  bindToQuiz: async () => undefined,
  releaseUncited: async () => undefined,
  upload: async () => ({ imageUrl: '' }),
};

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const ASSO = '00000000-0000-4000-8000-0000000c0a51';
const question = (prompt: string) => ({
  kind: 'true_false',
  prompt,
  points: 1000,
  timeLimitSec: null,
  config: { correct: true },
});

maybe('CanaQuiz authoring against PostgreSQL (migration 208)', () => {
  const schema = `canaquiz_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: CanaquizService;
  /** Who manages the association's forms: the association's quizzes follow this. */
  let managers = new Set<string>();

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Quiz, QuizQuestion],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    const migration = readFileSync(join(__dirname, '..', 'migrations', '208_canaquiz.sql'), 'utf8');
    await ds.query(migration);
    await ds.query(migration); // idempotent: a second run is a no-op
    const associations = {
      mayAct: async (userId: string) => managers.has(userId),
      associationsWhereUserHasFlag: async (userId: string) =>
        managers.has(userId) ? [{ id: ASSO, name: 'BDE' }] : [],
    };
    service = new CanaquizService(
      ds.getRepository(Quiz),
      ds.getRepository(QuizQuestion),
      ds,
      associations as never,
      noImages as never
    );
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  beforeEach(async () => {
    managers = new Set();
    await ds.query('DELETE FROM quizzes');
  });

  it('stores the questions in order and reads them back', async () => {
    const made = await service.create('alice', {
      title: 'Culture',
      questions: [question('one'), question('two'), question('three')],
    });
    const read = await service.get(made.id, 'alice', false);
    expect(read.questions?.map((q) => q.prompt)).toEqual(['one', 'two', 'three']);
    expect(read.revision).toBe(1);
  });

  it('lets exactly one of two saves on the same revision win', async () => {
    const made = await service.create('alice', { title: 'T', questions: [question('a')] });
    const save = (title: string) =>
      service.update(made.id, 'alice', { title, questions: [question(title)], revision: 1 });
    const results = await Promise.allSettled([save('first'), save('second')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    const read = await service.get(made.id, 'alice', false);
    expect(read.revision).toBe(2);
    expect(read.questions).toHaveLength(1);
  });

  it('lists a persons own quizzes and those of the associations they manage, never a retired one', async () => {
    managers.add('alice');
    const mine = await service.create('alice', { title: 'Mine', questions: [question('a')] });
    await service.create('alice', {
      title: 'Bureau',
      questions: [question('a'), question('b')],
      associationId: ASSO,
    });
    const gone = await service.create('alice', { title: 'Gone', questions: [] });
    await service.remove(gone.id, 'alice', false);
    await service.create('bob', { title: 'Bobs', questions: [] });

    const list = await service.listMine('alice');
    expect(list.map((q) => q.title).sort()).toEqual(['Bureau', 'Mine']);
    expect(list.find((q) => q.id === mine.id)?.questionCount).toBe(1);
    expect(list.find((q) => q.title === 'Bureau')?.questionCount).toBe(2);

    // A member who loses the flag no longer sees the association's quiz.
    managers.delete('alice');
    expect((await service.listMine('alice')).map((q) => q.title)).toEqual(['Mine']);
  });

  it('deletes the questions with their quiz row (the foreign key cascades)', async () => {
    const made = await service.create('alice', { title: 'T', questions: [question('a')] });
    await ds.query('DELETE FROM quizzes WHERE id = $1', [made.id]);
    const left = await ds.query('SELECT 1 FROM quiz_questions WHERE "quizId" = $1', [made.id]);
    expect(left).toHaveLength(0);
  });
});
