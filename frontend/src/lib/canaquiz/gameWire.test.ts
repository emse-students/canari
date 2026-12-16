import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '' }));
vi.mock('$lib/utils/Log', () => ({
  Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() },
}));

import { apiFetch } from '$lib/utils/apiFetch';
import { createGame, guestClient, joinGame, joinGameAsGuest, memberClient } from './gameApi';
import { parseGameState } from './gameWire';
import { podiumHeadline, standingLine } from './gameView';

const WIRE = JSON.parse(
  readFileSync(join(process.cwd(), '..', 'libs', 'contracts', 'canaquiz-game-wire.json'), 'utf8')
) as Record<string, unknown>;

const base = { gameId: 'g', status: 'question', playerCount: null };

describe('parseGameState', () => {
  it('turns ISO instants into epoch milliseconds', () => {
    const s = parseGameState({
      ...base,
      serverNow: '2026-12-15T10:00:00.000Z',
      openedAt: '2026-12-15T10:00:03.000Z',
      closesAt: '2026-12-15T10:00:13.000Z',
    });
    expect(s.serverNow).toBe(Date.parse('2026-12-15T10:00:00.000Z'));
    expect(s.openedAt! - s.serverNow).toBe(3000);
    expect(s.closesAt! - s.openedAt!).toBe(10000);
  });

  it('keeps a missing instant null and drops a null count', () => {
    const s = parseGameState({ ...base, serverNow: 5, openedAt: null, closesAt: null });
    expect(s.openedAt).toBeNull();
    expect(s.closesAt).toBeNull();
    expect('playerCount' in s).toBe(false);
  });

  it('refuses a state without a clock', () => {
    expect(() => parseGameState({ ...base, serverNow: 'nope' })).toThrow();
  });
});

describe('the live-game wire contract (libs/contracts/canaquiz-game-wire.json)', () => {
  it('createGame hands back exactly what the server answers, no state parsing', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify(WIRE.created)));
    const game = await createGame('quiz-1', {
      mode: 'phones',
      guestsAllowed: false,
      pseudonyms: false,
    });
    expect(game).toEqual(WIRE.created);
  });

  it('the join routes answer what the client reads', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify(WIRE.joined)));
    expect(await joinGame('123456')).toEqual(WIRE.joined);
  });

  it('the guest join answers what the client reads, token included', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(WIRE.guestJoined)))
    );
    try {
      expect(await joinGameAsGuest('123456', 'Zed')).toEqual(WIRE.guestJoined);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the answer ack is accepted by the member client and the guest client', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify(WIRE.answered)));
    await expect(memberClient.answer('g', 0, { choices: [0] })).resolves.toBeUndefined();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(WIRE.answered)))
    );
    try {
      await expect(guestClient('tok').answer('g', 0, { choices: [0] })).resolves.toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    'stateHostLobby',
    'statePlayerLobby',
    'stateHostQuestion',
    'statePlayerReveal',
    'statePlayerRanking',
    'stateHostRanking',
    'stateHostPodium',
  ])('%s parses into a state the screens read', (name) => {
    const raw = WIRE[name] as Record<string, unknown>;
    const s = parseGameState(raw);
    expect(s.serverNow).toBe(Date.parse(raw.serverNow as string));
    expect(s.gameId).toBe(raw.gameId);
    expect(s.status).toBe(raw.status);
    // The one deliberate difference: a null count is absent (see parseGameState).
    const expected = Object.keys(raw).filter(
      (k) => k !== 'playerCount' || raw.playerCount !== null
    );
    expect(Object.keys(s).sort()).toEqual(expected.sort());
  });

  it('the phase blocks reach the screens untouched', () => {
    const q = parseGameState(WIRE.stateHostQuestion);
    expect(q.question?.choices).toEqual(['a', 'b']);
    expect(q.answeredCount).toBe(1);
    expect(q.closesAt! - q.openedAt!).toBe(20000);
    const r = parseGameState(WIRE.statePlayerReveal);
    expect(r.reveal?.correct).toEqual([0]);
    expect(r.me?.result?.gained).toBe(900);
    const k = parseGameState(WIRE.statePlayerRanking);
    expect(k.ranking?.top[0].rank).toBe(1);
    // Alice 900 vs Bob 250: `leadOver.points` is the LEAD (650), never Bob's total, and the phone
    // reads it as sent (a client that subtracted again said 250 here).
    expect(k.ranking?.me?.points).toBe(900);
    expect(k.ranking?.me?.leadOver?.points).toBe(650);
    expect(standingLine(k.ranking?.me ?? null)).toMatchObject({ kind: 'leader', points: 650 });
    expect(podiumHeadline(k.ranking?.me ?? null)).toBe('win');
    // The host's "+N" beside each row is `gain`: a non-zero one must survive the parse (it read +0).
    for (const name of ['statePlayerRanking', 'stateHostRanking']) {
      expect(parseGameState(WIRE[name]).ranking?.top[0].gain).toBe(900);
    }
    // The host's screens read `ranking.top`: a lone scoring guest must reach them (they were empty).
    for (const name of ['stateHostRanking', 'stateHostPodium']) {
      const h = parseGameState(WIRE[name]);
      expect(h.ranking?.top.map((r) => [r.name, r.points])).toEqual([['Alice', 900]]);
    }
  });

  it('the state route is read through the member client', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify(WIRE.stateHostLobby)));
    const s = await memberClient.state('g');
    expect(s.code).toBe((WIRE.stateHostLobby as { code: string }).code);
  });
});
