/**
 * THE PIN QUESTIONS AND THE BRAINSTORM AGAINST A REAL POSTGRESQL (migrations 211 to 216, 270).
 *
 * A pin is scored on the server clock like a slider; a drop pin is shown and never scored; a
 * brainstorm walks collect, group (the host moves and hides ideas) and vote, then pays the authors of
 * the three most voted groups. Time is a fake clock. GATED ON `SOCIAL_IT_DATABASE_URL`, like the other
 * integration files.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { CanaquizClock, CanaquizEvents, type CanaquizGameEvent } from './canaquiz-events';
import { SqlCanaquizDirectory } from './canaquiz-directory';
import { CanaquizGameService } from './canaquiz-game.service';
import { CanaquizService } from './canaquiz.service';
import { QuizAnswer } from './entities/quiz-answer.entity';
import { QuizGame } from './entities/quiz-game.entity';
import { QuizIdea } from './entities/quiz-idea.entity';
import { QuizIdeaVote } from './entities/quiz-idea-vote.entity';
import { QuizPlayer } from './entities/quiz-player.entity';
import { QuizQuestion } from './entities/quiz-question.entity';
import { Quiz } from './entities/quiz.entity';

const IMAGE = '/api/media/public/11111111-1111-4111-8111-111111111111';
const noImages = {
  claimForSave: async () => [],
  bindToQuiz: async () => undefined,
  releaseUncited: async () => undefined,
  upload: async () => ({ imageUrl: '' }),
};

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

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
class RecordingEvents extends CanaquizEvents {
  seen: CanaquizGameEvent[] = [];
  publish(event: CanaquizGameEvent): void {
    this.seen.push(event);
  }
}

const q = (kind: string, config: Record<string, unknown>, points: number, limit: number) => ({
  kind,
  prompt: `${kind}?`,
  points,
  timeLimitSec: limit,
  config,
});

const QUESTIONS = [
  q('pin', { cx: 0.5, cy: 0.5, r: 0.1, ratio: 1, imageUrl: IMAGE }, 1000, 20),
  q('drop_pin', { imageUrl: IMAGE }, 0, 20),
  q('brainstorm', {}, 0, 20),
];

maybe('CanaQuiz pin and brainstorm against PostgreSQL (migration 270)', () => {
  const schema = `canaquiz_bs_it_${Math.random().toString(36).slice(2, 10)}`;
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
      entities: [Quiz, QuizQuestion, QuizGame, QuizPlayer, QuizAnswer, QuizIdea, QuizIdeaVote],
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
      '275_canaquiz_record_answer.sql',
    ]) {
      const sql = readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');
      await ds.query(sql);
      await ds.query(sql); // idempotent
    }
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
    await ds.query(
      `INSERT INTO users (id, "displayName") VALUES ('alice', 'Alice'), ('bob', 'Bob'), ('carol', 'Carol')`
    );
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
    const quiz = await authoring.create('host', { title: 'Pins', questions });
    const game = await games.createGame('host', quiz.id);
    await games.join('alice', game.code, 'Alice');
    await games.join('bob', game.code, 'Bob');
    await games.join('carol', game.code, 'Carol');
    return game;
  }
  const afterCount = (s: { openedAt: string | null; serverNow: string }) => {
    if (s.openedAt && Date.parse(s.openedAt) > Date.parse(s.serverNow)) {
      clock.advance(Date.parse(s.openedAt) - Date.parse(s.serverNow));
    }
  };
  const step = async (gameId: string) => {
    const s = await games.next(gameId, 'host', (await games.stateFor(gameId, 'host')).status);
    afterCount(s);
    return s;
  };

  it('scores a pin on the server clock and shows every pin, anonymously, at the reveal', async () => {
    const game = await newGame();
    const id = game.gameId;
    afterCount(await games.start(id, 'host'));
    // The public question carries the picture, never the circle.
    const open = await games.stateFor(id, 'alice');
    expect(open.question).toMatchObject({ kind: 'pin', imageUrl: IMAGE });
    expect(JSON.stringify(open.question)).not.toContain('"cx"');
    clock.advance(2000);
    await games.answer(id, 'alice', 0, { x: 0.5, y: 0.5 }); // dead centre
    await games.answer(id, 'bob', 0, { x: 0.58, y: 0.5 }); // inside, off centre
    await games.answer(id, 'carol', 0, { x: 0.9, y: 0.1 }); // outside
    await expect(games.answer(id, 'alice', 0, { x: 2, y: 0 })).resolves.toMatchObject({
      duplicate: true,
    });
    await games.next(id, 'host', 'question');
    const s = await games.stateFor(id, 'bob');
    expect(s.reveal).toMatchObject({ kind: 'pin', counts: [2, 1], area: { cx: 0.5, r: 0.1 } });
    expect(s.reveal?.pins).toHaveLength(3);
    expect(JSON.stringify(s.reveal?.pins)).not.toContain('playerId');
    const mine = (await games.stateFor(id, 'alice')).me?.result;
    const his = (await games.stateFor(id, 'bob')).me?.result;
    expect(mine?.correct).toBe(true);
    expect(his?.correct).toBe(true);
    expect(mine?.gained).toBeGreaterThan(his?.gained as number);
    expect((await games.stateFor(id, 'carol')).me?.result).toMatchObject({
      correct: false,
      gained: 0,
    });
  });

  it('refuses a pin outside the image and never scores a drop pin', async () => {
    const game = await newGame();
    const id = game.gameId;
    afterCount(await games.start(id, 'host'));
    await expect(games.answer(id, 'alice', 0, { x: 1.2, y: 0.5 })).rejects.toMatchObject({
      status: 400,
    });
    await step(id); // reveal of the pin
    await step(id); // ranking
    afterCount(await step(id)); // drop pin opens
    clock.advance(1000);
    await games.answer(id, 'alice', 1, { x: 0.2, y: 0.2 });
    await step(id);
    const s = await games.stateFor(id, 'alice');
    expect(s.reveal).toMatchObject({ kind: 'drop_pin', scored: false });
    expect(s.reveal?.pins).toEqual([{ x: 0.2, y: 0.2 }]);
    expect(s.me?.result).toMatchObject({ correct: null, gained: 0 });
  });

  async function toBrainstorm() {
    const game = await newGame([QUESTIONS[2]]);
    afterCount(await games.start(game.gameId, 'host'));
    return game.gameId;
  }
  const ideas = (id: string, who: string, list: string[]) =>
    games.answer(id, who, 0, { ideas: list });

  it('runs collect, group, vote and pays the authors of the most voted groups', async () => {
    const id = await toBrainstorm();
    clock.advance(1000);
    await ideas(id, 'alice', ['Pizza night', 'Karaoke']);
    clock.advance(50); // the earliest idea names its group: keep the order the test reads
    await ideas(id, 'bob', ['pizza  night', 'Escape game']);
    clock.advance(50);
    await ideas(id, 'carol', ['Pizza nigh']); // one letter missing: same group
    expect((await ideas(id, 'alice', ['again'])).duplicate).toBe(true);
    // Nobody sees an idea during the collect step.
    const collect = await games.stateFor(id, 'host');
    expect(collect.brainstorm).toEqual({ phase: 'collect', ideaCount: 5 });
    expect((await games.stateFor(id, 'alice')).brainstorm).toEqual({
      phase: 'collect',
      myIdeas: ['Pizza night', 'Karaoke'],
    });

    // The host closes the collect step: the server groups.
    let s = await games.next(id, 'host', 'question');
    expect(s.status).toBe('question');
    expect(s.brainstorm?.phase).toBe('group');
    expect(s.closesAt).toBeNull();
    const groups = s.brainstorm?.groups ?? [];
    expect(groups).toHaveLength(3);
    const pizza = groups.find((g) => g.ideas.length === 3);
    expect(pizza).toBeDefined();
    expect((await games.stateFor(id, 'bob')).brainstorm).toEqual({ phase: 'group' });
    // Answers are closed in the group step.
    await expect(ideas(id, 'bob', ['late'])).rejects.toMatchObject({ status: 409 });

    // The host hides one idea, and gives another a group of its own.
    const karaoke = groups.find((g) => g.ideas[0].text === 'Karaoke')?.ideas[0];
    await games.editIdea(id, 'host', karaoke?.ideaId as string, { hidden: true });
    const escape = groups.find((g) => g.ideas[0].text === 'Escape game')?.ideas[0];
    await games.editIdea(id, 'host', escape?.ideaId as string, { groupId: null });
    await expect(
      games.editIdea(id, 'host', escape?.ideaId as string, { groupId: 9999 })
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      games.editIdea(id, 'alice', escape?.ideaId as string, { hidden: true })
    ).rejects.toMatchObject({ status: 404 });

    // The vote: hidden ideas are not offered; a group only the voter wrote takes no vote from them.
    s = await games.next(id, 'host', 'question');
    expect(s.brainstorm?.phase).toBe('vote');
    const choices = (await games.stateFor(id, 'alice')).brainstorm?.choices ?? [];
    expect(choices.map((c) => c.text).sort()).toEqual(['Escape game', 'Pizza night']);
    const escapeGroup = choices.find((c) => c.text === 'Escape game')?.groupId as number;
    const pizzaGroup = choices.find((c) => c.text === 'Pizza night')?.groupId as number;
    expect(choices.find((c) => c.groupId === escapeGroup)?.mine).toBe(false);
    await expect(games.answer(id, 'bob', 0, { groups: [escapeGroup] })).rejects.toMatchObject({
      status: 400,
    }); // bob alone wrote Escape game
    await games.answer(id, 'alice', 0, { groups: [pizzaGroup, escapeGroup] });
    expect((await games.answer(id, 'alice', 0, { groups: [pizzaGroup] })).duplicate).toBe(true);
    await games.answer(id, 'bob', 0, { groups: [pizzaGroup] });
    expect((await games.stateFor(id, 'host')).answeredCount).toBe(2);

    // Close the vote: Pizza (2 votes) pays alice, bob and carol, Escape game (1) pays bob.
    s = await games.next(id, 'host', 'question');
    expect(s.status).toBe('reveal');
    expect(s.reveal?.brainstorm).toEqual({
      ideaCount: 4,
      groupCount: 2,
      top: [
        { groupId: pizzaGroup, text: 'Pizza night', votes: 2, ideaCount: 3 },
        { groupId: escapeGroup, text: 'Escape game', votes: 1, ideaCount: 1 },
      ],
    });
    const gained = async (who: string) => (await games.stateFor(id, who)).me?.result?.gained;
    expect(await gained('alice')).toBe(1000);
    expect(await gained('bob')).toBe(2000);
    expect(await gained('carol')).toBe(1000);
    const players = await ds.getRepository(QuizPlayer).find({ where: { gameId: id } });
    expect(players.map((p) => p.points).sort((a, b) => a - b)).toEqual([1000, 1000, 2000]);
    // A brainstorm never changes a streak.
    expect(players.every((p) => p.streak === 0)).toBe(true);
    // The ranking follows its reveal, like a scored question.
    s = await games.next(id, 'host', 'reveal');
    expect(s.status).toBe('ranking');
    expect(events.seen.filter((e) => e.type === 'brainstorm.phase')).toHaveLength(2);
  });

  it('closes the collect step on the server clock and the vote with its limit', async () => {
    const id = await toBrainstorm();
    clock.advance(1000);
    await ideas(id, 'alice', ['one']);
    clock.advance(25_000);
    expect((await games.stateFor(id, 'host')).brainstorm?.phase).toBe('group');
    await games.next(id, 'host', 'question');
    clock.advance(1000);
    const choices = (await games.stateFor(id, 'bob')).brainstorm?.choices ?? [];
    await games.answer(id, 'bob', 0, { groups: [choices[0].groupId] });
    clock.advance(25_000);
    const s = await games.stateFor(id, 'host');
    expect(s.status).toBe('reveal');
    expect(s.reveal?.brainstorm?.top).toHaveLength(1);
  });

  it('refuses a tap on a brainstorm step a timer already closed, and still accepts an old client', async () => {
    const id = await toBrainstorm();
    clock.advance(1000);
    await ideas(id, 'alice', ['one']);
    clock.advance(60_000); // the collect time runs out: the game is in its group step
    await expect(games.next(id, 'host', 'question', 'collect')).rejects.toMatchObject({
      status: 409,
      response: { code: 'CANAQUIZ_BAD_STATE' },
    });
    expect((await games.stateFor(id, 'host')).brainstorm?.phase).toBe('group'); // not skipped
    // An old client names no step: it is accepted on the status alone.
    expect((await games.next(id, 'host', 'question')).brainstorm?.phase).toBe('vote');
  });

  it('pays nobody when nobody voted, and refuses a stale "next" as a typed bad state', async () => {
    const id = await toBrainstorm();
    clock.advance(1000);
    await ideas(id, 'alice', ['one']);
    await games.next(id, 'host', 'question'); // group step
    await games.next(id, 'host', 'question'); // vote step
    // The vote time runs out before the host taps "stop the time": the tap names a state that is gone.
    clock.advance(60_000);
    await expect(games.next(id, 'host', 'question')).rejects.toMatchObject({
      status: 409,
      response: { code: 'CANAQUIZ_BAD_STATE' },
    });
    const s = await games.stateFor(id, 'host');
    expect(s.status).toBe('reveal');
    expect(s.reveal?.brainstorm?.top).toEqual([]);
    const players = await ds.getRepository(QuizPlayer).find({ where: { gameId: id } });
    expect(players.every((p) => p.points === 0)).toBe(true);
    expect((await games.stateFor(id, 'alice')).me?.result?.gained).toBe(0);
  });

  it('keeps a player to 3 votes when two disjoint sends race, and keeps a hidden mark when the idea moves', async () => {
    const id = await toBrainstorm();
    clock.advance(1000);
    await ideas(id, 'carol', [
      'alpha one',
      'bravo two',
      'charlie three',
      'delta four',
      'echo five',
    ]);
    clock.advance(50);
    await ideas(id, 'bob', ['foxtrot six', 'golf seven', 'hotel eight']);
    let s = await games.next(id, 'host', 'question');
    const all = (s.brainstorm?.groups ?? []).flatMap((g) => g.ideas);
    // Hide one idea, then move it WITHOUT a hidden field: it stays hidden (and keeps its mark).
    const hotel = all.find((i) => i.text === 'hotel eight');
    await games.editIdea(id, 'host', hotel?.ideaId as string, { hidden: true });
    const [{ hiddenAt: before }] = await ds.query(
      'SELECT "hiddenAt" FROM quiz_ideas WHERE id = $1',
      [hotel?.ideaId]
    );
    clock.advance(5000);
    await games.editIdea(id, 'host', hotel?.ideaId as string, { groupId: null });
    const [{ hiddenAt: after }] = await ds.query(
      'SELECT "hiddenAt" FROM quiz_ideas WHERE id = $1',
      [hotel?.ideaId]
    );
    expect(after).toEqual(before);
    await games.next(id, 'host', 'question');
    const choices = (await games.stateFor(id, 'alice')).brainstorm?.choices ?? [];
    expect(choices).toHaveLength(7);
    const ids = choices.map((c) => c.groupId);
    const sent = await Promise.all([
      games.answer(id, 'alice', 0, { groups: ids.slice(0, 3) }),
      games.answer(id, 'alice', 0, { groups: ids.slice(3, 6) }),
    ]);
    expect(sent.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(sent.filter((r) => r.duplicate)).toHaveLength(1);
    const aliceId = (
      await ds.getRepository(QuizPlayer).findOneByOrFail({ gameId: id, userId: 'alice' })
    ).id;
    expect(await ds.getRepository(QuizIdeaVote).count({ where: { playerId: aliceId } })).toBe(3);
  });

  it('removes ideas and votes with the game, the 30-day sweep and an erased player included', async () => {
    const id = await toBrainstorm();
    clock.advance(1000);
    await ideas(id, 'alice', ['one']);
    await ds.query('DELETE FROM quiz_players WHERE "userId" = \'alice\'');
    expect(await ds.getRepository(QuizIdea).count({ where: { gameId: id } })).toBe(0);
    await ideas(id, 'bob', ['two']);
    await ds.query('DELETE FROM quiz_games WHERE id = $1', [id]);
    expect(await ds.getRepository(QuizIdea).count()).toBe(0);
  });
});
