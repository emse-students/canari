import { afterAll, describe, expect, test } from 'bun:test';
import { runStep } from './load.mjs';

/**
 * One step against a fake server on this machine. It records what the run does in what order: the
 * numbers of a load run are only the server's if each guest already holds its connection when it
 * answers, and if the socket opens are not a burst this machine loses.
 */
const PLAYERS = 12;
const seen = {
  reading: 0,
  readingAtOnce: 0,
  readsBeforeFirstAnswer: -1,
  upgrading: 0,
  upgradingAtOnce: 0,
};
let reads = 0;
let joined = 0;
const sockets = [];

const server = Bun.serve({
  port: 0,
  async fetch(req, srv) {
    const { pathname } = new URL(req.url);
    if (pathname === '/api/ws') {
      seen.upgradingAtOnce = Math.max(seen.upgradingAtOnce, ++seen.upgrading);
      await Bun.sleep(20);
      seen.upgrading--;
      return srv.upgrade(req) ? undefined : new Response('no', { status: 400 });
    }
    if (pathname.endsWith('/join')) return Response.json({ token: `t${joined++}` });
    if (pathname.endsWith('/state')) {
      seen.readingAtOnce = Math.max(seen.readingAtOnce, ++seen.reading);
      await Bun.sleep(20);
      seen.reading--;
      reads++;
      return Response.json({});
    }
    if (pathname.endsWith('/answer')) {
      if (seen.readsBeforeFirstAnswer < 0) seen.readsBeforeFirstAnswer = reads;
      return Response.json({ accepted: true });
    }
    if (pathname.endsWith('/games')) return Response.json({ gameId: 'g1', code: '123456' });
    if (pathname.endsWith('/start')) {
      const now = new Date().toISOString();
      return Response.json({ openedAt: now, serverNow: now, question: { kind: 'true_false' } });
    }
    if (pathname.endsWith('/next')) {
      const frame = { type: 'canaquiz.game', data: { gameId: 'g1', event: 'question.revealed' } };
      for (const ws of sockets) ws.send(JSON.stringify(frame));
    }
    return Response.json({});
  },
  websocket: {
    open: (ws) => sockets.push(ws),
    message: () => undefined,
  },
});

afterAll(() => server.stop(true));

describe('one load step', () => {
  test('connects every guest before it answers, and opens few sockets at once', async () => {
    const step = await runStep(
      { base: `http://127.0.0.1:${server.port}`, token: 'host', quiz: 'q', joinPerMinute: 0 },
      PLAYERS
    );
    // Every guest had read its state, all at the same instant, before any answer left.
    expect(seen.readsBeforeFirstAnswer).toBe(PLAYERS);
    expect(seen.readingAtOnce).toBe(PLAYERS);
    expect(step.connect.n).toBe(PLAYERS);
    expect(step.answers.n).toBe(PLAYERS);
    expect(seen.upgradingAtOnce).toBeLessThanOrEqual(5);
    expect(step.socketsOpened).toBe(PLAYERS);
    expect(step.nextMs).toBeGreaterThan(0);
  }, 30_000);
});
