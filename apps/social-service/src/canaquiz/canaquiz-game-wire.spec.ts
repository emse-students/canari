import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CanaquizClock, CanaquizEvents } from './canaquiz-events';
import { CanaquizGameService } from './canaquiz-game.service';
import { QuizGame } from './entities/quiz-game.entity';
import { QuizPlayer } from './entities/quiz-player.entity';
import { QuizAnswer } from './entities/quiz-answer.entity';

/**
 * The bodies the live-game routes answer, against libs/contracts/canaquiz-game-wire.json - the file
 * the client's gameWire.test.ts reads too. The service runs for real over in-memory repositories, so
 * a field added, dropped or retyped here fails this spec AND the client's.
 */
const WIRE = JSON.parse(
  readFileSync(
    join(__dirname, '..', '..', '..', '..', 'libs', 'contracts', 'canaquiz-game-wire.json'),
    'utf8'
  )
) as Record<string, unknown>;

/** The shape of a JSON value: the kind of every leaf and the keys of every object, never the data. */
function shapeOf(value: unknown): unknown {
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.length ? [shapeOf(value[0])] : [];
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, shapeOf(v)])
    );
  }
  return typeof value;
}

/** What goes over the wire: a Date is an ISO string, an undefined key is absent. */
const overTheWire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const GAME_ID = '11111111-1111-4111-8111-111111111111';
const PLAYER_ID = '22222222-2222-4222-8222-222222222222';
const NOW = Date.UTC(2026, 11, 15, 10, 0, 0);

class SilentEvents extends CanaquizEvents {
  publish(): void {}
}

class FixedClock extends CanaquizClock {
  now(): number {
    return NOW;
  }
}

function build() {
  const game = {
    id: GAME_ID,
    quizId: 'q',
    hostId: 'host',
    code: '123456',
    mode: 'projector_phones',
    guestsAllowed: false,
    pseudonyms: false,
    joinsClosed: false,
    status: 'lobby',
    currentIndex: -1,
    questions: [{}, {}, {}],
    questionOpenedAt: null,
    questionClosesAt: null,
  } as unknown as QuizGame;
  const alice = {
    id: PLAYER_ID,
    gameId: GAME_ID,
    userId: 'alice',
    pseudonym: 'Alice',
    points: 0,
    streak: 0,
    joinedAt: new Date(NOW),
    removedAt: null,
  };
  const repos = new Map<unknown, unknown>([
    [QuizGame, { findOne: async () => game }],
    [
      QuizPlayer,
      {
        find: async () => [alice],
        findOne: async ({ where }: { where: { userId?: unknown; id?: string } }) =>
          where.userId === 'alice' || where.id === PLAYER_ID ? alice : null,
      },
    ],
    [QuizAnswer, { find: async () => [] }],
  ]);
  const manager = { getRepository: (e: unknown) => repos.get(e) };
  const dataSource = {
    manager,
    getRepository: manager.getRepository,
    transaction: async (run: (m: unknown) => unknown) =>
      run({
        getRepository: (e: unknown) =>
          e === QuizGame
            ? {
                ...(manager.getRepository(e) as object),
                create: (x: object) => x,
                save: async (x: object) => ({ ...x, id: GAME_ID }),
              }
            : manager.getRepository(e),
        query: async () => [[], 0],
      }),
  };
  const quizRepo = {
    findOne: async () => ({
      id: 'q',
      ownerId: 'host',
      associationId: null,
      defaultTimeLimitSec: 20,
    }),
  };
  const questionRepo = {
    find: async () => [
      { kind: 'true_false', prompt: 'p', points: 1000, timeLimitSec: 20, config: {} },
    ],
  };
  const gameRepo = { findOne: async () => game };
  const directory = { charactersOf: async () => new Map(), displayNameOf: async () => 'Alice' };
  const service = new CanaquizGameService(
    quizRepo as never,
    questionRepo as never,
    gameRepo as never,
    dataSource as never,
    {} as never,
    new FixedClock(),
    new SilentEvents(),
    directory as never
  );
  return { service };
}

describe('CanaQuiz live-game wire shapes (libs/contracts/canaquiz-game-wire.json)', () => {
  it('createGame answers {gameId, code, mode}', async () => {
    const { service } = build();
    const body = overTheWire(await service.createGame('host', 'q', 'projector_phones'));
    expect(shapeOf(body)).toEqual(shapeOf(WIRE.created));
  });

  it('join answers {gameId, playerId}', async () => {
    const { service } = build();
    const body = overTheWire(await service.join('alice', '123456'));
    expect(shapeOf(body)).toEqual(shapeOf(WIRE.joined));
  });

  it("the host's state is the contract's stateHostLobby", async () => {
    const { service } = build();
    const body = overTheWire(await service.stateFor(GAME_ID, 'host'));
    expect(shapeOf(body)).toEqual(shapeOf(WIRE.stateHostLobby));
  });

  it("a player's state is the contract's statePlayerLobby", async () => {
    const { service } = build();
    const body = overTheWire(await service.stateFor(GAME_ID, 'alice'));
    expect(shapeOf(body)).toEqual(shapeOf(WIRE.statePlayerLobby));
  });
});
