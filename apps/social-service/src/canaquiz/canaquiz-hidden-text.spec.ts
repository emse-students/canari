import { CanaquizClock, CanaquizEvents } from './canaquiz-events';
import { CanaquizGameService } from './canaquiz-game.service';
import { QuizAnswer } from './entities/quiz-answer.entity';
import { QuizGame } from './entities/quiz-game.entity';
import { QuizPlayer } from './entities/quiz-player.entity';

/**
 * HIDDEN TEXT NEVER REACHES ANOTHER CLIENT (slice 4). The real service answers every state a game can
 * be in, over in-memory repositories, and the bodies are searched for the text the host hid: one
 * pseudonym and one typed answer. The same text must also be present when it was NOT hidden, or the
 * spec would pass on an empty payload.
 */
const GAME_ID = '11111111-1111-4111-8111-111111111111';
const NOW = Date.UTC(2026, 11, 15, 10, 0, 0);
const HIDDEN_NAME = 'Offensive Pseudo';
const HIDDEN_TEXT = 'rude typed words';

class SilentEvents extends CanaquizEvents {
  publish(): void {}
}
class FixedClock extends CanaquizClock {
  now(): number {
    return NOW;
  }
}

interface Scene {
  status: 'lobby' | 'question' | 'reveal' | 'ranking' | 'finished';
  hideName: boolean;
  hideText: boolean;
  removeBob?: boolean;
}

function build(scene: Scene) {
  const typedQuestion = {
    kind: 'typed_answer',
    prompt: 'capital?',
    points: 1000,
    timeLimitSec: 20,
    config: { accepted: ['paris'] },
  };
  const open = scene.status !== 'lobby';
  const game = {
    id: GAME_ID,
    hostId: 'host',
    code: '123456',
    mode: 'projector_phones',
    guestsAllowed: true,
    pseudonyms: true,
    joinsClosed: false,
    status: scene.status,
    currentIndex: open ? 0 : -1,
    questions: [typedQuestion],
    questionOpenedAt: open ? new Date(NOW - 2000) : null,
    questionClosesAt: open ? new Date(NOW + 18000) : null,
  } as unknown as QuizGame;
  const joinedAt = new Date(NOW);
  const base = { gameId: GAME_ID, joinedAt, removedAt: null, nameHiddenAt: null, streak: 0 };
  const alice = { ...base, id: 'p-alice', userId: 'alice', pseudonym: 'Alice', points: 900 };
  const bob = {
    ...base,
    id: 'p-bob',
    userId: 'bob',
    pseudonym: HIDDEN_NAME,
    points: 400,
    nameHiddenAt: scene.hideName ? new Date(NOW) : null,
    removedAt: scene.removeBob ? new Date(NOW) : null,
  };
  const carol = { ...base, id: 'p-carol', userId: 'carol', pseudonym: 'Carol', points: 0 };
  const players = [alice, bob, carol];
  const answerOf = (playerId: string, text: string, hidden: boolean) => ({
    gameId: GAME_ID,
    questionIndex: 0,
    playerId,
    answer: { text },
    correct: text === 'paris',
    points: text === 'paris' ? 900 : 0,
    elapsedMs: 2000,
    textHiddenAt: hidden ? new Date(NOW) : null,
  });
  const answers = [
    answerOf('p-alice', 'paris', false),
    answerOf('p-bob', HIDDEN_TEXT, scene.hideText),
    answerOf('p-carol', HIDDEN_TEXT, scene.hideText),
  ];
  const repos = new Map<unknown, unknown>([
    [QuizGame, { findOne: async () => game }],
    [
      QuizPlayer,
      {
        find: async () => players,
        findOne: async ({ where }: { where: { userId?: string; id?: string } }) =>
          players.find((p) => p.userId === where.userId || p.id === where.id) ?? null,
      },
    ],
    [QuizAnswer, { find: async () => answers }],
  ]);
  const manager = { getRepository: (e: unknown) => repos.get(e) };
  const dataSource = { manager, transaction: async (run: (m: unknown) => unknown) => run(manager) };
  const service = new CanaquizGameService(
    {} as never,
    {} as never,
    { findOne: async () => game } as never,
    dataSource as never,
    {} as never,
    new FixedClock(),
    new SilentEvents(),
    { charactersOf: async () => new Map(), displayNameOf: async () => 'x' } as never
  );
  return service;
}

const STATES = ['lobby', 'question', 'reveal', 'ranking', 'finished'] as const;
const VIEWERS = ['host', 'alice', 'carol'] as const;

describe('hidden text never reaches another client', () => {
  it.each(STATES)(
    'a visible pseudonym and typed text ARE in the %s state (the control)',
    async (status) => {
      const service = build({ status, hideName: false, hideText: false });
      const seen: string[] = [];
      for (const who of VIEWERS) seen.push(JSON.stringify(await service.stateFor(GAME_ID, who)));
      const all = seen.join('\n');
      if (status === 'lobby') expect(all).toContain(HIDDEN_NAME);
      if (status === 'reveal') expect(all).toContain(HIDDEN_TEXT);
      if (status === 'ranking' || status === 'finished') expect(all).toContain(HIDDEN_NAME);
    }
  );

  it.each(STATES)(
    'a hidden pseudonym is in no %s state of the host or of another player',
    async (status) => {
      const service = build({ status, hideName: true, hideText: true });
      for (const who of VIEWERS) {
        const body = JSON.stringify(await service.stateFor(GAME_ID, who));
        expect(body).not.toContain(HIDDEN_NAME);
        expect(body).not.toContain(HIDDEN_TEXT);
      }
    }
  );

  it('marks a masked name so the host can show it again, and counts the hidden texts', async () => {
    const lobby = await build({ status: 'lobby', hideName: true, hideText: false }).stateFor(
      GAME_ID,
      'host'
    );
    expect(lobby.lobbyPlayers).toContainEqual({ playerId: 'p-bob', name: '', nameHidden: true });
    const reveal = await build({ status: 'reveal', hideName: false, hideText: true }).stateFor(
      GAME_ID,
      'host'
    );
    expect(reveal.reveal?.typed).toEqual([{ text: 'paris', count: 1, correct: true }]);
    expect(reveal.reveal?.typedHidden).toBe(2);
  });

  it('shows the hidden player their own name, and nobody else', async () => {
    const own = await build({ status: 'ranking', hideName: true, hideText: false }).stateFor(
      GAME_ID,
      'bob'
    );
    expect(own.me?.name).toBe(HIDDEN_NAME);
    expect(JSON.stringify(own.ranking)).not.toContain(HIDDEN_NAME);
  });

  it('counts the answers and the people of a removed player nowhere', async () => {
    const reveal = await build({
      status: 'reveal',
      hideName: false,
      hideText: false,
      removeBob: true,
    }).stateFor(GAME_ID, 'host');
    expect(reveal.reveal?.answered).toBe(2);
    expect(JSON.stringify(reveal)).not.toContain(HIDDEN_NAME);
  });

  it.each(['question', 'reveal', 'ranking', 'finished'] as const)(
    'a player removed mid-game reads only that they were removed, in the %s state',
    async (status) => {
      const state = await build({
        status,
        hideName: false,
        hideText: false,
        removeBob: true,
      }).stateFor(GAME_ID, 'bob');
      expect(state.me?.removed).toBe(true);
      expect(state.question).toBeNull();
      expect(state.reveal).toBeNull();
      expect(state.ranking).toBeNull();
      expect(state.playerCount).toBeNull();
      expect(state.index).toBe(-1);
      const body = JSON.stringify(state);
      expect(body).not.toContain('capital?');
      expect(body).not.toContain('Alice');
    }
  );
});
