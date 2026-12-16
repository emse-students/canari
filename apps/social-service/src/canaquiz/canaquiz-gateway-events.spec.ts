import { CANAQUIZ_GAME_FRAME, GatewayCanaquizEvents, frameOf } from './canaquiz-gateway-events';

describe('CanaQuiz gateway events', () => {
  const GAME = '11111111-1111-1111-1111-111111111111';
  const build = (players: { id: string; userId: string | null }[] | null) => {
    const ds = {
      query: jest.fn(async (sql: string) => {
        if (players === null) return [];
        return sql.includes('quiz_games') ? [{ hostId: 'host' }] : players;
      }),
    };
    const redis = { publishChannelEvent: jest.fn().mockResolvedValue(undefined) };
    return { events: new GatewayCanaquizEvents(ds as never, redis as never), redis, ds };
  };

  it('builds a frame that names the game and the step and nothing else', () => {
    expect(
      frameOf({
        type: 'question.revealed',
        gameId: GAME,
        index: 2,
        results: [{ playerId: 'p', correct: true, gained: 900, streak: 3 }],
      })
    ).toEqual({ gameId: GAME, event: 'question.revealed', index: 2 });
    expect(frameOf({ type: 'game.finished', gameId: GAME, podium: [] })).toEqual({
      gameId: GAME,
      event: 'game.finished',
    });
  });

  it('addresses the host, every member by user id and every guest by its pass subject', async () => {
    const { events, redis } = build([
      { id: 'p1', userId: 'alice' },
      { id: 'p2', userId: null },
    ]);
    await events.fanOut({
      type: 'question.opened',
      gameId: GAME,
      index: 0,
      openedAt: new Date(),
      closesAt: null,
    });
    expect(redis.publishChannelEvent).toHaveBeenCalledWith(
      CANAQUIZ_GAME_FRAME,
      { gameId: GAME, event: 'question.opened', index: 0 },
      ['host', 'alice', 'qg:p2']
    );
  });

  it('tells a removal to the host and every player, the removed one included (its row stays)', async () => {
    const { events, redis } = build([
      { id: 'p1', userId: 'alice' },
      { id: 'p2', userId: null },
    ]);
    await events.fanOut({ type: 'player.removed', gameId: GAME, playerId: 'p1' });
    expect(redis.publishChannelEvent).toHaveBeenCalledWith(
      CANAQUIZ_GAME_FRAME,
      { gameId: GAME, event: 'player.removed' },
      ['host', 'alice', 'qg:p2']
    );
  });

  it('tells a join to the host alone: the room never learns who else is in', async () => {
    const { events, redis, ds } = build([{ id: 'p1', userId: 'alice' }]);
    await events.fanOut({ type: 'player.joined', gameId: GAME, playerId: 'p1', name: 'Alice' });
    expect(redis.publishChannelEvent).toHaveBeenCalledWith(
      CANAQUIZ_GAME_FRAME,
      { gameId: GAME, event: 'player.joined' },
      ['host']
    );
    expect(ds.query).toHaveBeenCalledTimes(1); // the players are not even read
  });

  it('tells a received answer to the host alone, with no name and no answer in the frame', async () => {
    const { events, redis, ds } = build([{ id: 'p1', userId: 'alice' }]);
    await events.fanOut({ type: 'answer.received', gameId: GAME });
    expect(redis.publishChannelEvent).toHaveBeenCalledWith(
      CANAQUIZ_GAME_FRAME,
      { gameId: GAME, event: 'answer.received' },
      ['host']
    );
    expect(ds.query).toHaveBeenCalledTimes(1);
  });

  it('reads the host once per game, not once per answer (200 players = 200 answers per question)', async () => {
    const { events, redis, ds } = build([]);
    for (let i = 0; i < 5; i += 1) await events.fanOut({ type: 'answer.received', gameId: GAME });
    expect(ds.query).toHaveBeenCalledTimes(1);
    expect(redis.publishChannelEvent).toHaveBeenCalledTimes(5);
  });

  it('sends nothing for a game that is gone, and logs a failed publish instead of throwing', async () => {
    const gone = build(null);
    await gone.events.fanOut({ type: 'game.finished', gameId: GAME, podium: [] });
    expect(gone.redis.publishChannelEvent).not.toHaveBeenCalled();

    const broken = build([]);
    broken.redis.publishChannelEvent.mockRejectedValue(new Error('redis down'));
    const logged = jest.spyOn(
      (broken.events as unknown as { logger: { error: () => void } }).logger,
      'error'
    );
    broken.events.publish({ type: 'game.finished', gameId: GAME, podium: [] });
    await new Promise((resolve) => setImmediate(resolve));
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('fan-out of game.finished'));
  });
});
