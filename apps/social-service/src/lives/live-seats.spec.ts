/**
 * The host's viewer cap (WP-L4, docs/wiki/services/lives-viewers.md "The viewer cap").
 *
 * Two halves. The service's TYPING runs everywhere, over a fake Redis: a full host is 503
 * `LIVE_FULL` with the cap, a Redis that does not answer is 503 `LIVE_SEATS_UNAVAILABLE` - never the
 * same code, because "live complet" on a Redis outage would be a lie the client cannot detect.
 *
 * The script's ATOMICITY needs a real Redis, so that half is GATED ON `SOCIAL_IT_REDIS_URL`, like the
 * PostgreSQL integration files:
 *
 *   docker run -d --rm -p 56379:6379 redis:8.10-alpine
 *   SOCIAL_IT_REDIS_URL=redis://localhost:56379 bun run test -- live-seats
 *
 * Each run uses its own key, so it never touches a seat set anything else reads. An expired seat is
 * WRITTEN with an old score rather than waited for: no wall clock is asserted.
 */
import { HttpStatus } from '@nestjs/common';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import Redis from 'ioredis';
import { RedisService } from '../common/redis';
import {
  LIVE_ARRIVALS_LOG_MAX,
  LIVE_ARRIVALS_PAGE,
  LIVE_ARRIVALS_TTL_MS,
  LIVE_SEAT_LEASE_MS,
  LIVE_VIEWER_CAP,
} from './live.constants';
import {
  COUNT_LIVE_SEATS_LUA,
  COUNT_LIVE_SEATS_PURGE_LUA,
  COUNT_MANY_LIVE_SEATS_LUA,
  BAR_VIEWER_LUA,
  CLOSE_LIVE_LUA,
  FORGET_ARRIVALS_LUA,
  FORGET_LIVE_LUA,
  GATE_SEAT_LUA,
  LIVE_BARRED_KEY,
  LIVE_CLOSED_KEY,
  LIVE_OPEN_KEY,
  LIVE_SEATS_KEY,
  LiveSeatRefused,
  liveSeatsKey,
  LiveSeats,
  OPEN_LIVE_LUA,
  NOTE_ARRIVAL_LUA,
  READ_ARRIVALS_LUA,
  arrivalKeys,
  RELEASE_SEAT_LUA,
  STAMP_VERIFIED_LUA,
  TAKE_SEAT_LUA,
  WITHHELD_SUFFIX,
  liveVerifiedKey,
  seatMember,
} from './live-seats';

const LIVE = '11111111-1111-4111-8111-111111111111';

async function refusal(p: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await p;
  } catch (e) {
    const err = e as { getStatus: () => number; getResponse: () => unknown };
    return { status: err.getStatus(), body: err.getResponse() };
  }
  throw new Error('expected a refusal, got an answer');
}

function seatsAnswering(reply: () => Promise<unknown>) {
  const calls: { script: string; keys: readonly string[]; args: readonly unknown[] }[] = [];
  const redis = {
    evalScript: async (script: string, keys: readonly string[], args: readonly unknown[]) => {
      calls.push({ script, keys, args });
      return reply();
    },
  } as unknown as RedisService;
  return { seats: new LiveSeats(redis), calls };
}

describe('the viewer cap, as the service types it', () => {
  it('is sized on the uplink: floor(90 Mb/s x 0.8 / 3 Mb/s) = 24 seats, a 30 s lease', () => {
    expect(LIVE_VIEWER_CAP).toBe(24);
    expect(LIVE_SEAT_LEASE_MS).toBe(30_000);
  });

  it('asks ONE script for the take, with the member, the cap, the lease and the live prefix', async () => {
    const { seats, calls } = seatsAnswering(async () => [1, 3, 2]);
    // The take answers the live's own count, not the host's (3 seated, 2 of them on this live).
    await expect(seats.take(LIVE, 'bob')).resolves.toBe(2);
    expect(calls).toEqual([
      {
        script: TAKE_SEAT_LUA,
        keys: [LIVE_SEATS_KEY, LIVE_OPEN_KEY, LIVE_BARRED_KEY, liveSeatsKey(LIVE)],
        args: [seatMember(LIVE, 'bob'), LIVE_VIEWER_CAP, LIVE_SEAT_LEASE_MS, LIVE],
      },
    ]);
  });

  it("reads the broadcaster's count with ONE read-only script, a number and nothing else", async () => {
    const { seats, calls } = seatsAnswering(async () => 4);
    await expect(seats.watching(LIVE.toUpperCase())).resolves.toBe(4);
    expect(calls).toEqual([
      {
        script: COUNT_LIVE_SEATS_LUA,
        keys: [liveSeatsKey(LIVE)],
        args: [LIVE_SEAT_LEASE_MS],
      },
    ]);
  });

  it('answers no count, never a wrong one, when Redis fails or answers nonsense', async () => {
    {
      for (const reply of [
        async () => {
          throw new Error('ECONNREFUSED');
        },
        async () => 'OK',
        async () => -1,
        async () => [1, 2],
      ]) {
        const { seats } = seatsAnswering(reply);
        await expect(seats.watching(LIVE)).resolves.toBeNull();
      }
    }
    // Each failure accuses, once: a refused count is never silent.
    takeLogged(
      'error',
      `[LIVE_SEAT] ${LIVE}: the viewer count did not answer: Error: ECONNREFUSED`
    );
    takeLogged('error', `[LIVE_SEAT] ${LIVE}: the viewer count: unreadable reply "OK"`);
    takeLogged('error', `[LIVE_SEAT] ${LIVE}: the viewer count: unreadable reply -1`);
    takeLogged('error', `[LIVE_SEAT] ${LIVE}: the viewer count: unreadable reply [1,2]`);
  });

  it("reads the purge's count with the script that also looks in the host's set", async () => {
    const { seats, calls } = seatsAnswering(async () => 2);
    await expect(seats.watching(LIVE, 'purge')).resolves.toBe(2);
    expect(calls).toEqual([
      {
        script: COUNT_LIVE_SEATS_PURGE_LUA,
        keys: [liveSeatsKey(LIVE), LIVE_SEATS_KEY],
        args: [LIVE_SEAT_LEASE_MS, `${LIVE}:`],
      },
    ]);
  });

  it("reads the feed card's counts of several lives with ONE script, in the order asked", async () => {
    const OTHER = '22222222-2222-4222-8222-222222222222';
    const { seats, calls } = seatsAnswering(async () => [3, 0]);
    const counts = await seats.watchingMany([LIVE, OTHER]);
    expect([...counts!.entries()]).toEqual([
      [LIVE, 3],
      [OTHER, 0],
    ]);
    expect(calls).toEqual([
      {
        script: COUNT_MANY_LIVE_SEATS_LUA,
        keys: [liveSeatsKey(LIVE), liveSeatsKey(OTHER)],
        args: [LIVE_SEAT_LEASE_MS],
      },
    ]);
    // An empty list asks nothing.
    const quiet = seatsAnswering(async () => []);
    expect((await quiet.seats.watchingMany([]))?.size).toBe(0);
    expect(quiet.calls).toHaveLength(0);
  });

  it('answers no counts for the list, never wrong ones, when Redis fails or answers nonsense', async () => {
    {
      for (const reply of [
        async () => {
          throw new Error('ECONNREFUSED');
        },
        async () => 'OK',
        async () => [1],
        async () => [1, -1],
      ]) {
        const { seats } = seatsAnswering(reply);
        await expect(
          seats.watchingMany([LIVE, '22222222-2222-4222-8222-222222222222'])
        ).resolves.toBeNull();
      }
    }
    takeLogged(
      'error',
      '[LIVE_SEAT] the counts of 2 live(s) (list) did not answer: Error: ECONNREFUSED'
    );
    takeLogged('error', '[LIVE_SEAT] list counts: unreadable reply "OK"');
    takeLogged('error', '[LIVE_SEAT] list counts: unreadable reply [1]');
    takeLogged('error', '[LIVE_SEAT] list counts: unreadable reply [1,-1]');
  });

  it('keys a seat by the live id lower-cased, so a leave spelled in upper case frees the take', () => {
    expect(seatMember('ABCDEF00-0000-4000-8000-000000000000', 'bob')).toBe(
      'abcdef00-0000-4000-8000-000000000000:bob'
    );
  });

  it('closes an ended live with ONE script, its seats given back only when asked', async () => {
    const keys = [
      LIVE_SEATS_KEY,
      LIVE_OPEN_KEY,
      LIVE_BARRED_KEY,
      LIVE_CLOSED_KEY,
      liveSeatsKey(LIVE),
    ];
    const { seats, calls } = seatsAnswering(async () => 2);
    await expect(seats.close(LIVE.toUpperCase(), true)).resolves.toBe(2);
    await seats.close(LIVE, false);
    expect(calls).toEqual([
      { script: CLOSE_LIVE_LUA, keys, args: [LIVE, `${LIVE}:`, '1'] },
      { script: CLOSE_LIVE_LUA, keys, args: [LIVE, `${LIVE}:`, '0'] },
    ]);
  });

  it('opens a live with its removed viewers as members, and says when the script refused', async () => {
    const opened = seatsAnswering(async () => 1);
    await expect(opened.seats.open(LIVE, ['bob'])).resolves.toBe(true);
    expect(opened.calls).toEqual([
      {
        script: OPEN_LIVE_LUA,
        keys: [LIVE_OPEN_KEY, LIVE_BARRED_KEY, LIVE_CLOSED_KEY],
        args: [LIVE, seatMember(LIVE, 'bob')],
      },
    ]);
    const closed = seatsAnswering(async () => 0);
    await expect(closed.seats.open(LIVE, [])).resolves.toBe(false);
  });

  it('bars a viewer and forgets a purged live with one script each', async () => {
    const { seats, calls } = seatsAnswering(async () => 1);
    await seats.bar(LIVE, 'bob');
    await seats.forget(LIVE);
    expect(calls).toEqual([
      {
        script: BAR_VIEWER_LUA,
        keys: [LIVE_SEATS_KEY, LIVE_BARRED_KEY, liveSeatsKey(LIVE)],
        args: [seatMember(LIVE, 'bob')],
      },
      {
        script: FORGET_LIVE_LUA,
        keys: [LIVE_OPEN_KEY, LIVE_BARRED_KEY, LIVE_CLOSED_KEY, liveSeatsKey(LIVE)],
        args: [LIVE, `${LIVE}:`],
      },
    ]);
  });

  it('types the two refusals of the script, never as "full" and never as an outage', async () => {
    for (const [reply, why] of [
      [[2], 'closed'],
      [[3], 'barred'],
    ] as const) {
      const { seats } = seatsAnswering(async () => reply);
      const refused = await seats.take(LIVE, 'bob').catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(LiveSeatRefused);
      expect((refused as LiveSeatRefused).why).toBe(why);
    }
  });

  it('notes an arrival with the live-keyed scripts, and reads it back typed', async () => {
    const noted = seatsAnswering(async () => 1);
    await expect(noted.seats.noteArrival(LIVE.toUpperCase(), 'bob')).resolves.toBe(true);
    expect(noted.calls).toEqual([
      {
        script: NOTE_ARRIVAL_LUA,
        keys: arrivalKeys(LIVE),
        args: ['bob', LIVE_ARRIVALS_TTL_MS, LIVE_ARRIVALS_LOG_MAX],
      },
    ]);
    const read = seatsAnswering(async () => [3, 'bob', '2', 'eve', '3']);
    await expect(read.seats.readArrivals(LIVE, 1)).resolves.toEqual({
      top: 3,
      rows: [
        { userId: 'bob', seq: 2 },
        { userId: 'eve', seq: 3 },
      ],
    });
    const [, counter, log] = arrivalKeys(LIVE);
    expect(read.calls[0]).toMatchObject({ keys: [counter, log], args: [1, LIVE_ARRIVALS_PAGE] });
    const first = seatsAnswering(async () => [3]);
    await first.seats.readArrivals(LIVE, null);
    expect(first.calls[0].args).toEqual([-1, LIVE_ARRIVALS_PAGE]);
  });

  it('refuses an arrivals reply it did not write, rather than guess', async () => {
    for (const reply of ['OK', [1, 'bob'], [Number.NaN, 'bob', '1']]) {
      const { seats } = seatsAnswering(async () => reply);
      await expect(seats.readArrivals(LIVE, 0)).rejects.toThrow('unreadable');
    }
  });

  it('answers the lease gate typed: a grant is the count and the chat flag, anything else is "run the full check"', async () => {
    const answer = (reply: unknown) =>
      new LiveSeats({ evalScript: async () => reply } as unknown as RedisService).gate(LIVE, 'v');
    await expect(answer([1, 3, 1])).resolves.toEqual({ watching: 3, chatWithheld: true });
    await expect(answer([1, 3, 0])).resolves.toEqual({ watching: 3, chatWithheld: false });
    await expect(answer([0])).resolves.toBeNull();
    // A reply this code did not write is never read as a grant - and is accused, not hidden.
    await expect(answer('OK')).resolves.toBeNull();
    takeLogged('error', `[LIVE_SEAT] ${LIVE}: lease gate unreadable reply "OK"`);
    await expect(answer([1, 0, 0])).resolves.toBeNull();
    takeLogged('error', `[LIVE_SEAT] ${LIVE}: lease gate unreadable reply [1,0,0]`);
    // A Redis that does not answer is the full check's to refuse (503), never an admission.
    const down = new LiveSeats({
      evalScript: async () => {
        throw new Error('ECONNREFUSED');
      },
    } as unknown as RedisService);
    await expect(down.gate(LIVE, 'v')).resolves.toBeNull();
    takeLogged('error', `[LIVE_SEAT] ${LIVE}: the lease gate did not answer: Error: ECONNREFUSED`);
    await expect(down.stampVerified(LIVE, 'v', false)).resolves.toBeUndefined();
    takeLogged(
      'error',
      `[LIVE_SEAT] ${LIVE}: the watch check stamp did not answer, the next poll runs the full check: Error: ECONNREFUSED`
    );
  });

  it('refuses a full host with 503 LIVE_FULL and the cap - the "live complet" screen', async () => {
    const { seats } = seatsAnswering(async () => [0, LIVE_VIEWER_CAP]);
    expect(await refusal(seats.take(LIVE, 'carol'))).toEqual({
      status: HttpStatus.SERVICE_UNAVAILABLE,
      body: { code: 'LIVE_FULL', viewerCap: LIVE_VIEWER_CAP },
    });
  });

  it('never calls a Redis failure or an unreadable reply "full"', async () => {
    {
      for (const reply of [
        async () => {
          throw new Error('ECONNREFUSED');
        },
        async () => 'OK',
        async () => [7, 1],
        // A grant with no count of its own (the reply of the script before the count existed).
        async () => [1, 3],
        async () => [1, 3, 0],
      ]) {
        const { seats } = seatsAnswering(reply);
        expect(await refusal(seats.take(LIVE, 'bob'))).toEqual({
          status: HttpStatus.SERVICE_UNAVAILABLE,
          body: { code: 'LIVE_SEATS_UNAVAILABLE' },
        });
      }
      const { seats } = seatsAnswering(async () => {
        throw new Error('ECONNREFUSED');
      });
      expect((await refusal(seats.release(LIVE, 'bob'))).body).toEqual({
        code: 'LIVE_SEATS_UNAVAILABLE',
      });
    }
    // Five refused takes and one refused release: six accusing lines, none a "full".
    const seat = `[LIVE_SEAT] ${LIVE}:`;
    takeLogged('error', `${seat} the seat count did not answer: Error: ECONNREFUSED`);
    takeLogged('error', `${seat} unreadable reply "OK"`);
    takeLogged('error', `${seat} unreadable reply [7,1]`);
    takeLogged('error', `${seat} unreadable reply [1,3]`);
    takeLogged('error', `${seat} unreadable reply [1,3,0]`);
    takeLogged('error', `${seat} the seat release did not answer: Error: ECONNREFUSED`);
  });
});

const URL = process.env.SOCIAL_IT_REDIS_URL;
const maybe = URL ? describe : describe.skip;

maybe('the seat script against a real Redis', () => {
  const key = `live:seats:it:${Math.random().toString(36).slice(2, 10)}`;
  let redis: Redis;
  const openKey = `${key}:open`;
  const barredKey = `${key}:barred`;
  const closedKey = `${key}:closed`;
  /** A live's own set, as the scripts address it: under the TEST's key, never the shared one. */
  const ownKey = (liveId: string) => `${key}:live:${liveId.toLowerCase()}`;
  /** Writes a seat's last renewal long ago in BOTH sets, as a lapsed lease leaves it. */
  const lapse = async (member: string) => {
    await redis.zadd(key, 0, member);
    await redis.zadd(ownKey(liveOf(member)), 0, member);
  };
  const liveOf = (member: string) => member.split(':')[0];
  /** The take as sent, on a live in whatever state the test left it. */
  const takeRaw = async (member: string, cap: number, lease = 30_000) =>
    (await redis.eval(
      TAKE_SEAT_LUA,
      4,
      key,
      openKey,
      barredKey,
      ownKey(liveOf(member)),
      member,
      cap,
      lease,
      liveOf(member)
    )) as number[];
  const open = async (liveId: string, ...barred: string[]) =>
    (await redis.eval(
      OPEN_LIVE_LUA,
      3,
      openKey,
      barredKey,
      closedKey,
      liveId,
      ...barred
    )) as number;
  const close = async (liveId: string, release: boolean) =>
    (await redis.eval(
      CLOSE_LIVE_LUA,
      5,
      key,
      openKey,
      barredKey,
      closedKey,
      ownKey(liveId),
      liveId,
      `${liveId}:`,
      release ? '1' : '0'
    )) as number;
  /** The whole reply on an OPEN live: `{granted, seated}` refused, `{1, seated, watching}` granted. */
  const takeReply = async (member: string, cap: number, lease = 30_000) => {
    await open(liveOf(member));
    return takeRaw(member, cap, lease);
  };
  /** The grant and the host's count only - what the cap's own tests read. */
  const take = async (member: string, cap: number, lease = 30_000) =>
    (await takeReply(member, cap, lease)).slice(0, 2);
  const watching = async (liveId: string, lease = 30_000) =>
    (await redis.eval(COUNT_LIVE_SEATS_LUA, 1, ownKey(liveId), lease)) as number;

  beforeAll(() => {
    redis = new Redis(URL!);
  });
  beforeEach(async () => {
    await redis.del(
      key,
      openKey,
      barredKey,
      closedKey,
      ...(await redis.keys(`${key}:live:*`)),
      ...(await redis.keys(`${key}:verified:*`))
    );
  });
  afterAll(async () => {
    await redis.del(
      key,
      openKey,
      barredKey,
      closedKey,
      ...(await redis.keys(`${key}:live:*`)),
      ...(await redis.keys(`${key}:verified:*`))
    );
    await redis.quit();
  });

  it('grants EXACTLY the cap when far more viewers arrive at once', async () => {
    const answers = await Promise.all(
      Array.from({ length: 40 }, (_, i) => take(`${LIVE}:viewer-${i}`, 5))
    );
    expect(answers.filter(([granted]) => granted === 1)).toHaveLength(5);
    expect(await redis.zcard(key)).toBe(5);
  });

  it('renews a held seat without counting it twice, even at the cap', async () => {
    expect(await take('a', 2)).toEqual([1, 1]);
    expect(await take('b', 2)).toEqual([1, 2]);
    expect(await take('a', 2)).toEqual([1, 2]);
    expect(await take('c', 2)).toEqual([0, 2]);
  });

  it('frees a seat whose lease lapsed, and one given back', async () => {
    expect(await take('a', 1)).toEqual([1, 1]);
    // Its last renewal written as long ago: the next take sweeps it.
    await lapse('a');
    expect(await take('b', 1)).toEqual([1, 1]);
    expect(await redis.eval(RELEASE_SEAT_LUA, 2, key, ownKey('b'), 'b')).toBe(1);
    expect(await redis.eval(RELEASE_SEAT_LUA, 2, key, ownKey('b'), 'b')).toBe(0);
    expect(await take('c', 1)).toEqual([1, 1]);
  });

  it("a close that releases gives back every seat of ONE live and no other live's", async () => {
    const OTHER = '22222222-2222-4222-8222-222222222222';
    await take(seatMember(LIVE, 'a'), 5);
    await take(seatMember(LIVE, 'b'), 5);
    await take(seatMember(OTHER, 'a'), 5);
    expect(await close(LIVE, true)).toBe(2);
    expect(await redis.zrange(key, '0', '-1')).toEqual([seatMember(OTHER, 'a')]);
    expect(await close(LIVE, true)).toBe(0);
    // The other live is still open to seats.
    expect(await takeRaw(seatMember(OTHER, 'b'), 5)).toEqual([1, 2, 2]);
  });

  it('seats NOBODY on a live Redis does not know: absence refuses, and writes nothing', async () => {
    expect(await takeRaw(seatMember(LIVE, 'a'), 5)).toEqual([2]);
    expect(await redis.zcard(key)).toBe(0);
    // A wipe is the same state: the open set gone, a held seat is not renewed either.
    await take(seatMember(LIVE, 'a'), 5);
    await redis.del(openKey);
    expect(await takeRaw(seatMember(LIVE, 'a'), 5)).toEqual([2]);
    // The broadcaster's next write opens it again.
    expect(await open(LIVE)).toBe(1);
    expect(await takeRaw(seatMember(LIVE, 'a'), 5)).toEqual([1, 1, 1]);
  });

  it('after a close no take is granted, renewal included, and an ordinary close keeps the seats', async () => {
    await take(seatMember(LIVE, 'a'), 5);
    expect(await close(LIVE, false)).toBe(0);
    expect(await redis.zrange(key, '0', '-1')).toEqual([seatMember(LIVE, 'a')]);
    expect(await takeRaw(seatMember(LIVE, 'a'), 5)).toEqual([2]);
    expect(await takeRaw(seatMember(LIVE, 'b'), 5)).toEqual([2]);
    expect(await redis.zcard(key)).toBe(1);
  });

  it('an open that reaches Redis AFTER the close reopens nothing, until the purge forgets the tombstone', async () => {
    await open(LIVE);
    await close(LIVE, true);
    expect(await open(LIVE, seatMember(LIVE, 'x'))).toBe(0);
    expect(await redis.sismember(openKey, LIVE)).toBe(0);
    expect(await redis.scard(barredKey)).toBe(0);
    expect(await takeRaw(seatMember(LIVE, 'a'), 5)).toEqual([2]);
    const forget = () =>
      redis.eval(FORGET_LIVE_LUA, 4, openKey, barredKey, closedKey, ownKey(LIVE), LIVE, `${LIVE}:`);
    expect(await forget()).toBe(1);
    expect(await redis.scard(closedKey)).toBe(0);
    // What an open that came after the purge would leave is what the next forget takes away, and
    // only this live's.
    const OTHER = '22222222-2222-4222-8222-222222222222';
    await open(LIVE, seatMember(LIVE, 'x'));
    await open(OTHER, seatMember(OTHER, 'y'));
    await forget();
    expect(await redis.smembers(openKey)).toEqual([OTHER]);
    expect(await redis.smembers(barredKey)).toEqual([seatMember(OTHER, 'y')]);
  });

  it('bars a removed viewer and frees its seat in one script; the bar survives a reopen and goes with the close', async () => {
    const OTHER = '22222222-2222-4222-8222-222222222222';
    await take(seatMember(LIVE, 'a'), 5);
    await take(seatMember(LIVE, 'b'), 5);
    expect(
      await redis.eval(BAR_VIEWER_LUA, 3, key, barredKey, ownKey(LIVE), seatMember(LIVE, 'a'))
    ).toBe(1);
    expect(await redis.zrange(key, '0', '-1')).toEqual([seatMember(LIVE, 'b')]);
    expect(await takeRaw(seatMember(LIVE, 'a'), 5)).toEqual([3]);
    expect(await redis.zcard(key)).toBe(1);
    // Barred from ONE live: the same viewer is seated on another.
    expect(await takeReply(seatMember(OTHER, 'a'), 5)).toEqual([1, 2, 1]);
    // A wipe, then the broadcaster's write with the removals re-read from the database.
    await redis.del(openKey, barredKey);
    expect(await open(LIVE, seatMember(LIVE, 'a'))).toBe(1);
    expect(await takeRaw(seatMember(LIVE, 'a'), 5)).toEqual([3]);
    await redis.sadd(barredKey, seatMember(OTHER, 'z'));
    await close(LIVE, false);
    expect(await redis.smembers(barredKey)).toEqual([seatMember(OTHER, 'z')]);
  });

  it("counts ONE live's viewers, the same from the take and the broadcaster's read", async () => {
    const OTHER = '22222222-2222-4222-8222-222222222222';
    expect(await takeReply(seatMember(LIVE, 'a'), 5)).toEqual([1, 1, 1]);
    expect(await takeReply(seatMember(OTHER, 'a'), 5)).toEqual([1, 2, 1]);
    expect(await takeReply(seatMember(LIVE, 'b'), 5)).toEqual([1, 3, 2]);
    // A renewal is not a second viewer.
    expect(await takeReply(seatMember(LIVE, 'b'), 5)).toEqual([1, 3, 2]);
    expect(await watching(LIVE)).toBe(2);
    expect(await watching(OTHER)).toBe(1);
    // A viewer who leaves goes from the count at once.
    await redis.eval(RELEASE_SEAT_LUA, 2, key, ownKey(LIVE), seatMember(LIVE, 'a'));
    expect(await watching(LIVE)).toBe(1);
    // One whose lease lapsed (its last renewal written long ago) is not counted by the read, which
    // writes nothing, nor by the next take, which sweeps it.
    await lapse(seatMember(LIVE, 'b'));
    expect(await watching(LIVE)).toBe(0);
    expect(await redis.zscore(ownKey(LIVE), seatMember(LIVE, 'b'))).toBe('0');
    expect(await takeReply(seatMember(LIVE, 'c'), 5)).toEqual([1, 2, 1]);
    // A refusal at the cap carries no count.
    expect(await takeReply(seatMember(LIVE, 'd'), 2)).toEqual([0, 2]);
  });

  it("counts several lives in one read, each as the broadcaster's read counts it", async () => {
    const OTHER = '22222222-2222-4222-8222-222222222222';
    const NONE = '33333333-3333-4333-8333-333333333333';
    await takeReply(seatMember(LIVE, 'a'), 5);
    await takeReply(seatMember(LIVE, 'b'), 5);
    await takeReply(seatMember(OTHER, 'a'), 5);
    // A lapsed seat is not counted, and the read writes nothing.
    await lapse(seatMember(OTHER, 'z'));
    const reply = (await redis.eval(
      COUNT_MANY_LIVE_SEATS_LUA,
      3,
      ownKey(LIVE),
      ownKey(OTHER),
      ownKey(NONE),
      30_000
    )) as number[];
    expect(reply).toEqual([2, 1, 0]);
    expect(reply[0]).toBe(await watching(LIVE));
    expect(await redis.zscore(ownKey(OTHER), seatMember(OTHER, 'z'))).toBe('0');
  });

  it('a seat only the host set holds (a replica that predates the per-live set) is seen by the purge and freed by a close', async () => {
    const OTHER = '22222222-2222-4222-8222-222222222222';
    // Written as an old replica wrote it: the host's set, no own set.
    const now = Date.now();
    await redis.zadd(key, now, seatMember(LIVE, 'old'));
    await redis.zadd(key, now, seatMember(OTHER, 'old'));
    expect(await watching(LIVE)).toBe(0);
    const purgeCount = async (liveId: string) =>
      (await redis.eval(
        COUNT_LIVE_SEATS_PURGE_LUA,
        2,
        ownKey(liveId),
        key,
        30_000,
        seatMember(liveId, '')
      )) as number;
    // The purge reads 1, never 0: it must not delete segments under that viewer.
    expect(await purgeCount(LIVE)).toBe(1);
    // A new-style seat on the same live is counted once, by the larger of the two views.
    await takeReply(seatMember(LIVE, 'new'), 5);
    expect(await purgeCount(LIVE)).toBe(2);
    // A releasing close frees the host-only seat as well, and no other live's.
    await close(LIVE, true);
    expect(await redis.zrange(key, 0, -1)).toEqual([seatMember(OTHER, 'old')]);
  });

  it("keeps a live's own set in step with the host's through take, release, bar, close and forget", async () => {
    const OTHER = '22222222-2222-4222-8222-222222222222';
    const own = async (liveId: string) => (await redis.zrange(ownKey(liveId), 0, -1)).sort();
    await takeReply(seatMember(LIVE, 'a'), 5);
    await takeReply(seatMember(LIVE, 'b'), 5);
    await takeReply(seatMember(OTHER, 'a'), 5);
    expect(await own(LIVE)).toEqual([seatMember(LIVE, 'a'), seatMember(LIVE, 'b')]);
    expect(await own(OTHER)).toEqual([seatMember(OTHER, 'a')]);
    // The own set expires with the lease, like the host's: a live nobody polls leaves no key.
    expect(await redis.pttl(ownKey(LIVE))).toBeGreaterThan(0);
    // Release and bar take the member out of BOTH sets.
    await redis.eval(RELEASE_SEAT_LUA, 2, key, ownKey(LIVE), seatMember(LIVE, 'a'));
    expect(await own(LIVE)).toEqual([seatMember(LIVE, 'b')]);
    await redis.eval(BAR_VIEWER_LUA, 3, key, barredKey, ownKey(LIVE), seatMember(LIVE, 'b'));
    expect(await own(LIVE)).toEqual([]);
    // A take sweeps the lapsed seats of ITS live out of the own set too (they leave the count).
    await takeReply(seatMember(LIVE, 'c'), 5);
    await lapse(seatMember(LIVE, 'c'));
    expect(await takeReply(seatMember(LIVE, 'd'), 5)).toEqual([1, 2, 1]);
    expect(await own(LIVE)).toEqual([seatMember(LIVE, 'd')]);
    // A releasing close empties it and deletes the key; the other live keeps its own.
    expect(await close(LIVE, true)).toBe(1);
    expect(await redis.exists(ownKey(LIVE))).toBe(0);
    expect(await own(OTHER)).toEqual([seatMember(OTHER, 'a')]);
    // An ordinary close keeps the seats, so the purge's drain still counts them, until the forget.
    await close(OTHER, false);
    expect(await watching(OTHER)).toBe(1);
    await redis.eval(
      FORGET_LIVE_LUA,
      4,
      openKey,
      barredKey,
      closedKey,
      ownKey(OTHER),
      OTHER,
      `${OTHER}:`
    );
    expect(await redis.exists(ownKey(OTHER))).toBe(0);
  });

  /**
   * THROUGH THE REAL `RedisService.evalScript` (its argument order, its key count): what the service
   * methods send is what the scripts expect. A KNOWN (non-fresh) note must still refresh the TTL -
   * the dedupe set lives as long as anybody takes a seat.
   */
  it('notes, reads and forgets arrivals through LiveSeats and the real RedisService', async () => {
    const saved = process.env.REDIS_URL;
    process.env.REDIS_URL = URL!;
    const service = new RedisService();
    if (saved === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = saved;
    const seats = new LiveSeats(service);
    const keys = arrivalKeys(LIVE);
    try {
      await redis.del(...keys);
      await expect(seats.noteArrival(LIVE, 'bob')).resolves.toBe(true);
      // A shortened TTL, then a KNOWN viewer's note: not fresh, and the TTL is back to full.
      for (const k of keys) await redis.pexpire(k, 1_000);
      await expect(seats.noteArrival(LIVE.toUpperCase(), 'bob')).resolves.toBe(false);
      for (const k of keys) {
        expect(await redis.pttl(k)).toBeGreaterThan(1_000);
        expect(await redis.pttl(k)).toBeLessThanOrEqual(LIVE_ARRIVALS_TTL_MS);
      }
      await seats.noteArrival(LIVE, 'eve');
      await expect(seats.readArrivals(LIVE, null)).resolves.toEqual({ top: 2, rows: [] });
      await expect(seats.readArrivals(LIVE, 1)).resolves.toEqual({
        top: 2,
        rows: [{ userId: 'eve', seq: 2 }],
      });
      await seats.forgetArrivals(LIVE);
      expect(await redis.exists(...keys)).toBe(0);
      // The three keys share ONE hash tag: one slot on a cluster.
      expect(new Set(keys.map((k) => /\{([^}]+)\}/.exec(k)?.[1])).size).toBe(1);
    } finally {
      await redis.del(...keys);
      await service.onModuleDestroy();
    }
  });

  /**
   * THE ARRIVAL LOG (owner, 2026-11-07): once per viewer per live, ascending, a first poll reading
   * only the top, the log trimmed to its newest entries, every key expiring.
   */
  describe('the arrival log', () => {
    const keys = arrivalKeys(LIVE);
    const note = (viewer: string, max = 100) =>
      redis.eval(NOTE_ARRIVAL_LUA, 3, ...keys, viewer, 60_000, max) as Promise<number>;
    const read = (after: number, page = 50) =>
      redis.eval(READ_ARRIVALS_LUA, 2, keys[1], keys[2], after, page) as Promise<
        (string | number)[]
      >;
    beforeEach(async () => {
      await redis.del(...keys);
    });
    afterAll(async () => {
      await redis.del(...keys);
    });

    it('notes a viewer ONCE and numbers the arrivals in order', async () => {
      expect(await note('a')).toBe(1);
      expect(await note('b')).toBe(1);
      expect(await note('a')).toBe(0);
      expect(await read(0)).toEqual([2, 'a', '1', 'b', '2']);
    });

    it('a first poll reads the top and no history; a cursor reads only what is after it', async () => {
      await note('a');
      await note('b');
      expect(await read(-1)).toEqual([2]);
      expect(await read(1)).toEqual([2, 'b', '2']);
      expect(await read(2)).toEqual([2]);
    });

    it('keeps the newest entries only, the counter going on', async () => {
      for (const v of ['a', 'b', 'c', 'd']) await note(v, 2);
      expect(await read(0)).toEqual([4, 'c', '3', 'd', '4']);
    });

    it('every key expires, and the forget script deletes the three at once', async () => {
      await note('a');
      for (const k of keys) expect(await redis.pttl(k)).toBeGreaterThan(0);
      expect(await redis.eval(FORGET_ARRIVALS_LUA, 3, ...keys)).toBe(3);
      expect(await redis.exists(...keys)).toBe(0);
    });

    it('is per live: another live has its own log and counter', async () => {
      const OTHER = arrivalKeys('22222222-2222-4222-8222-222222222222');
      await note('a');
      await redis.eval(NOTE_ARRIVAL_LUA, 3, ...OTHER, 'a', 60_000, 100);
      expect(await redis.eval(READ_ARRIVALS_LUA, 2, OTHER[1], OTHER[2], 0, 50)).toEqual([
        1,
        'a',
        '1',
      ]);
      await redis.del(...OTHER);
    });
  });

  describe('the lease gate (live-scaling F2)', () => {
    const verifiedKey = (liveId: string) => `${key}:verified:${liveId.toLowerCase()}`;
    /** The stamp as sent, under the TEST's keys. */
    const stamp = async (member: string, withheld = false, lease = 30_000) =>
      (await redis.eval(
        STAMP_VERIFIED_LUA,
        2,
        key,
        verifiedKey(liveOf(member)),
        member,
        lease,
        withheld ? '1' : '0',
        WITHHELD_SUFFIX
      )) as number;
    /** The gate as sent: `{0}` for "run the full check", `{1, watching, withheld}` renewed. */
    const gate = async (member: string, lease = 30_000) =>
      (await redis.eval(
        GATE_SEAT_LUA,
        5,
        key,
        openKey,
        barredKey,
        ownKey(liveOf(member)),
        verifiedKey(liveOf(member)),
        member,
        lease,
        WITHHELD_SUFFIX,
        liveOf(member)
      )) as number[];
    /** A viewer the full path let in: open, taken, stamped. */
    const verifiedViewer = async (member: string, withheld = false) => {
      await takeReply(member, 24);
      expect(await stamp(member, withheld)).toBe(1);
    };

    it('names the verified set under the seats key as a hash tag, like every key of the seats', () => {
      expect(liveVerifiedKey(LIVE.toUpperCase())).toBe(`{${LIVE_SEATS_KEY}}:verified:${LIVE}`);
    });

    it('renews a held, verified seat in both sets and counts the live as the take does', async () => {
      await verifiedViewer('a:viewer-1');
      await take('a:viewer-2', 24);
      await lapse('a:viewer-1');
      // lapse() aged only the seat: the gate refuses a lapsed seat even with a fresh stamp.
      expect(await gate('a:viewer-1')).toEqual([0]);
      await take('a:viewer-1', 24);
      expect(await gate('a:viewer-1')).toEqual([1, 2, 0]);
      expect(await redis.zscore(key, 'a:viewer-1')).not.toBeNull();
    });

    it('says "run the full check" - and writes nothing - for a viewer with no seat, no stamp, or a stale one', async () => {
      await open('a');
      expect(await gate('a:nobody')).toEqual([0]);
      // A seat with no stamp (a replica that predates the lease took it).
      await take('a:unstamped', 24);
      expect(await gate('a:unstamped')).toEqual([0]);
      expect(await redis.zscore(ownKey('a'), 'a:unstamped')).not.toBeNull();
      // A stamp that is older than the lease.
      await verifiedViewer('a:stale');
      await redis.zadd(verifiedKey('a'), 0, 'a:stale');
      const before = await redis.zscore(key, 'a:stale');
      expect(await gate('a:stale')).toEqual([0]);
      expect(await redis.zscore(key, 'a:stale')).toBe(before);
    });

    it('does NOT renew the stamp: the full check is owed again one lease after the last one, whatever the polls', async () => {
      await verifiedViewer('a:v');
      const stamped = await redis.zscore(verifiedKey('a'), 'a:v');
      for (let i = 0; i < 5; i++) expect((await gate('a:v'))[0]).toBe(1);
      expect(await redis.zscore(verifiedKey('a'), 'a:v')).toBe(stamped);
    });

    it('refuses a closed live and a barred viewer, with the seat and the stamp still on file', async () => {
      await verifiedViewer('a:v');
      await verifiedViewer('a:w');
      await redis.sadd(barredKey, 'a:w');
      expect(await gate('a:w')).toEqual([0]);
      expect((await gate('a:v'))[0]).toBe(1);
      await close('a', false); // an ordinary end keeps the seats
      expect(await redis.zscore(key, 'a:v')).not.toBeNull();
      expect(await gate('a:v')).toEqual([0]);
    });

    it('a bar frees the seat, so the gate refuses even a viewer stamped a moment ago', async () => {
      await verifiedViewer('a:v');
      await redis.eval(BAR_VIEWER_LUA, 3, key, barredKey, ownKey('a'), 'a:v');
      expect(await gate('a:v')).toEqual([0]);
    });

    it('carries "the chat is withheld" with the stamp, and rewrites it at the next full check', async () => {
      await verifiedViewer('a:v', true);
      expect(await gate('a:v')).toEqual([1, 1, 1]);
      await stamp('a:v', false);
      expect(await gate('a:v')).toEqual([1, 1, 0]);
    });

    it('stamps only a viewer that HOLDS the seat, so a take that lost to a bar leaves no lease', async () => {
      await open('a');
      expect(await stamp('a:ghost')).toBe(0);
      expect(await redis.exists(verifiedKey('a'))).toBe(0);
    });

    it('gives every key of the lease a TTL of one lease, so a live nobody polls leaves none', async () => {
      await verifiedViewer('a:v');
      const ttl = await redis.pttl(verifiedKey('a'));
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(30_000);
    });
  });

  it('lets the whole set expire once nobody renews it', async () => {
    await take('a', 1, 30_000);
    const ttl = await redis.pttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(30_000);
  });
});
