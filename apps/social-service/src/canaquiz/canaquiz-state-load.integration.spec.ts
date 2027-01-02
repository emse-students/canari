/**
 * CANAQUIZ STATE READS WITH A FULL ROOM, AGAINST A REAL POSTGRESQL. THE REGRESSION GATE of the load
 * work of 2027-01-02: every transition makes every screen ask for its state at once, and each read
 * used to load the whole room (600 queries and about 500 ms of CPU per transition at 100 players,
 * 1015 queries when the question's time ran out). One batch now loads the room once.
 *
 * The gate counts SQL STATEMENTS, which depends on neither the machine nor a clock: 100 screens asking
 * together must cost no more than two loads (the one the first caller starts and the one the others
 * share), whatever the size of the room.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files.
 */
import { NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { SqlCanaquizDirectory } from './canaquiz-directory';
import { CanaquizClock, CanaquizEvents, type CanaquizGameEvent } from './canaquiz-events';
import { CanaquizGameService } from './canaquiz-game.service';
import { QuizAnswer } from './entities/quiz-answer.entity';
import { QuizGame } from './entities/quiz-game.entity';
import { QuizPlayer } from './entities/quiz-player.entity';
import { QuizQuestion } from './entities/quiz-question.entity';
import { Quiz } from './entities/quiz.entity';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const PLAYERS = 100;
/** Two loads of a game (its row, its players, its answers, their characters). */
const TWO_LOADS = 8;

class FakeClock extends CanaquizClock {
  t = Date.UTC(2026, 0, 1, 12, 0, 0);
  now(): number {
    return this.t;
  }
}

class RecordingEvents extends CanaquizEvents {
  seen: CanaquizGameEvent[] = [];
  publish(event: CanaquizGameEvent): void {
    this.seen.push(event);
  }
}

maybe('CanaQuiz state reads of a full room against PostgreSQL', () => {
  const schema = `canaquiz_state_it_${Math.random().toString(36).slice(2, 10)}`;
  const host = randomUUID();
  let players: string[] = [];
  let quizId: string;
  let admin: Client;
  let ds: DataSource;
  let clock: FakeClock;
  let events: RecordingEvents;
  let games: CanaquizGameService;
  let gameId: string;
  let statements = 0;

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    const count = () => {
      statements++;
    };
    const ignore = () => undefined;
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Quiz, QuizQuestion, QuizGame, QuizPlayer, QuizAnswer],
      synchronize: false,
      logging: ['query'],
      logger: {
        logQuery: count,
        logQueryError: ignore,
        logQuerySlow: ignore,
        logSchemaBuild: ignore,
        logMigration: ignore,
        log: ignore,
      },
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
      await ds.query(readFileSync(join(__dirname, '..', 'migrations', file), 'utf8'));
    }
    await ds.query(`CREATE TABLE users (id text PRIMARY KEY, "displayName" text)`);
    await ds.query(`CREATE TABLE canaquiz_characters ("userId" text PRIMARY KEY, spec jsonb)`);

    clock = new FakeClock();
    events = new RecordingEvents();
    games = new CanaquizGameService(
      ds.getRepository(Quiz),
      ds.getRepository(QuizQuestion),
      ds.getRepository(QuizGame),
      ds,
      {} as never,
      clock,
      events,
      new SqlCanaquizDirectory(ds)
    );
    const quiz = await ds.getRepository(Quiz).save({ ownerId: host, title: 'load' });
    await ds.getRepository(QuizQuestion).save(
      [0, 1].map((position) => ({
        quizId: quiz.id,
        position,
        kind: 'true_false',
        prompt: 'p',
        points: 1000,
        timeLimitSec: 20,
        config: { correct: true },
      }))
    );
    quizId = quiz.id;
  });

  /** A room of its own for each test, so its membership memo is cold and any test passes alone. */
  beforeEach(async () => {
    const rights = jest.spyOn(games as never, 'mayActFor' as never);
    const created = await games.createGame(host, quizId, undefined, { guestsAllowed: true });
    rights.mockRestore();
    gameId = created.gameId;
    players = [];
    for (let i = 0; i < PLAYERS; i++) {
      const joined = await games.joinGuest(created.code, `player ${i}`, `192.0.2.${i}`);
      players.push(joined.playerId);
    }
    events.seen = [];
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  /** Every player's screen asking for its state at once, and what that cost in statements. */
  async function wholeRoomAsks() {
    const before = statements;
    const states = await Promise.all(
      players.map((guestPlayerId) => games.stateFor(gameId, { guestPlayerId }))
    );
    return { states, cost: statements - before };
  }

  it('reads one row per screen the first time it asks, and no more after', async () => {
    const cold = await wholeRoomAsks();
    expect(cold.cost).toBeLessThanOrEqual(PLAYERS + TWO_LOADS);
    for (let round = 0; round < 2; round++) {
      const { cost } = await wholeRoomAsks();
      expect(cost).toBeLessThanOrEqual(TWO_LOADS);
    }
  });

  it('refuses a stranger without loading the room', async () => {
    const before = statements;
    await expect(games.stateFor(gameId, randomUUID())).rejects.toThrow(NotFoundException);
    await expect(games.stateFor(gameId, { guestPlayerId: randomUUID() })).rejects.toThrow(
      NotFoundException
    );
    // A member is looked up as a player then as the host, a guest as a player: no load.
    expect(statements - before).toBeLessThanOrEqual(3);
  });

  it('refuses a remembered player or host whose rows no longer say so', async () => {
    const guestPlayerId = players[0];
    await games.stateFor(gameId, { guestPlayerId });
    await games.stateFor(gameId, host);
    // What an account erasure does to a live game.
    await ds.query(`DELETE FROM quiz_players WHERE "id" = $1`, [guestPlayerId]);
    await ds.query(`UPDATE quiz_games SET "hostId" = $2 WHERE "id" = $1`, [gameId, randomUUID()]);
    await expect(games.stateFor(gameId, { guestPlayerId })).rejects.toThrow(NotFoundException);
    await expect(games.stateFor(gameId, host)).rejects.toThrow(NotFoundException);
  });

  it('costs two loads, not one per player, when a question opens', async () => {
    await wholeRoomAsks();
    await games.start(gameId, host);
    const { states, cost } = await wholeRoomAsks();
    expect(states.every((s) => s.status === 'question' && s.me?.answered === false)).toBe(true);
    expect(cost).toBeLessThanOrEqual(TWO_LOADS);
  });

  it('gives each screen its own result out of the shared load, at the same cost', async () => {
    await wholeRoomAsks();
    await games.start(gameId, host);
    clock.t += 5000;
    // Even players answer right, odd ones wrong.
    await Promise.all(
      players.map((guestPlayerId, i) =>
        games.answer(gameId, { guestPlayerId }, 0, { value: i % 2 === 0 })
      )
    );
    await games.next(gameId, host, 'question');
    const { states, cost } = await wholeRoomAsks();
    expect(cost).toBeLessThanOrEqual(TWO_LOADS);
    expect(states.map((s) => s.me?.result?.correct)).toEqual(players.map((_, i) => i % 2 === 0));
    expect(states.map((s) => s.me?.playerId)).toEqual(players);
    const hostState = await games.stateFor(gameId, host);
    expect(hostState.isHost).toBe(true);
    expect(hostState.lobbyPlayers).toHaveLength(PLAYERS);
  });

  it('closes an expired question ONCE for the whole room', async () => {
    await wholeRoomAsks();
    await games.start(gameId, host);
    events.seen = [];
    clock.t += 60_000;
    const { states, cost } = await wholeRoomAsks();
    expect(states.every((s) => s.status === 'reveal')).toBe(true);
    expect(events.seen.filter((e) => e.type === 'question.revealed')).toHaveLength(1);
    // Two loads plus the one locked close; a settle per screen cost over a thousand.
    expect(cost).toBeLessThanOrEqual(TWO_LOADS + 14);
  });
});
