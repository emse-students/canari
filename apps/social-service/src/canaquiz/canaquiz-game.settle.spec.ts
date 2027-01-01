/**
 * `settle` is called by EVERY answer and EVERY state read. It must not take the game row's write
 * lock (a transaction) while the question is still open, or a room's simultaneous answers queue up
 * behind one another (dev load run, 2026-12-31). No database: the repository and the data source are
 * stubs, and the spec counts the transactions opened.
 */
import { CanaquizGameService } from './canaquiz-game.service';
import { CanaquizClock, CanaquizEvents } from './canaquiz-events';

class FixedClock extends CanaquizClock {
  now(): number {
    return Date.UTC(2026, 0, 1, 12, 0, 0);
  }
}

function serviceWith(game: Record<string, unknown> | null) {
  const transaction = jest.fn().mockResolvedValue(undefined);
  const gameRepo = { findOne: jest.fn().mockResolvedValue(game) };
  const stub = {} as never;
  const service = new CanaquizGameService(
    stub,
    stub,
    gameRepo as never,
    { transaction } as never,
    stub,
    new FixedClock(),
    { publish: jest.fn() } as unknown as CanaquizEvents,
    stub
  );
  return { service, transaction };
}

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

describe('CanaquizGameService.settle lock discipline', () => {
  it('opens no transaction while the question is still open', async () => {
    const { service, transaction } = serviceWith({
      id: 'g',
      status: 'question',
      questionClosesAt: new Date(NOW + 5000),
    });
    await service.settle('g');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('opens no transaction for a game that is not in a question, or is gone', async () => {
    const lobby = serviceWith({ id: 'g', status: 'lobby', questionClosesAt: null });
    await lobby.service.settle('g');
    expect(lobby.transaction).not.toHaveBeenCalled();
    const gone = serviceWith(null);
    await gone.service.settle('g');
    expect(gone.transaction).not.toHaveBeenCalled();
  });

  it('enters the locked transaction once the timer ran out (the unlocked peek lets it through)', async () => {
    const { service, transaction } = serviceWith({
      id: 'g',
      status: 'question',
      questionClosesAt: new Date(NOW - 1),
    });
    await service.settle('g');
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  /** A service whose transaction RUNS its callback against a stubbed manager holding `locked`. */
  function withLockedRow(peeked: Record<string, unknown>, locked: Record<string, unknown> | null) {
    const save = jest.fn().mockResolvedValue(undefined);
    const lockedFind = jest.fn().mockResolvedValue(locked);
    const manager = {
      getRepository: () => ({ findOne: lockedFind, save }),
      query: jest.fn().mockResolvedValue([]),
    };
    const transaction = jest.fn(async (cb: (m: unknown) => Promise<void>) => cb(manager));
    const gameRepo = { findOne: jest.fn().mockResolvedValue(peeked) };
    const stub = {} as never;
    const service = new CanaquizGameService(
      stub,
      stub,
      gameRepo as never,
      { transaction } as never,
      stub,
      new FixedClock(),
      { publish: jest.fn() } as unknown as CanaquizEvents,
      stub
    );
    const close = jest
      .spyOn(service as unknown as { closeQuestion: () => Promise<void> }, 'closeQuestion')
      .mockResolvedValue(undefined);
    return { service, close, save, lockedFind };
  }

  const expired = {
    id: 'g',
    status: 'question',
    questionClosesAt: new Date(NOW - 1),
    currentIndex: 0,
    questions: [{ kind: 'multiple_choice' }],
  };

  it('a second settler finds the question already closed under the lock and closes nothing', async () => {
    const { service, close, save, lockedFind } = withLockedRow(expired, {
      ...expired,
      status: 'reveal',
    });
    await service.settle('g');
    expect(lockedFind).toHaveBeenCalledWith(
      expect.objectContaining({ lock: { mode: 'pessimistic_write' } })
    );
    expect(close).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('closes the question exactly once when it is still open past the deadline under the lock', async () => {
    const { service, close, save } = withLockedRow(expired, { ...expired });
    await service.settle('g');
    expect(close).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
