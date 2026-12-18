import { Logger } from '@nestjs/common';
import {
  HostLimitError,
  HostLimiter,
  HostWaitAbortedError,
  normalizeHostKey,
} from './host-limiter';

const BIG = { perHostPerMinute: 1000, perUserPerMinute: 1000 };

/** Settles on the next turns of the loop: enough for every pending promise reaction to run. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

beforeEach(() => {
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterEach(() => jest.restoreAllMocks());

describe('normalizeHostKey', () => {
  it('lowercases and drops trailing dots', () => {
    expect(normalizeHostKey('Portal.Example.')).toBe('portal.example');
    expect(normalizeHostKey('portal.example..')).toBe('portal.example');
  });
});

describe('HostLimiter concurrency: a busy host makes a read WAIT, never fail', () => {
  it('queues the read past the host ceiling and admits it when a slot frees', async () => {
    const limiter = new HostLimiter({ ...BIG, perHostConcurrent: 2, perUserConcurrent: 2 });
    const a = await limiter.acquire('portal.example', 'u1', undefined, 0);
    const b = await limiter.acquire('PORTAL.example.', 'u2', undefined, 0);
    let third = false;
    const pending = limiter.acquire('portal.example', 'u3', undefined, 0).then((release) => {
      third = true;
      return release;
    });
    await flush();
    expect(third).toBe(false);
    expect(limiter.queued()).toBe(1);
    a();
    a(); // idempotent: a double release must not free a second slot
    const release = await pending;
    expect(third).toBe(true);
    expect(limiter.queued()).toBe(0);
    b();
    release();
  });

  it('five students at eight o clock: the fifth waits for the host and is read, not refused', async () => {
    const limiter = new HostLimiter({ ...BIG, perHostConcurrent: 4 });
    const releases: (() => void)[] = [];
    for (let i = 0; i < 4; i += 1) {
      releases.push(await limiter.acquire('portal.example', `student${i}`, undefined, 0));
    }
    let admitted = false;
    const fifth = limiter.acquire('portal.example', 'student4', undefined, 0).then((r) => {
      admitted = true;
      return r;
    });
    await flush();
    expect(admitted).toBe(false);
    releases[0]();
    (await fifth)();
    expect(admitted).toBe(true);
  });

  it('gives one account only its share of a host, so it cannot hold every slot', async () => {
    const limiter = new HostLimiter({ ...BIG, perHostConcurrent: 4, perUserConcurrent: 2 });
    const mine = [
      await limiter.acquire('portal.example', 'hog', undefined, 0),
      await limiter.acquire('portal.example', 'hog', undefined, 0),
    ];
    let hogThird = false;
    void limiter.acquire('portal.example', 'hog', undefined, 0).then(() => {
      hogThird = true;
    });
    // Another account is admitted at once although the hog is queued ahead of it.
    const other = await limiter.acquire('portal.example', 'other', undefined, 0);
    await flush();
    expect(hogThird).toBe(false);
    mine[0]();
    await flush();
    expect(hogThird).toBe(true);
    other();
  });

  it('many accounts, one host: the host ceiling holds, every account is served in turn', async () => {
    const limiter = new HostLimiter({ ...BIG, perHostConcurrent: 3, perUserConcurrent: 1 });
    let active = 0;
    let peak = 0;
    let served = 0;
    await Promise.all(
      Array.from({ length: 40 }, async (_, i) => {
        const release = await limiter.acquire('portal.example', `user${i}`, undefined, 0);
        active += 1;
        peak = Math.max(peak, active);
        await flush();
        active -= 1;
        served += 1;
        release();
      })
    );
    expect(served).toBe(40);
    expect(peak).toBe(3);
  });

  it('bounds the reads in flight whatever the hosts (the memory ceiling)', async () => {
    const limiter = new HostLimiter({ ...BIG, maxInFlight: 3 });
    const held = await Promise.all(
      ['a', 'b', 'c'].map((h) => limiter.acquire(`${h}.example`, 'u', undefined, 0))
    );
    let fourth = false;
    void limiter.acquire('d.example', 'v', undefined, 0).then(() => {
      fourth = true;
    });
    await flush();
    expect(fourth).toBe(false);
    held[1]();
    await flush();
    expect(fourth).toBe(true);
  });

  it('stops waiting when the read deadline fires, and frees its place in the queue', async () => {
    const limiter = new HostLimiter({ ...BIG, perHostConcurrent: 1 });
    const held = await limiter.acquire('portal.example', 'u1', undefined, 0);
    const abort = new AbortController();
    const waiting = limiter.acquire('portal.example', 'u2', abort.signal, 0);
    await flush();
    expect(limiter.queued()).toBe(1);
    abort.abort();
    await expect(waiting).rejects.toBeInstanceOf(HostWaitAbortedError);
    expect(limiter.queued()).toBe(0);
    held();
    // The slot is really free: the aborted waiter did not keep it.
    (await limiter.acquire('portal.example', 'u3', undefined, 0))();
  });

  it('refuses at once, and takes nothing, when the signal already fired', async () => {
    const limiter = new HostLimiter(BIG);
    const abort = new AbortController();
    abort.abort();
    await expect(limiter.acquire('h.example', 'u', abort.signal, 0)).rejects.toBeInstanceOf(
      HostWaitAbortedError
    );
    expect(limiter.size()).toBe(0);
  });

  it('refuses only when the queue itself is full', async () => {
    const limiter = new HostLimiter({ ...BIG, perHostConcurrent: 1, maxQueued: 2 });
    await limiter.acquire('h.example', 'u', undefined, 0);
    void limiter.acquire('h.example', 'v', undefined, 0);
    void limiter.acquire('h.example', 'w', undefined, 0);
    await expect(limiter.acquire('h.example', 'x', undefined, 0)).rejects.toMatchObject({
      reason: 'queue_full',
    });
  });
});

describe('HostLimiter per-account ceiling across hosts', () => {
  it('one account against 20 distinct hosts holds at most its ceiling, and another account is still admitted', async () => {
    const limiter = new HostLimiter({
      ...BIG,
      maxInFlight: 8,
      perUserInFlight: 3,
      perUserQueued: 50,
    });
    let admitted = 0;
    const held: (() => void)[] = [];
    for (let i = 0; i < 20; i += 1) {
      void limiter.acquire(`h${i}.evil.example`, 'hog', undefined, 0).then((release) => {
        admitted += 1;
        held.push(release);
      });
    }
    await flush();
    expect(admitted).toBe(3);
    const other = await limiter.acquire('portal.example', 'other', undefined, 0);
    other();
    // A freed slot goes to the hog's next read, never beyond its ceiling.
    held[0]();
    await flush();
    expect(admitted).toBe(4);
  });

  it('gives one account only its share of the queue, so the others can still queue', async () => {
    const limiter = new HostLimiter({
      ...BIG,
      maxInFlight: 1,
      perUserInFlight: 1,
      perUserQueued: 2,
    });
    await limiter.acquire('a.example', 'hog', undefined, 0);
    void limiter.acquire('b.example', 'hog', undefined, 0);
    void limiter.acquire('c.example', 'hog', undefined, 0);
    await expect(limiter.acquire('d.example', 'hog', undefined, 0)).rejects.toMatchObject({
      reason: 'user_queue_full',
    });
    void limiter.acquire('e.example', 'other', undefined, 0);
    expect(limiter.queued()).toBe(3);
  });

  it('an aborted waiter gives back its minute-budget entry', async () => {
    const limiter = new HostLimiter({
      perUserPerMinute: 1,
      perHostPerMinute: 10,
      perHostConcurrent: 1,
    });
    const held = await limiter.acquire('h.example', 'u2', undefined, 0);
    const abort = new AbortController();
    const waiting = limiter.acquire('h.example', 'u1', abort.signal, 0);
    abort.abort();
    await expect(waiting).rejects.toBeInstanceOf(HostWaitAbortedError);
    held();
    // Its one read of the minute was not made, so the account still has it.
    (await limiter.acquire('h.example', 'u1', undefined, 1))();
  });
});

describe('HostLimiter minute budgets', () => {
  it('caps the reads of one account on one host per minute, then forgives them', async () => {
    const limiter = new HostLimiter({ perUserPerMinute: 3, perHostPerMinute: 100 });
    for (let i = 0; i < 3; i += 1)
      (await limiter.acquire('h.example', 'u1', undefined, i * 1000))();
    await expect(limiter.acquire('h.example', 'u1', undefined, 5000)).rejects.toMatchObject({
      reason: 'user_rate',
    });
    // The share is the account's: another account still reads the same host.
    (await limiter.acquire('h.example', 'u2', undefined, 5000))();
    (await limiter.acquire('h.example', 'u1', undefined, 61_000))();
  });

  it('caps the host per minute for everyone: eight accounts, each within its share, reach it', async () => {
    const limiter = new HostLimiter({ perUserPerMinute: 2, perHostPerMinute: 8 });
    for (let i = 0; i < 4; i += 1) {
      for (let j = 0; j < 2; j += 1) (await limiter.acquire('h.example', `u${i}`, undefined, 0))();
    }
    await expect(limiter.acquire('h.example', 'u5', undefined, 0)).rejects.toBeInstanceOf(
      HostLimitError
    );
    // One account alone could not have drained it: it stopped at its share of two.
    expect(
      await limiter.acquire('other.example', 'u1', undefined, 0).then((release) => release())
    ).toBeUndefined();
  });

  it('counts a host once whatever its spelling: case and the trailing dot share one budget', async () => {
    const limiter = new HostLimiter({ perUserPerMinute: 2, perHostPerMinute: 100 });
    (await limiter.acquire('Portal.example', 'u1', undefined, 0))();
    (await limiter.acquire('portal.example.', 'u1', undefined, 0))();
    await expect(limiter.acquire('PORTAL.EXAMPLE', 'u1', undefined, 0)).rejects.toMatchObject({
      reason: 'user_rate',
    });
    expect(limiter.size()).toBe(1);
  });
});

describe('HostLimiter table', () => {
  it('never refuses a new host: a full table forgets the oldest idle one instead', async () => {
    const limiter = new HostLimiter({ ...BIG, maxHosts: 3 });
    // Distinct hosts, read one after another, as a redirect chain to invented subdomains would.
    for (let i = 0; i < 50; i += 1) {
      (await limiter.acquire(`s${i}.example`, 'u', undefined, i))();
      expect(limiter.size()).toBeLessThanOrEqual(3);
    }
    expect(limiter.size()).toBe(3);
  });

  it('never forgets a host that is in flight or has a waiter', async () => {
    const limiter = new HostLimiter({ ...BIG, maxHosts: 2, perHostConcurrent: 1 });
    const held = await limiter.acquire('busy.example', 'u', undefined, 0);
    void limiter.acquire('busy.example', 'v', undefined, 1);
    (await limiter.acquire('a.example', 'u', undefined, 2))();
    (await limiter.acquire('b.example', 'u', undefined, 3))();
    // `busy.example` is still tracked: its ceiling still binds.
    let admitted = false;
    void limiter.acquire('busy.example', 'w', undefined, 4).then(() => {
      admitted = true;
    });
    await flush();
    expect(admitted).toBe(false);
    held();
  });

  it('forgets hosts that are idle with nothing in the last minute', async () => {
    const limiter = new HostLimiter({ ...BIG, maxHosts: 10 });
    (await limiter.acquire('a.example', 'u', undefined, 0))();
    (await limiter.acquire('b.example', 'u', undefined, 120_000))();
    expect(limiter.size()).toBe(1);
  });
});
