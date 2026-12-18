import { HostLimiter } from './host-limiter';

describe('HostLimiter', () => {
  it('caps the reads in flight against one host, whoever asks, and frees a slot on release', () => {
    const limiter = new HostLimiter(2, 100, 10);
    const a = limiter.acquire('portal.example', 0);
    const b = limiter.acquire('PORTAL.example', 0);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(limiter.acquire('portal.example', 0)).toBeNull();
    expect(limiter.acquire('other.example', 0)).not.toBeNull();
    a?.();
    a?.(); // idempotent: a double release must not free a second slot
    expect(limiter.acquire('portal.example', 0)).not.toBeNull();
    expect(limiter.acquire('portal.example', 0)).toBeNull();
  });

  it('caps the reads of a rolling minute, then forgives them', () => {
    const limiter = new HostLimiter(10, 3, 10);
    for (let i = 0; i < 3; i += 1) limiter.acquire('h.example', i * 1000)?.();
    expect(limiter.acquire('h.example', 5000)).toBeNull();
    expect(limiter.acquire('h.example', 61_000)).not.toBeNull();
  });

  it('never tracks more hosts than its ceiling, and forgets idle ones', () => {
    const limiter = new HostLimiter(4, 60, 3);
    const held = ['a', 'b', 'c'].map((h) => limiter.acquire(`${h}.example`, 0));
    expect(limiter.acquire('d.example', 0)).toBeNull();
    held.forEach((release) => release?.());
    expect(limiter.acquire('d.example', 120_000)).not.toBeNull();
    expect(limiter.size()).toBe(1);
  });
});
