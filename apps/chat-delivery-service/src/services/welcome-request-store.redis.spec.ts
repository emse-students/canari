/**
 * The withdrawal of an answered `welcome_request` against a REAL Redis: its point is that the date
 * is read and the copies removed in ONE step, so an ask stored after the admitting commit survives,
 * which a fake cannot judge. Gated on `CHAT_DELIVERY_IT_REDIS_URL`, run by CI in `boot-nest-apps`
 * beside `addressing.redis`, and refused there if it skipped:
 *
 *   docker run -d --rm -p 127.0.0.1:46379:6379 redis:8.10-alpine
 *   CHAT_DELIVERY_IT_REDIS_URL=redis://localhost:46379 bun run test -- welcome-request-store.redis
 *
 * Each run uses its own group id, so it never touches a key anything else reads.
 */
import Redis from 'ioredis';
import { pendingWelcomeAtKey, recordAskEpoch, withdrawAnsweredAsk } from './welcome-request-store';
import { welcomeRequestFrame } from './messaging.service';

const URL = process.env.CHAT_DELIVERY_IT_REDIS_URL;
const maybe = URL ? describe : describe.skip;

maybe('the withdrawal of an answered welcome_request against a real Redis', () => {
  const run = `it-${Math.random().toString(36).slice(2, 10)}`;
  const device = 'user-2:phone-2';
  const frame = (groupId: string) => welcomeRequestFrame(groupId, 'user-2', 'phone-2');
  const member = `${run}-member`;
  const notifyKey = `pending_welcome_notify:${member}`;
  let redis: Redis;
  let groupId: string;
  let n = 0;

  /** Stores the ask as `notifyWelcomeRequest` does: the date first, then the entry and the frame. */
  async function storeAsk(askedAtEpoch: number | null): Promise<void> {
    const batch = redis.pipeline();
    if (askedAtEpoch !== null) recordAskEpoch(batch, groupId, device, askedAtEpoch);
    batch.sadd(`pending_welcome:${groupId}`, device);
    batch.lrem(notifyKey, 0, frame(groupId));
    batch.rpush(notifyKey, frame(groupId));
    await batch.exec();
  }

  beforeAll(() => {
    redis = new Redis(URL as string);
  });

  beforeEach(() => {
    groupId = `${run}-g${n++}`;
  });

  afterEach(async () => {
    await redis.del(pendingWelcomeAtKey(groupId), `pending_welcome:${groupId}`, notifyKey);
  });

  afterAll(async () => {
    await redis.quit();
  });

  it('withdraws an ask stored at the commit base: the entry, the date and every frame', async () => {
    await storeAsk(5);
    await redis.rpush(notifyKey, 'another ask');

    const outcome = await withdrawAnsweredAsk(redis, groupId, device, 5, frame(groupId), [member]);

    expect(outcome).toEqual({ kind: 'withdrawn', removed: 2 });
    expect(await redis.sismember(`pending_welcome:${groupId}`, device)).toBe(0);
    expect(await redis.hexists(pendingWelcomeAtKey(groupId), device)).toBe(0);
    expect(await redis.lrange(notifyKey, 0, -1)).toEqual(['another ask']);
  });

  it('keeps an ask stored between the acceptance and the withdrawal - a newer one', async () => {
    // The commit based on epoch 5 was accepted (the group is at 6); the admitted device asked
    // again before its Welcome was queued, and that ask was dated 6.
    await storeAsk(5);
    await storeAsk(6);

    const outcome = await withdrawAnsweredAsk(redis, groupId, device, 5, frame(groupId), [member]);

    expect(outcome).toEqual({ kind: 'newer', askedAt: 6 });
    expect(await redis.sismember(`pending_welcome:${groupId}`, device)).toBe(1);
    expect(await redis.hget(pendingWelcomeAtKey(groupId), device)).toBe('6');
    expect(await redis.lrange(notifyKey, 0, -1)).toEqual([frame(groupId)]);
  });

  it('keeps an undated ask whole: nothing says which commit it predates', async () => {
    await storeAsk(null);

    const outcome = await withdrawAnsweredAsk(redis, groupId, device, 5, frame(groupId), [member]);

    expect(outcome).toEqual({ kind: 'undated' });
    expect(await redis.sismember(`pending_welcome:${groupId}`, device)).toBe(1);
    expect(await redis.llen(notifyKey)).toBe(1);
  });

  it('withdraws the entry and the date with no member list to search', async () => {
    await storeAsk(3);

    const outcome = await withdrawAnsweredAsk(redis, groupId, device, 5, frame(groupId), []);

    expect(outcome).toEqual({ kind: 'withdrawn', removed: 1 });
    expect(await redis.exists(`pending_welcome:${groupId}`)).toBe(0);
    expect(await redis.exists(pendingWelcomeAtKey(groupId))).toBe(0);
  });
});
