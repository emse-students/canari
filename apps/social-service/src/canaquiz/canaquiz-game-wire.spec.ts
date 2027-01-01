import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CanaquizClock, CanaquizEvents } from './canaquiz-events';
import { CanaquizGuestController } from './canaquiz-guest.controller';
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
const BOB_ID = '33333333-3333-4333-8333-333333333333';
const NOW = Date.UTC(2026, 11, 15, 10, 0, 0);

class SilentEvents extends CanaquizEvents {
  publish(): void {}
}

class FixedClock extends CanaquizClock {
  now(): number {
    return NOW;
  }
}

interface Scene {
  status?: string;
  currentIndex?: number;
  guestsAllowed?: boolean;
  /** Alice scored and Bob did not: the ranking has someone to show and someone not to show. */
  played?: boolean;
  /** Only Alice is in the game (a lone guest the host watches): she is the leader, nobody is last. */
  solo?: boolean;
}

function build(scene: Scene = {}) {
  const status = scene.status ?? 'lobby';
  const question = {
    kind: 'multiple_choice',
    prompt: 'p',
    points: 1000,
    timeLimitSec: 20,
    config: { multi: false, answers: [{ text: 'a', correct: true }, { text: 'b' }] },
  };
  const open = status !== 'lobby';
  const game = {
    id: GAME_ID,
    quizId: 'q',
    hostId: 'host',
    code: '123456',
    mode: 'projector_phones',
    guestsAllowed: scene.guestsAllowed === true,
    pseudonyms: false,
    joinsClosed: false,
    status,
    currentIndex: scene.currentIndex ?? -1,
    questions: [question, question, question],
    questionOpenedAt: open ? new Date(NOW - 2000) : null,
    questionClosesAt: open ? new Date(NOW + 18000) : null,
  } as unknown as QuizGame;
  const joinedAt = new Date(NOW);
  const alice = {
    id: PLAYER_ID,
    gameId: GAME_ID,
    userId: 'alice',
    pseudonym: 'Alice',
    points: scene.played ? 900 : 0,
    streak: scene.played ? 1 : 0,
    joinedAt,
    removedAt: null,
  };
  const bob = {
    ...alice,
    id: BOB_ID,
    userId: 'bob',
    pseudonym: 'Bob',
    points: scene.played ? 250 : 0,
    streak: 0,
  };
  const players = scene.played && !scene.solo ? [alice, bob] : [alice];
  const answers = scene.played
    ? [
        {
          playerId: PLAYER_ID,
          answer: { choices: [0] },
          correct: true,
          points: 900,
          elapsedMs: 2000,
        },
      ]
    : [];
  const repos = new Map<unknown, unknown>([
    [QuizGame, { findOne: async () => game }],
    [
      QuizPlayer,
      {
        find: async () => players,
        findOne: async ({ where }: { where: { userId?: unknown; id?: string } }) =>
          players.find((p) => p.userId === where.userId || p.id === where.id) ?? null,
        count: async () => 0,
        save: async (x: object) => ({ ...x, id: PLAYER_ID }),
      },
    ],
    [
      QuizAnswer,
      {
        find: async () => answers,
        exists: async () => false,
        // The insert of an answer: `raw` holds one row when it was stored, none for a duplicate.
        createQueryBuilder: () => {
          const insert = {
            insert: () => insert,
            values: () => insert,
            orIgnore: () => insert,
            returning: () => insert,
            execute: async () => ({ raw: [{ id: 'a1' }] }),
          };
          return insert;
        },
      },
    ],
  ]);
  const manager = { getRepository: (e: unknown) => repos.get(e) };
  const dataSource = {
    manager,
    getRepository: manager.getRepository,
    // The one-call answer (`canaquiz_record_answer`): the stored answer.
    query: async () => [{ r: 'stored' }],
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
        // A SELECT answers rows (no stale game to retire); an UPDATE answers [rows, count].
        query: async (sql: string) => (sql.trimStart().startsWith('SELECT') ? [] : [[], 0]),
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
  const questionRepo = { find: async () => [question] };
  const gameRepo = { findOne: async () => game };
  const directory = { charactersOf: async () => new Map(), displayNameOf: async () => 'Alice' };
  const clock = new FixedClock();
  const service = new CanaquizGameService(
    quizRepo as never,
    questionRepo as never,
    gameRepo as never,
    dataSource as never,
    {} as never,
    clock,
    new SilentEvents(),
    directory as never
  );
  return { service, clock };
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

  it('the guest join adds the token the controller mints', async () => {
    const { service, clock } = build({ guestsAllowed: true });
    const previous = process.env.CANAQUIZ_GUEST_TOKEN_SECRET;
    process.env.CANAQUIZ_GUEST_TOKEN_SECRET = 'wire-spec-secret';
    try {
      const body = overTheWire(
        await new CanaquizGuestController(service, clock).join(
          { headers: { 'x-real-ip': '203.0.113.9' } } as never,
          { code: '123456', pseudonym: 'Zed' } as never
        )
      );
      expect(shapeOf(body)).toEqual(shapeOf(WIRE.guestJoined));
    } finally {
      if (previous === undefined) delete process.env.CANAQUIZ_GUEST_TOKEN_SECRET;
      else process.env.CANAQUIZ_GUEST_TOKEN_SECRET = previous;
    }
  });

  it('the answer route acknowledges {accepted, duplicate}', async () => {
    const { service } = build({ status: 'question', currentIndex: 0 });
    const body = overTheWire(await service.answer(GAME_ID, 'alice', 0, { choices: [0] }));
    expect(shapeOf(body)).toEqual(shapeOf(WIRE.answered));
  });

  it.each(['ranking', 'finished'])(
    'the host sees the lone guest in the %s state (regression: the list was empty)',
    async (status) => {
      const { service } = build({ status, currentIndex: 0, played: true, solo: true });
      const body = overTheWire(await service.stateFor(GAME_ID, 'host')) as {
        ranking: { top: { name: string; points: number }[] };
      };
      expect(body.ranking.top.map((r) => [r.name, r.points])).toEqual([['Alice', 900]]);
    }
  );

  it('the ranking carries what the question just closed earned, so the host reads +900 and not +0', async () => {
    const { service } = build({ status: 'ranking', currentIndex: 0, played: true, solo: true });
    const body = overTheWire(await service.stateFor(GAME_ID, 'host')) as {
      ranking: { top: { name: string; gain: number }[] };
    };
    expect(body.ranking.top.map((r) => [r.name, r.gain])).toEqual([['Alice', 900]]);
    expect(
      (WIRE.stateHostRanking as { ranking: { top: { gain: number }[] } }).ranking.top[0].gain
    ).toBe(900);
  });

  it('the standing carries the GAP as sent, not the neighbour total: Alice 900 vs Bob 250 is 650', async () => {
    const { service } = build({ status: 'ranking', currentIndex: 0, played: true });
    const body = overTheWire(await service.stateFor(GAME_ID, 'alice')) as {
      ranking: { me: { points: number; leadOver: { points: number }; onPodium: boolean } };
    };
    expect(body.ranking.me.points).toBe(900);
    expect(body.ranking.me.leadOver.points).toBe(650);
    expect(body.ranking.me.onPodium).toBe(true);
    const fixture = (
      WIRE.statePlayerRanking as {
        ranking: { me: { points: number; leadOver: { points: number }; onPodium: boolean } };
      }
    ).ranking.me;
    expect(fixture).toMatchObject({ points: 900, leadOver: { points: 650 }, onPodium: true });
  });

  it.each([
    ['stateHostLobby', {}, 'host'],
    ['statePlayerLobby', {}, 'alice'],
    ['stateHostQuestion', { status: 'question', currentIndex: 0, played: true }, 'host'],
    ['statePlayerReveal', { status: 'reveal', currentIndex: 0, played: true }, 'alice'],
    ['statePlayerRanking', { status: 'ranking', currentIndex: 0, played: true }, 'alice'],
    ['stateHostRanking', { status: 'ranking', currentIndex: 0, played: true, solo: true }, 'host'],
    ['stateHostPodium', { status: 'finished', currentIndex: 2, played: true, solo: true }, 'host'],
  ] as [string, Scene, string][])(
    '%s is what the real service answers',
    async (name, scene, who) => {
      const { service } = build(scene);
      const body = overTheWire(await service.stateFor(GAME_ID, who));
      expect(shapeOf(body)).toEqual(shapeOf(WIRE[name]));
    }
  );
});
