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

  it('takes the locked path once the timer ran out', async () => {
    const { service, transaction } = serviceWith({
      id: 'g',
      status: 'question',
      questionClosesAt: new Date(NOW - 1),
    });
    await service.settle('g');
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});
