import { GuestJoinBounds } from './canaquiz-guest-bounds';
import {
  CANAQUIZ_GUEST_JOINS_PER_ADDRESS_PER_GAME,
  CANAQUIZ_GUEST_JOINS_PER_ADDRESS_PER_MINUTE,
  CANAQUIZ_GUEST_JOINS_PER_GAME,
  CANAQUIZ_STALE_GAME_MS,
} from './canaquiz-game.constants';

const G1 = '11111111-1111-1111-1111-111111111111';
const G2 = '22222222-2222-2222-2222-222222222222';
const limited = expect.objectContaining({
  status: 429,
  response: expect.objectContaining({ code: 'CANAQUIZ_GUEST_JOIN_LIMITED' }),
});

describe('GuestJoinBounds', () => {
  let t = 0;
  const build = (limits = { perAddressPerMinute: 3, perAddressPerGame: 5, perGame: 4 }) =>
    new GuestJoinBounds(() => t, limits);
  beforeEach(() => {
    t = 1_000_000;
  });

  it('refuses a fourth join from one address inside a minute, and frees it when the minute passes', () => {
    const bounds = build();
    for (let i = 0; i < 3; i++) bounds.admit('a', G1, 0);
    expect(() => bounds.admit('a', G1, 0)).toThrow(limited);
    bounds.admit('b', G1, 0);
    t += 60_001;
    bounds.admit('a', G1, 0);
  });

  it('refuses an address past its share of ONE game, and another game is unaffected', () => {
    const bounds = build({ perAddressPerMinute: 100, perAddressPerGame: 2, perGame: 100 });
    bounds.admit('a', G1, 0);
    bounds.admit('a', G1, 0);
    expect(() => bounds.admit('a', G1, 0)).toThrow(limited);
    bounds.admit('a', G2, 0);
    bounds.admit('b', G1, 0);
  });

  it('refuses any join once the game holds its abuse ceiling of guests', () => {
    const bounds = build();
    bounds.admit('a', G1, 3);
    expect(() => bounds.admit('b', G1, 4)).toThrow(limited);
  });

  it('a refused join counts for nothing', () => {
    const bounds = build({ perAddressPerMinute: 1, perAddressPerGame: 1, perGame: 1 });
    expect(() => bounds.admit('a', G1, 1)).toThrow(limited);
    bounds.admit('a', G1, 0);
  });

  it('gives the counted unit back when the save fails', () => {
    const bounds = build({ perAddressPerMinute: 1, perAddressPerGame: 1, perGame: 100 });
    bounds.admit('a', G1, 0);
    bounds.release('a', G1);
    bounds.admit('a', G1, 0);
    expect(() => bounds.admit('a', G1, 1)).toThrow(limited);
  });

  /** The race: every join reads the SAME count, then saves. Serialized, the bound holds. */
  it('serializes the joins of one game so concurrent joins cannot overshoot its ceiling', async () => {
    const bounds = build({ perAddressPerMinute: 100, perAddressPerGame: 100, perGame: 3 });
    let saved = 0;
    const join = (visitor: string) =>
      bounds.serialized(G1, async () => {
        const seen = saved;
        await new Promise((resolve) => setImmediate(resolve));
        bounds.admit(visitor, G1, seen);
        saved += 1;
      });
    const results = await Promise.allSettled(['a', 'b', 'c', 'd', 'e'].map(join));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(saved).toBe(3);
    expect(bounds.size()).toBeGreaterThan(0);
  });

  it('keeps a failed join from blocking the next one in its game', async () => {
    const bounds = build();
    await expect(
      bounds.serialized(G1, () => Promise.reject(new Error('save failed')))
    ).rejects.toThrow('save failed');
    await expect(bounds.serialized(G1, async () => 'ok')).resolves.toBe('ok');
  });

  it('forgets a stale game and an idle address, so memory stays bounded', () => {
    const bounds = build();
    bounds.admit('a', G1, 0);
    expect(bounds.size()).toBe(2);
    t += CANAQUIZ_STALE_GAME_MS + 1;
    bounds.admit('b', G2, 0);
    expect(bounds.size()).toBe(2);
  });

  it('keeps its shipped numbers an abuse bound: each above a room, and below the gateway pool', () => {
    expect(CANAQUIZ_GUEST_JOINS_PER_ADDRESS_PER_MINUTE).toBeGreaterThanOrEqual(100);
    expect(CANAQUIZ_GUEST_JOINS_PER_ADDRESS_PER_GAME).toBeGreaterThanOrEqual(300);
    expect(CANAQUIZ_GUEST_JOINS_PER_GAME).toBeLessThan(2_000);
    expect(CANAQUIZ_GUEST_JOINS_PER_GAME).toBeGreaterThanOrEqual(1_000);
  });
});
