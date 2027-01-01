/**
 * CANAQUIZ SLICE 2 AGAINST A REAL POSTGRESQL - migration 211 and the live game.
 *
 * A full two-player game on a FAKE CLOCK (the service reads time only through `CanaquizClock`, so no
 * spec asserts a wall clock): lobby, a timed true/false, a poll, a multiple choice, a slide and a typed
 * answer, with the scoring, the idempotent answers, the streaks, the gaps of the ranking and the
 * authority all checked on the rows the SQL really writes.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- canaquiz-game.integration
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { CanaquizClock, CanaquizEvents, type CanaquizGameEvent } from './canaquiz-events';
import { CANAQUIZ_COUNTDOWN_MS, CANAQUIZ_DEFAULT_PSEUDONYM } from './canaquiz-game.constants';
import { SqlCanaquizDirectory } from './canaquiz-directory';
import { CanaquizGameService } from './canaquiz-game.service';
import { CanaquizService } from './canaquiz.service';
import { CanaquizRetentionScheduler } from './canaquiz-retention.scheduler';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { QuizAnswer } from './entities/quiz-answer.entity';
import { QuizGame } from './entities/quiz-game.entity';
import { QuizPlayer } from './entities/quiz-player.entity';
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

/** A clock a test moves by hand. */
class FakeClock extends CanaquizClock {
  constructor(public t = Date.UTC(2026, 0, 1, 12, 0, 0)) {
    super();
  }
  now(): number {
    return this.t;
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

/** The account tables are core-service's: the scratch schema gets the columns the REAL directory reads. */
class RecordingEvents extends CanaquizEvents {
  seen: CanaquizGameEvent[] = [];
  publish(event: CanaquizGameEvent): void {
    this.seen.push(event);
  }
}

const q = (
  kind: string,
  config: Record<string, unknown>,
  points: number,
  timeLimitSec: number | null
) => ({
  kind,
  prompt: `${kind}?`,
  points,
  timeLimitSec,
  config,
});

const QUESTIONS = [
  q('true_false', { correct: true }, 1000, 20),
  q('poll', { multi: false, answers: [{ text: 'x' }, { text: 'y' }] }, 0, null),
  q(
    'multiple_choice',
    { multi: false, answers: [{ text: 'a', correct: true }, { text: 'b' }] },
    2000,
    10
  ),
  q('slide', { body: 'hi' }, 0, null),
  q('typed_answer', { accepted: ['Paris'] }, 1000, 10),
];

maybe('CanaQuiz live game against PostgreSQL (migration 211)', () => {
  const schema = `canaquiz_game_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let clock: FakeClock;
  let events: RecordingEvents;
  let authoring: CanaquizService;
  let games: CanaquizGameService;

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Quiz, QuizQuestion, QuizGame, QuizPlayer, QuizAnswer],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    for (const file of [
      '208_canaquiz.sql',
      '211_canaquiz_games.sql',
      '214_canaquiz_game_access.sql',
      '215_canaquiz_player_removed_character.sql',
      '216_canaquiz_moderation.sql',
      '270_canaquiz_brainstorm.sql',
      '274_canaquiz_answers_drop_game_fk.sql',
      '275_canaquiz_record_answer.sql',
    ]) {
      const sql = readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');
      await ds.query(sql);
      await ds.query(sql); // idempotent
    }
  });

  beforeAll(async () => {
    await ds.query(`CREATE TABLE IF NOT EXISTS users (id text PRIMARY KEY, "displayName" text)`);
    await ds.query(
      `CREATE TABLE IF NOT EXISTS canaquiz_characters ("userId" text PRIMARY KEY, spec jsonb NOT NULL)`
    );
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  beforeEach(async () => {
    await ds.query('DELETE FROM quiz_games');
    await ds.query('DELETE FROM quizzes');
    await ds.query('DELETE FROM users');
    // A member is shown under the account's display name (a typed pseudonym counts only when the host
    // switched pseudonyms on), so the members these specs name carry the name they expect.
    await ds.query(
      `INSERT INTO users (id, "displayName") VALUES ('alice', 'Alice'), ('bob', 'Bob'), ('carol', 'Carol'), ('dave', 'Dave')`
    );
    await ds.query('DELETE FROM canaquiz_characters');
    clock = new FakeClock();
    events = new RecordingEvents();
    const associations = {
      mayAct: async () => false,
      associationsWhereUserHasFlag: async () => [],
    };
    authoring = new CanaquizService(
      ds.getRepository(Quiz),
      ds.getRepository(QuizQuestion),
      ds,
      associations as never,
      noImages as never
    );
    games = new CanaquizGameService(
      ds.getRepository(Quiz),
      ds.getRepository(QuizQuestion),
      ds.getRepository(QuizGame),
      ds,
      associations as never,
      clock,
      events,
      new SqlCanaquizDirectory(ds)
    );
  });

  async function newGame(questions = QUESTIONS) {
    const quiz = await authoring.create('host', { title: 'Culture', questions });
    const game = await games.createGame('host', quiz.id);
    const alice = await games.join('alice', game.code, 'Alice');
    const bob = await games.join('bob', game.code, 'Bob');
    return { quiz, game, alice, bob };
  }

  /** Lets the 3-2-1 count of a timed question run out, so answers are accepted (a slide has none). */
  const afterCount = (s: { openedAt: string | null; serverNow: string }) => {
    if (s.openedAt && Date.parse(s.openedAt) > Date.parse(s.serverNow)) {
      clock.advance(Date.parse(s.openedAt) - Date.parse(s.serverNow));
    }
  };

  /** The host's click: "next" from the state the host's screen shows. */
  const step = async (gameId: string) => {
    const s = await games.next(gameId, 'host', (await games.stateFor(gameId, 'host')).status);
    afterCount(s);
    return s;
  };

  /** The host starts the game and the first question's count runs out. */
  const begin = async (gameId: string) => {
    const s = await games.start(gameId, 'host');
    afterCount(s);
    return s;
  };

  const rows = (gameId: string, index: number) =>
    ds.getRepository(QuizAnswer).find({ where: { gameId, questionIndex: index } });

  it('walks a two-player game: scoring on the server clock, idempotent answers, streaks, gaps', async () => {
    const { game, alice } = await newGame();
    expect(game.code).toMatch(/^\d{6}$/);
    const id = game.gameId;

    // Authority: a stranger runs nothing and sees nothing, and learns nothing from the answer (404).
    await expect(
      games.createGame('stranger', (await ds.getRepository(Quiz).find())[0].id)
    ).rejects.toMatchObject({ status: 404 });
    await expect(games.start(id, 'alice')).rejects.toMatchObject({ status: 404 });
    await expect(games.stateFor(id, 'stranger')).rejects.toMatchObject({ status: 404 });
    // Rejoining keeps the player.
    expect((await games.join('alice', game.code, 'Other')).playerId).toBe(alice.playerId);

    // Q0 true/false, 20 s.
    let s = await begin(id);
    expect(s.status).toBe('question');
    expect(s.question).toEqual(expect.objectContaining({ kind: 'true_false', timeLimitSec: 20 }));
    expect(s.question).not.toHaveProperty('correct');
    await expect(games.start(id, 'host')).rejects.toMatchObject({ status: 409 });

    clock.advance(2000);
    await games.answer(id, 'alice', 0, { value: true });
    clock.advance(3000);
    await games.answer(id, 'bob', 0, { value: false });
    clock.advance(1000);
    // Idempotent: a second answer, even a different one, changes nothing.
    const again = await games.answer(id, 'alice', 0, { value: false });
    expect(again.duplicate).toBe(true);
    const doubled = await Promise.all([
      games.answer(id, 'bob', 0, { value: true }),
      games.answer(id, 'bob', 0, { value: true }),
    ]);
    expect(doubled.every((d) => d.duplicate)).toBe(true);
    const q0 = await rows(id, 0);
    expect(q0).toHaveLength(2);
    expect(q0.find((a) => a.playerId === alice.playerId)).toMatchObject({
      points: 950,
      correct: true,
      elapsedMs: 2000,
    });

    // The timer is the server's: past 20 s the question closes on the next read, nobody's phone decides.
    clock.advance(20_000);
    s = await games.stateFor(id, 'alice');
    expect(s.status).toBe('reveal');
    expect(s.reveal).toMatchObject({ counts: [1, 1], correct: true, answered: 2, correctCount: 1 });
    expect(s.me?.result).toEqual({
      correct: true,
      gained: 950,
      streak: 1,
      answerMs: 2000,
      choices: null,
    });
    expect((await games.stateFor(id, 'bob')).me?.result).toEqual({
      correct: false,
      gained: 0,
      streak: 0,
      answerMs: 5000,
      choices: null,
    });
    await expect(games.answer(id, 'bob', 0, { value: true })).rejects.toMatchObject({
      status: 409,
    });

    // A late click on "next" naming a stale state is refused: no reveal is skipped.
    await expect(games.next(id, 'host', 'question')).rejects.toMatchObject({ status: 409 });
    s = await games.next(id, 'host', 'reveal');
    expect(s.status).toBe('ranking');
    // The ranking rows carry what Q0 earned (duplicates did not double it); bob answered wrong: 0.
    const board = (await games.stateFor(id, 'host')).ranking?.top ?? [];
    expect(board.map((r) => [r.name, r.gain])).toEqual([['Alice', 950]]);
    const lead = (await games.stateFor(id, 'alice')).ranking?.me;
    expect(lead).toMatchObject({ rank: 1, points: 950, streak: 1, gapUp: null });
    expect(lead?.leadOver).toMatchObject({ name: 'Bob', points: 950 });
    const follower = (await games.stateFor(id, 'bob')).ranking?.me;
    expect(follower).toMatchObject({ rank: 2, points: 0, leadOver: null });
    expect(follower?.gapUp).toMatchObject({ name: 'Alice', points: 950 });

    // Q1 poll: no points, no ranking, and it breaks no streak (bob does not even answer).
    s = await step(id);
    expect(s.question?.kind).toBe('poll');
    await games.answer(id, 'alice', 1, { choices: [1] });
    s = await step(id); // closes early
    expect(s.reveal).toMatchObject({ counts: [0, 1], correct: null });
    s = await step(id); // a poll skips the ranking
    expect(s.question?.kind).toBe('multiple_choice');
    expect((await games.stateFor(id, 'alice')).me?.answered).toBe(false);

    // Q2 multiple choice, 2000 points, 10 s: alice instantly, bob at half the time.
    await games.answer(id, 'alice', 2, { choices: [0] });
    clock.advance(5000);
    await games.answer(id, 'bob', 2, { choices: [0] });
    s = await step(id);
    expect(s.status).toBe('reveal');
    expect(s.answeredCount).toBeUndefined(); // only an OPEN question counts answers
    expect((await games.stateFor(id, 'alice')).me?.result).toEqual({
      correct: true,
      gained: 2000,
      streak: 2,
      answerMs: 0,
      choices: [0],
    });
    expect((await games.stateFor(id, 'bob')).me?.result).toEqual({
      correct: true,
      gained: 1500,
      streak: 1,
      answerMs: 5000,
      choices: [0],
    });
    s = await step(id);
    // Two players: the screen lists only the leader, the last player is never listed (charter).
    expect(s.ranking?.top.map((p) => [p.name, p.points, p.rank])).toEqual([['Alice', 2950, 1]]);
    // A player never learns the head count (rank == count would say "last"); the host does.
    expect(s.playerCount).toBe(2);
    expect((await games.stateFor(id, 'alice')).playerCount).toBeNull();
    expect((await games.stateFor(id, 'bob')).playerCount).toBeNull();

    // Q3 slide: no timer, no answer, and next goes straight to Q4.
    s = await step(id);
    expect(s.question).toMatchObject({ kind: 'slide', body: 'hi' });
    expect(s.closesAt).toBeNull();
    await expect(games.answer(id, 'alice', 3, { choices: [0] })).rejects.toMatchObject({
      status: 409,
    });
    s = await step(id);
    expect(s.question?.kind).toBe('typed_answer');
    expect(s.question).not.toHaveProperty('accepted');

    // Q4 typed: bob answers; alice answers only after the time is over and gets nothing.
    clock.advance(1000);
    await games.answer(id, 'bob', 4, { text: ' paris! ' });
    clock.advance(10_000);
    await expect(games.answer(id, 'alice', 4, { text: 'paris' })).rejects.toMatchObject({
      status: 409,
    });
    expect(await rows(id, 4)).toHaveLength(1);
    s = await games.stateFor(id, 'host');
    expect(s.status).toBe('reveal');
    // The streaks survived the poll and the slide: alice's resets on the missing answer, bob's grows.
    expect((await games.stateFor(id, 'alice')).me?.result).toEqual({
      correct: false,
      gained: 0,
      streak: 0,
      answerMs: null,
      choices: null,
    });
    expect((await games.stateFor(id, 'bob')).me?.result).toEqual({
      correct: true,
      gained: 950,
      streak: 2,
      answerMs: 1000,
      choices: null,
    });
    // The host's reveal lists every typed spelling; a player's never carries free text.
    expect((await games.stateFor(id, 'host')).reveal?.typed).toEqual([
      { text: 'paris!', count: 1, correct: true },
    ]);
    expect((await games.stateFor(id, 'bob')).reveal).not.toHaveProperty('typed');

    await step(id);
    const bobStanding = (await games.stateFor(id, 'bob')).ranking?.me;
    expect(bobStanding).toMatchObject({ rank: 2, points: 2450, streak: 2 });
    expect(bobStanding?.gapUp).toMatchObject({ name: 'Alice', points: 500 });

    s = await step(id); // past the last question
    expect(s.status).toBe('finished');
    expect(s.ranking?.top[0].name).toBe('Alice');
    await expect(step(id)).rejects.toMatchObject({ status: 409 });

    expect(events.seen.map((e) => e.type)).toEqual(
      expect.arrayContaining([
        'player.joined',
        'question.opened',
        'question.revealed',
        'ranking.published',
        'game.finished',
      ])
    );
    const finished = events.seen.find((e) => e.type === 'game.finished');
    expect(finished && 'podium' in finished ? finished.podium : []).toBeDefined();
  });

  it('refuses a malformed answer without recording it, and an answer from a non-player', async () => {
    const { game } = await newGame();
    await begin(game.gameId);
    await expect(games.answer(game.gameId, 'alice', 0, { value: 'yes' })).rejects.toMatchObject({
      status: 400,
    });
    await expect(games.answer(game.gameId, 'stranger', 0, { value: true })).rejects.toMatchObject({
      status: 404,
    });
    await expect(games.answer(game.gameId, 'alice', 1, { value: true })).rejects.toMatchObject({
      status: 409,
    });
    expect(await rows(game.gameId, 0)).toHaveLength(0);
  });

  it('answers a malformed SECOND answer as a duplicate, the first one standing', async () => {
    const { game, alice } = await newGame();
    await begin(game.gameId);
    await games.answer(game.gameId, 'alice', 0, { value: true });
    const again = await games.answer(game.gameId, 'alice', 0, { value: 'garbage' });
    expect(again).toEqual({ accepted: true, duplicate: true });
    const stored = await rows(game.gameId, 0);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ playerId: alice.playerId, correct: true });
  });

  /**
   * Resolves once some backend waits for an advisory lock it was not granted: the parked transaction is
   * READ from `pg_locks`, so the check holds on a slow runner (no sleep decides anything).
   */
  async function untilParked(): Promise<void> {
    for (let i = 0; i < 400; i++) {
      const r = await admin.query(
        `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`
      );
      if (r.rows[0].n > 0) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error('no transaction ever waited on the answer fence');
  }

  it('stores every answer of a room that answers at once, and lets the closer count them all', async () => {
    const quiz = await authoring.create('host', { title: 'Culture', questions: QUESTIONS });
    const game = await games.createGame('host', quiz.id);
    const ids = Array.from({ length: 40 }, (_, i) => `u${i}`);
    await ds.query(`INSERT INTO users (id, "displayName") SELECT x, x FROM unnest($1::text[]) x`, [
      ids,
    ]);
    for (const id of ids) await games.join(id, game.code, id);
    await begin(game.gameId);
    const results = await Promise.all(
      ids.map((id) => games.answer(game.gameId, id, 0, { value: true }))
    );
    expect(results.every((r) => r.accepted && !r.duplicate)).toBe(true);
    expect(await rows(game.gameId, 0)).toHaveLength(40);
    await step(game.gameId); // the host closes: every stored answer is scored
    const scored = await ds.query(
      `SELECT count(*)::int AS n FROM quiz_players WHERE "gameId" = $1 AND "points" > 0`,
      [game.gameId]
    );
    expect(scored[0].n).toBe(40);
  });

  it('an answer behind a closer waits for its COMMIT, then sees the closed question and is refused', async () => {
    const { game } = await newGame();
    await begin(game.gameId);
    // The closer, by hand: the exclusive fence, then the state change, held open.
    const closer = ds.createQueryRunner();
    await closer.connect();
    await closer.startTransaction();
    await closer.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `canaquiz-answers:${game.gameId}`,
    ]);
    let done = false;
    const late = games
      .answer(game.gameId, 'alice', 0, { value: true })
      .then(
        (r) => ({ r }),
        (e: unknown) => ({ e })
      )
      .finally(() => {
        done = true;
      });
    // Liveness only (no wall clock asserted): the answer is parked on the fence, not refused yet.
    await untilParked();
    expect(done).toBe(false);
    await closer.query(`UPDATE quiz_games SET status = 'reveal' WHERE id = $1`, [game.gameId]);
    await closer.commitTransaction();
    await closer.release();
    const out = await late;
    expect(out).toMatchObject({ e: { response: { code: 'CANAQUIZ_QUESTION_CLOSED' } } });
    expect(await rows(game.gameId, 0)).toHaveLength(0);
  });

  it('a closer waits for an answer already in flight and then counts it', async () => {
    const { game } = await newGame();
    await begin(game.gameId);
    const holder = ds.createQueryRunner();
    await holder.connect();
    await holder.startTransaction();
    await holder.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [
      `canaquiz-answers:${game.gameId}`,
    ]);
    // Several shared holders never queue on each other.
    await Promise.all(
      [1, 2, 3].map((i) => games.answer(game.gameId, i === 1 ? 'alice' : 'bob', 0, { value: true }))
    );
    clock.advance(60_000); // the question's timer is over: the next call to settle closes it
    let closed = false;
    const closing = games.settle(game.gameId).then(() => {
      closed = true;
    });
    await untilParked();
    expect(closed).toBe(false); // the exclusive fence waits for the holder
    await holder.commitTransaction();
    await holder.release();
    await closing;
    expect(closed).toBe(true);
    const state = await ds.query(`SELECT status FROM quiz_games WHERE id = $1`, [game.gameId]);
    expect(state[0].status).toBe('reveal');
  });

  it('an answer still in flight (fence held, row not committed) makes no other answer wait', async () => {
    const { game, alice } = await newGame();
    await begin(game.gameId);
    // Alice's answer, frozen half-way: the shared fence taken and her row inserted, NOT committed.
    const inflight = ds.createQueryRunner();
    await inflight.connect();
    await inflight.startTransaction();
    await inflight.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [
      `canaquiz-answers:${game.gameId}`,
    ]);
    await inflight.query(
      `INSERT INTO quiz_answers ("gameId", "questionIndex", "playerId", "answer", "correct", "points", "elapsedMs", "answeredAt")
       VALUES ($1, 0, $2, '{"value":true}', true, 950, 0, now())`,
      [game.gameId, alice.playerId]
    );
    // Bob's answer must complete while hers is open: it shares no lock with it (a lock it queued on
    // would leave this await hanging until the test's own timeout).
    await expect(games.answer(game.gameId, 'bob', 0, { value: true })).resolves.toEqual({
      accepted: true,
      duplicate: false,
    });
    await inflight.commitTransaction();
    await inflight.release();
    expect(await rows(game.gameId, 0)).toHaveLength(2);
  });

  it('the remembered window never outlives its question: an old index is refused, the next one read again', async () => {
    const { game } = await newGame();
    await begin(game.gameId);
    await games.answer(game.gameId, 'alice', 0, { value: true }); // remembers question 0
    clock.advance(60_000);
    await games.stateFor(game.gameId, 'host'); // the timer closes question 0
    await step(game.gameId); // reveal -> ranking
    const second = await step(game.gameId); // ranking -> the next question (the poll)
    expect(second.status).toBe('question');
    await expect(games.answer(game.gameId, 'bob', 0, { value: true })).rejects.toMatchObject({
      status: 409,
    });
    await expect(games.answer(game.gameId, 'bob', 1, { choices: [0] })).resolves.toEqual({
      accepted: true,
      duplicate: false,
    });
    expect(await rows(game.gameId, 0)).toHaveLength(1);
    expect(await rows(game.gameId, 1)).toHaveLength(1);
  });

  it('tells the host once per STORED answer (a duplicate or a refusal says nothing)', async () => {
    const { game } = await newGame();
    await begin(game.gameId);
    const count = () => events.seen.filter((e) => e.type === 'answer.received').length;
    const before = count();
    await games.answer(game.gameId, 'alice', 0, { value: true });
    expect(count()).toBe(before + 1);
    await games.answer(game.gameId, 'alice', 0, { value: false });
    await expect(games.answer(game.gameId, 'alice', 0, { value: 'x' })).resolves.toBeDefined();
    expect(count()).toBe(before + 1);
  });

  it('joins the LIVE game when a finished one holds the same code', async () => {
    const { game: first } = await newGame();
    await games.end(first.gameId, 'host');
    const quiz = (await ds.getRepository(Quiz).find())[0];
    const second = await games.createGame('host', quiz.id);
    // The code is unique among live games only, so the finished game may hold the same one.
    await ds.query('UPDATE quiz_games SET code = $1 WHERE id = $2', [first.code, second.gameId]);
    const joined = await games.join('carol', first.code, 'Carol');
    expect(joined.gameId).toBe(second.gameId);
  });

  it('never exposes the head count to a player once the lobby is over, nor lists the last player', async () => {
    const { game } = await newGame();
    await games.join('carol', game.code, 'Carol');
    expect((await games.stateFor(game.gameId, 'alice')).playerCount).toBe(3); // lobby
    await begin(game.gameId);
    await games.answer(game.gameId, 'alice', 0, { value: true });
    await games.answer(game.gameId, 'bob', 0, { value: true });
    await step(game.gameId); // reveal
    const ranking = await step(game.gameId);
    expect(ranking.status).toBe('ranking');
    expect(ranking.playerCount).toBe(3); // the host's screen
    expect(ranking.ranking?.top).toHaveLength(2); // 3 players: the last is never listed
    const carol = await games.stateFor(game.gameId, 'carol');
    expect(carol.playerCount).toBeNull();
    expect(carol.ranking?.top.map((p) => p.name)).not.toContain('Carol');
    const end = await games.end(game.gameId, 'host');
    expect(end.ranking?.top).toHaveLength(2);
    const finished = events.seen.find((e) => e.type === 'game.finished');
    expect(finished && 'podium' in finished ? finished.podium : []).toHaveLength(2);
  });

  it('lets a late player join a game already running, scoring from the current question', async () => {
    const { game } = await newGame();
    await begin(game.gameId);
    const late = await games.join('dave', game.code, 'Dave');
    expect(late.gameId).toBe(game.gameId);
    const answered = await games.answer(game.gameId, 'dave', 0, { value: true });
    expect(answered.duplicate).toBe(false);
  });

  it('limits a member who keeps guessing wrong codes, on the clock, never for good joins', async () => {
    const { game } = await newGame();
    for (let i = 0; i < 10; i++) {
      await expect(games.join('guesser', '000000')).rejects.toMatchObject({ status: 404 });
    }
    await expect(games.join('guesser', game.code)).rejects.toMatchObject({
      status: 429,
      response: { code: 'CANAQUIZ_JOIN_LIMITED' },
    });
    takeLogged('warn', /^\[CANAQUIZ\] join limited: user=guesser guessed too often$/);
    // Someone else is untouched, and the window slides.
    await expect(games.join('other', game.code)).resolves.toBeDefined();
    clock.advance(61_000);
    await expect(games.join('guesser', game.code)).resolves.toBeDefined();
    // Good joins (and rejoins) never count.
    for (let i = 0; i < 15; i++) await games.join('alice', game.code);
    await expect(games.join('alice', game.code)).resolves.toBeDefined();
  });

  it('forgets members who guessed wrong and never came back, so the brake map stays bounded', async () => {
    await newGame();
    for (const who of ['g1', 'g2', 'g3']) {
      await expect(games.join(who, '000000')).rejects.toMatchObject({ status: 404 });
    }
    expect(games.failedJoinMembers()).toBe(3);
    clock.advance(61_000);
    // None of the three returns: the next failure of someone else sweeps them all.
    await expect(games.join('g4', '000000')).rejects.toMatchObject({ status: 404 });
    expect(games.failedJoinMembers()).toBe(1);
  });

  it('bumps the game updatedAt when a lazy timeout closes the question', async () => {
    const { game } = await newGame();
    await begin(game.gameId);
    const read = async (): Promise<number> =>
      new Date(
        (await ds.query('SELECT "updatedAt" FROM quiz_games WHERE id = $1', [game.gameId]))[0]
          .updatedAt
      ).getTime();
    const before = await read();
    clock.advance(21_000);
    await games.settle(game.gameId);
    expect((await games.stateFor(game.gameId, 'host')).status).toBe('reveal');
    expect(await read()).toBe(clock.t);
    expect(await read()).toBeGreaterThan(before);
  });

  it('ends a game early, counting the open scored question first', async () => {
    const { game } = await newGame();
    await begin(game.gameId);
    await games.answer(game.gameId, 'alice', 0, { value: true });
    const s = await games.end(game.gameId, 'host');
    expect(s.status).toBe('finished');
    expect(s.ranking?.top[0]).toMatchObject({ name: 'Alice', points: 1000 });
  });

  it('frees the code of a finished game and of a forgotten one', async () => {
    const { game } = await newGame();
    clock.advance(13 * 60 * 60 * 1000);
    await authoring.create('host', { title: 'Next', questions: QUESTIONS });
    const quiz = (await ds.getRepository(Quiz).find({ where: { title: 'Next' } }))[0];
    await games.createGame('host', quiz.id);
    const old = await ds.getRepository(QuizGame).findOneOrFail({ where: { id: game.gameId } });
    expect(old.status).toBe('finished');
    await expect(games.join('alice', game.code)).rejects.toMatchObject({ status: 404 });
  });

  it('cascades a game away with its players and answers (what the 30-day sweep will rely on)', async () => {
    const { game } = await newGame();
    await begin(game.gameId);
    await games.answer(game.gameId, 'alice', 0, { value: true });
    await ds.query('DELETE FROM quiz_games WHERE id = $1', [game.gameId]);
    expect(
      await ds.query('SELECT 1 FROM quiz_players WHERE "gameId" = $1', [game.gameId])
    ).toHaveLength(0);
    expect(
      await ds.query('SELECT 1 FROM quiz_answers WHERE "gameId" = $1', [game.gameId])
    ).toHaveLength(0);
  });

  it('sweeps games 30 days past their end (or creation when never finished), on the database clock, with their players and answers', async () => {
    const old = await newGame();
    await begin(old.game.gameId);
    await games.answer(old.game.gameId, 'alice', 0, { value: true });
    await games.end(old.game.gameId, 'host');
    const fresh = await newGame();
    const abandoned = await newGame();
    const justUnder = await newGame();
    await games.end(justUnder.game.gameId, 'host');
    // The FakeClock stamps rows in 2026-01-01, but the sweep judges on the DATABASE clock: every row
    // the sweep must see is placed explicitly relative to the database's own NOW().
    await ds.query(
      `UPDATE quiz_games SET "createdAt" = NOW() - interval '1 day', "finishedAt" = NOW() - interval '31 days' WHERE id = $1`,
      [old.game.gameId]
    );
    await ds.query(
      `UPDATE quiz_games SET "createdAt" = NOW() - interval '31 days', "finishedAt" = NULL WHERE id = $1`,
      [abandoned.game.gameId]
    );
    await ds.query(
      `UPDATE quiz_games SET "createdAt" = NOW() - interval '40 days', "finishedAt" = NOW() - interval '29 days' WHERE id = $1`,
      [justUnder.game.gameId]
    );
    await ds.query(
      `UPDATE quiz_games SET "createdAt" = NOW() - interval '1 day', "finishedAt" = NULL WHERE id = $1`,
      [fresh.game.gameId]
    );
    const sweep = new CanaquizRetentionScheduler(ds);
    expect(await sweep.purgeOnce()).toBe(2);
    const left = await ds.query('SELECT id FROM quiz_games');
    // Kept: under 30 days (fresh, and one finished 29 days ago though created 40 days ago); swept: over.
    expect(left.map((r: { id: string }) => r.id).sort()).toEqual(
      [fresh.game.gameId, justUnder.game.gameId].sort()
    );
    expect(
      await ds.query('SELECT 1 FROM quiz_players WHERE "gameId" = $1', [old.game.gameId])
    ).toHaveLength(0);
    expect(
      await ds.query('SELECT 1 FROM quiz_answers WHERE "gameId" = $1', [old.game.gameId])
    ).toHaveLength(0);
    expect(await sweep.purgeOnce()).toBe(0);
  });

  it('hides a pseudonym and a typed text from every viewer and from the results', async () => {
    const { game, alice, bob } = await newGame();
    const id = game.gameId;
    await games.setNameHidden(id, 'host', bob.playerId, true);
    const lobby = await games.stateFor(id, 'host');
    expect(lobby.lobbyPlayers).toContainEqual({
      playerId: bob.playerId,
      name: '',
      nameHidden: true,
    });
    expect(JSON.stringify(await games.stateFor(id, 'alice'))).not.toContain('Bob');
    await games.setNameHidden(id, 'host', bob.playerId, false);
    expect((await games.stateFor(id, 'host')).lobbyPlayers).toContainEqual({
      playerId: bob.playerId,
      name: 'Bob',
    });
    await games.setNameHidden(id, 'host', bob.playerId, true);
    await begin(id);
    await games.answer(id, 'alice', 0, { value: true });
    await games.end(id, 'host');
    const res = await games.resultsFor(id, 'host');
    expect(JSON.stringify(res)).not.toContain('Bob');
    expect(res.hiddenPlayers).toBe(1);
    await expect(games.resultsFor(id, 'alice')).rejects.toMatchObject({ status: 404 });
    expect(alice.playerId).toBeTruthy();
  });

  it('hides a typed text only during the reveal of its question, and hiding twice is a success', async () => {
    const { game } = await newGame([q('typed_answer', { accepted: ['Paris'] }, 1000, 10)]);
    const id = game.gameId;
    await begin(id);
    await games.answer(id, 'bob', 0, { text: 'rude' });
    await expect(games.hideTypedText(id, 'host', 0, 'rude')).rejects.toMatchObject({
      status: 409,
    });
    clock.advance(20_000);
    expect((await games.stateFor(id, 'host')).status).toBe('reveal');
    await games.hideTypedText(id, 'host', 0, 'rude');
    await expect(games.hideTypedText(id, 'host', 0, 'rude')).resolves.toBeDefined();
    await expect(games.hideTypedText(id, 'host', 0, 'never typed')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('scores a slider 80 % on closeness and 20 % on the server clock, and 0 past the margin', async () => {
    const { game } = await newGame([
      q('slider', { min: 0, max: 100, correct: 50, margin: 4 }, 1000, 10),
    ]);
    const id = game.gameId;
    await games.join('carol', game.code, 'Carol');
    await begin(id);
    await games.answer(id, 'alice', 0, { value: 50 }); // exact, instant: all 1000
    clock.advance(5_000);
    await games.answer(id, 'bob', 0, { value: 52 }); // 2 off a margin of 4, half the time gone
    const [a, b] = (await rows(id, 0)).sort((x, y) => y.points - x.points);
    expect(a.points).toBe(1000);
    expect(a.correct).toBe(true);
    expect(b.correct).toBe(true);
    // accuracy 1 - 2/5 = 0.6: 1000 * (0.8 * 0.6 + 0.2 * 0.5) = 580
    expect(b.points).toBe(580);
    await expect(games.answer(id, 'carol', 0, { value: 101 })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('refuses the results of a game still running', async () => {
    const { game } = await newGame();
    await begin(game.gameId);
    await expect(games.resultsFor(game.gameId, 'host')).rejects.toMatchObject({ status: 409 });
  });

  it('refuses an empty quiz', async () => {
    const quiz = await authoring.create('host', { title: 'Empty', questions: [] });
    await expect(games.createGame('host', quiz.id)).rejects.toMatchObject({ status: 409 });
  });
  it('holds a timed question in a 3-2-1 count: the text shows, nobody can answer, the clock starts after', async () => {
    const { game } = await newGame();
    const started = await games.start(game.gameId, 'host');
    expect(Date.parse(started.openedAt as string) - Date.parse(started.serverNow)).toBe(
      CANAQUIZ_COUNTDOWN_MS
    );
    expect(started.question?.kind).toBe('true_false'); // the text is already there for the count
    await expect(games.answer(game.gameId, 'alice', 0, { value: true })).rejects.toMatchObject({
      status: 409,
      response: { code: 'CANAQUIZ_QUESTION_CLOSED' },
    });
    expect(await rows(game.gameId, 0)).toHaveLength(0);
    clock.advance(CANAQUIZ_COUNTDOWN_MS);
    await expect(games.answer(game.gameId, 'alice', 0, { value: true })).resolves.toMatchObject({
      duplicate: false,
    });
    // The time limit counts from the opening, so the count costs nobody a point.
    expect((await rows(game.gameId, 0))[0].points).toBe(1000);
  });

  it('removes a player from the lobby: counted nowhere, told, never back, and only by the host', async () => {
    const { game, alice, bob } = await newGame();
    await expect(games.removePlayer(game.gameId, 'alice', alice.playerId)).rejects.toMatchObject({
      status: 404,
    });
    const after = await games.removePlayer(game.gameId, 'host', alice.playerId);
    expect(after.playerCount).toBe(1);
    expect(after.lobbyPlayers?.map((p) => p.name)).toEqual(['Bob']);
    expect(events.seen).toContainEqual({
      type: 'player.removed',
      gameId: game.gameId,
      playerId: alice.playerId,
    });
    // The removed phone reads "removed" instead of an error, and cannot come back or answer.
    expect((await games.stateFor(game.gameId, 'alice')).me?.removed).toBe(true);
    await expect(games.join('alice', game.code)).rejects.toMatchObject({
      status: 403,
      response: { code: 'CANAQUIZ_REMOVED' },
    });
    await expect(games.removePlayer(game.gameId, 'host', alice.playerId)).rejects.toMatchObject({
      status: 404,
    });
    await begin(game.gameId);
    await expect(games.answer(game.gameId, 'alice', 0, { value: true })).rejects.toMatchObject({
      status: 404,
    });
    // The 404 above is the player row, not the state: alice is ALREADY removed, so nothing is left to
    // remove (the host passed the host check, which is the only thing a 404 on the game means).
    // Removal is allowed in a game under way (moderation): bob can be removed mid-game, the removed
    // phone then reads "removed", and a finished game is the only state that refuses (409).
    const alone = await games.removePlayer(game.gameId, 'host', bob.playerId);
    expect(alone.playerCount).toBe(0);
    const gone = await games.stateFor(game.gameId, 'bob');
    expect(gone.me?.removed).toBe(true);
    expect(gone.question).toBeNull();
    expect(gone.ranking).toBeNull();
    await games.end(game.gameId, 'host');
    await expect(games.removePlayer(game.gameId, 'host', bob.playerId)).rejects.toMatchObject({
      status: 409,
    });
  });

  it('mid-game: the host lists the roster, removes a player, ranks close up, the removed phone reads only "removed"', async () => {
    const { game, alice } = await newGame();
    await games.join('carol', game.code, 'Carol');
    await begin(game.gameId);
    await games.answer(game.gameId, 'alice', 0, { value: true });
    clock.advance(1000);
    await games.answer(game.gameId, 'bob', 0, { value: true });
    // The roster outlives the lobby for the host, and for the host only.
    const mid = await games.stateFor(game.gameId, 'host');
    expect(mid.lobbyPlayers?.map((p) => p.name).sort()).toEqual(['Alice', 'Bob', 'Carol']);
    expect((await games.stateFor(game.gameId, 'bob')).lobbyPlayers).toBeUndefined();
    await step(game.gameId);
    await step(game.gameId);
    expect((await games.stateFor(game.gameId, 'bob')).ranking?.me?.rank).toBe(2);
    const after = await games.removePlayer(game.gameId, 'host', alice.playerId);
    expect(after.lobbyPlayers?.map((p) => p.name).sort()).toEqual(['Bob', 'Carol']);
    // Alice's phone: removed, no question, no ranking. Bob's rank closed up to the lead.
    const gone = await games.stateFor(game.gameId, 'alice');
    expect(gone.me?.removed).toBe(true);
    expect(gone.ranking).toBeNull();
    expect((await games.stateFor(game.gameId, 'bob')).ranking?.me?.rank).toBe(1);
  });

  it('tells a player how many play, except the one at the bottom', async () => {
    const { game } = await newGame();
    await games.join('carol', game.code, 'Carol');
    await begin(game.gameId);
    await games.answer(game.gameId, 'alice', 0, { value: true });
    clock.advance(1000);
    await games.answer(game.gameId, 'bob', 0, { value: true });
    await step(game.gameId);
    await step(game.gameId);
    expect((await games.stateFor(game.gameId, 'alice')).ranking?.me?.of).toBe(3);
    expect((await games.stateFor(game.gameId, 'bob')).ranking?.me?.of).toBe(3);
    expect((await games.stateFor(game.gameId, 'carol')).ranking?.me?.of).toBeNull();
  });

  describe('slice 3: players, access options and the reconnect rule', () => {
    const open = async (options: { guestsAllowed?: boolean; pseudonyms?: boolean } = {}) => {
      const quiz = await authoring.create('host', { title: 'Culture', questions: QUESTIONS });
      return games.createGame('host', quiz.id, undefined, options);
    };

    it('plays a member under the display name unless the host switched pseudonyms on', async () => {
      await ds.query(`INSERT INTO users (id, "displayName") VALUES ('m1', 'Marie Curie')`);
      const plain = await open();
      await games.join('m1', plain.code, 'Typed');
      expect((await games.stateFor(plain.gameId, 'm1')).me?.name).toBe('Marie Curie');
      const masked = await open({ pseudonyms: true });
      await games.join('m1', masked.code, 'Typed');
      expect((await games.stateFor(masked.gameId, 'm1')).me?.name).toBe('Typed');
    });

    it('tells a member, before the join, whether the game asks a pseudonym, and a wrong code is a failed guess', async () => {
      const plain = await open();
      const masked = await open({ pseudonyms: true });
      expect(await games.accessOf('m2', plain.code)).toEqual({ pseudonyms: false });
      expect(await games.accessOf('m2', masked.code)).toEqual({ pseudonyms: true });
      await expect(games.accessOf('m2', '000000')).rejects.toMatchObject({ status: 404 });
      expect(games.failedJoinMembers()).toBeGreaterThan(0);
    });

    it('lets a guest in only when the host allowed guests, and always under a typed pseudonym', async () => {
      const closed = await open();
      await expect(games.joinGuest(closed.code, 'Zed', '1.2.3.4')).rejects.toMatchObject({
        status: 403,
        response: { code: 'CANAQUIZ_MEMBERS_ONLY' },
      });
      const game = await open({ guestsAllowed: true });
      await expect(games.joinGuest(game.code, '   ', '1.2.3.4')).rejects.toMatchObject({
        status: 400,
        response: { code: 'CANAQUIZ_PSEUDONYM_REQUIRED' },
      });
      const guest = await games.joinGuest(game.code, 'Zed', '1.2.3.4');
      const stored = await ds
        .getRepository(QuizPlayer)
        .findOneOrFail({ where: { id: guest.playerId } });
      expect(stored).toMatchObject({ userId: null, pseudonym: 'Zed' });
      const state = await games.stateFor(game.gameId, { guestPlayerId: guest.playerId });
      expect(state.me).toMatchObject({ playerId: guest.playerId, name: 'Zed' });
      // A guest of another game is nobody here.
      const other = await open({ guestsAllowed: true });
      await expect(
        games.stateFor(other.gameId, { guestPlayerId: guest.playerId })
      ).rejects.toMatchObject({ status: 404 });
    });

    it('closes the lobby to NEW players only: a player who is in may come back', async () => {
      const game = await open({ guestsAllowed: true });
      const guest = await games.joinGuest(game.code, 'Zed', '1.2.3.4');
      await games.join('m1', game.code);
      await games.setJoinsOpen(game.gameId, 'host', false);
      await expect(games.join('m2', game.code)).rejects.toMatchObject({
        status: 409,
        response: { code: 'CANAQUIZ_JOINS_CLOSED' },
      });
      await expect(games.joinGuest(game.code, 'Yan', '1.2.3.4')).rejects.toMatchObject({
        status: 409,
      });
      expect((await games.join('m1', game.code)).gameId).toBe(game.gameId); // rejoin
      await expect(games.setJoinsOpen(game.gameId, 'm1', true)).rejects.toMatchObject({
        status: 404,
      });
      await games.setJoinsOpen(game.gameId, 'host', true);
      await expect(games.join('m2', game.code)).resolves.toBeDefined();
      expect(guest.playerId).toBeDefined();
    });

    it('keeps the score of a member who drops and returns, with no second join announced', async () => {
      const { game, alice } = await newGame();
      await begin(game.gameId);
      clock.advance(1000);
      await games.answer(game.gameId, 'alice', 0, { value: true });
      const joinedBefore = events.seen.filter((e) => e.type === 'player.joined').length;
      const back = await games.join('alice', game.code, 'Other');
      expect(back.playerId).toBe(alice.playerId);
      expect(events.seen.filter((e) => e.type === 'player.joined')).toHaveLength(joinedBefore);
      clock.advance(25_000);
      const s = await games.stateFor(game.gameId, 'alice');
      expect(s.me?.result).toMatchObject({ correct: true, gained: 975 });
    });

    it('gives a guest who answers after the limit nothing, and keeps the rest of their score', async () => {
      const game = await open({ guestsAllowed: true });
      const guest = await games.joinGuest(game.code, 'Zed', '1.2.3.4');
      const who = { guestPlayerId: guest.playerId };
      await begin(game.gameId);
      clock.advance(2000);
      await games.answer(game.gameId, who, 0, { value: true });
      clock.advance(30_000); // past Q0's 20 s: the question is over
      await expect(games.answer(game.gameId, who, 0, { value: true })).rejects.toMatchObject({
        status: 409,
        response: { code: 'CANAQUIZ_QUESTION_CLOSED' },
      });
      const after = await games.stateFor(game.gameId, who);
      expect(after.me?.result).toMatchObject({ correct: true, gained: 950 });
      await games.next(game.gameId, 'host', 'reveal');
      // The player who never answered Q0 would hold 0 for it; the one who did keeps 950.
      expect((await games.stateFor(game.gameId, who)).ranking?.me?.points).toBe(950);
    });

    it('brakes a visitor network that guesses codes, on the clock, with a higher bound than a member', async () => {
      await open({ guestsAllowed: true });
      for (let i = 0; i < 60; i++) {
        await expect(games.joinGuest('000000', 'Zed', '9.9.9.9')).rejects.toMatchObject({
          status: 404,
        });
      }
      await expect(games.joinGuest('000000', 'Zed', '9.9.9.9')).rejects.toMatchObject({
        status: 429,
      });
      takeLogged('warn', /^\[CANAQUIZ\] join limited: visitor:9\.9\.9\.9 guessed too often$/);
      await expect(games.joinGuest('000000', 'Zed', '8.8.8.8')).rejects.toMatchObject({
        status: 404,
      });
      clock.advance(61_000);
      await expect(games.joinGuest('000000', 'Zed', '9.9.9.9')).rejects.toMatchObject({
        status: 404,
      });
    });

    it('stores the character a guest drew, refuses a bad one, and a member keeps the account one', async () => {
      const game = await open({ guestsAllowed: true });
      const drawn = {
        skin: 1,
        hair: 2,
        hairColor: 3,
        hat: 4,
        outfit: 5,
        outfitColor: 0,
        accessory: 6,
      };
      await expect(
        games.joinGuest(game.code, 'Bad', '1.2.3.4', { ...drawn, hat: 99 })
      ).rejects.toMatchObject({ status: 400, response: { code: 'CANAQUIZ_CHARACTER_INVALID' } });
      const g = await games.joinGuest(game.code, 'Zed', '1.2.3.4', drawn);
      const m = await games.join('m1', game.code);
      await ds.query(`INSERT INTO canaquiz_characters ("userId", spec) VALUES ('m1', '{"hat":3}')`);
      const asHost = await games.stateFor(game.gameId, 'host');
      expect(asHost.characters).toEqual({ [g.playerId]: drawn, [m.playerId]: { hat: 3 } });
    });

    it('does not count a removed guest toward the guest bound, and cannot bar a re-scan', async () => {
      const game = await open({ guestsAllowed: true });
      const admit = jest.spyOn(
        (games as unknown as { guestBounds: { admit: (...a: unknown[]) => void } }).guestBounds,
        'admit'
      );
      const first = await games.joinGuest(game.code, 'Zed', '1.2.3.4');
      await games.removePlayer(game.gameId, 'host', first.playerId);
      // A guest has no identity: the kick ended that session, but a new scan is a new row.
      const second = await games.joinGuest(game.code, 'Zed', '1.2.3.4');
      expect(second.playerId).not.toBe(first.playerId);
      // The count handed to the bound is the guests still in: the removed one is gone from it.
      expect(admit).toHaveBeenLastCalledWith(expect.anything(), game.gameId, 0);
      expect(
        (await games.stateFor(game.gameId, { guestPlayerId: first.playerId })).me?.removed
      ).toBe(true);
    });

    it('carries the account-bound characters of the players shown, and none for a guest', async () => {
      const game = await open({ guestsAllowed: true });
      const m = await games.join('m1', game.code);
      const g = await games.joinGuest(game.code, 'Zed', '1.2.3.4');
      await ds.query(`INSERT INTO canaquiz_characters ("userId", spec) VALUES ('m1', '{"hat":3}')`);
      const asMember = await games.stateFor(game.gameId, 'm1');
      expect(asMember.characters).toEqual({ [m.playerId]: { hat: 3 } });
      const asHost = await games.stateFor(game.gameId, 'host');
      expect(asHost.lobbyPlayers?.map((p) => p.name).sort()).toEqual(
        [CANAQUIZ_DEFAULT_PSEUDONYM, 'Zed'].sort()
      );
      expect(Object.keys(asHost.characters)).toEqual([m.playerId]);
      const asGuest = await games.stateFor(game.gameId, { guestPlayerId: g.playerId });
      expect(asGuest.characters).toEqual({}); // this guest drew none
      expect(asGuest.lobbyPlayers).toBeUndefined(); // only the host lists the lobby
    });
  });
});
