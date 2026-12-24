/**
 * The add-lock RENEW script against a REAL Redis - its point is that the token check and the expiry
 * reset are ONE atomic step, and that it never creates a key: neither is judgeable on a fake. Gated
 * on `CHAT_DELIVERY_IT_REDIS_URL`, run by CI in `boot-nest-apps` beside `addressing.redis`, and
 * refused there if it skipped:
 *
 *   docker run -d --rm -p 127.0.0.1:46379:6379 redis:7-alpine
 *   CHAT_DELIVERY_IT_REDIS_URL=redis://localhost:46379 bun run test -- renew.redis
 *
 * Each run uses its own group id, so it never touches a key anything else reads.
 */
import Redis from 'ioredis';
import { randomUUID } from 'crypto';
import type { Logger } from '@nestjs/common';
import { ADD_LOCK_TTL_SEC, addLockKey, addLockOwner, addLockValue, renewAddLock } from './add-lock';

const url = process.env.CHAT_DELIVERY_IT_REDIS_URL;
const maybe = url ? describe : describe.skip;

maybe('the add-lock renew against Redis', () => {
  let redis: Redis;
  let group: string;
  const logger = { log: () => undefined } as unknown as Logger;
  const holder = () => ({ groupId: group, userId: 'u-it', deviceId: 'd-it' });
  const owner = addLockOwner('u-it', 'd-it');

  beforeAll(() => {
    redis = new Redis(url!);
  });
  afterAll(async () => {
    await redis.quit();
  });
  beforeEach(() => {
    group = `it-${randomUUID()}`;
  });
  afterEach(async () => {
    await redis.del(addLockKey(group));
  });

  it('an absent key renews nothing and creates no key', async () => {
    await expect(renewAddLock(redis, logger, holder(), 'jwt', 'tok')).resolves.toBe(false);
    await expect(redis.exists(addLockKey(group))).resolves.toBe(0);
  });

  it("a foreign token renews nothing and leaves the holder's TTL alone", async () => {
    await redis.set(addLockKey(group), addLockValue(owner, 'theirs'), 'EX', 5);

    await expect(renewAddLock(redis, logger, holder(), 'jwt', 'mine')).resolves.toBe(false);

    const ttl = await redis.ttl(addLockKey(group));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(5);
    await expect(redis.get(addLockKey(group))).resolves.toBe(addLockValue(owner, 'theirs'));
  });

  it("another device's lock with the same token is not renewed", async () => {
    await redis.set(
      addLockKey(group),
      addLockValue(addLockOwner('u-it', 'd-other'), 'tok'),
      'EX',
      5
    );

    await expect(renewAddLock(redis, logger, holder(), 'jwt', 'tok')).resolves.toBe(false);
    expect(await redis.ttl(addLockKey(group))).toBeLessThanOrEqual(5);
  });

  it('its own token renews and resets the TTL to a full lifetime', async () => {
    await redis.set(addLockKey(group), addLockValue(owner, 'mine'), 'EX', 3);

    await expect(renewAddLock(redis, logger, holder(), 'jwt', 'mine')).resolves.toBe(true);

    const ttl = await redis.ttl(addLockKey(group));
    expect(ttl).toBeGreaterThan(3);
    expect(ttl).toBeLessThanOrEqual(ADD_LOCK_TTL_SEC);
    await expect(redis.get(addLockKey(group))).resolves.toBe(addLockValue(owner, 'mine'));
  });
});
