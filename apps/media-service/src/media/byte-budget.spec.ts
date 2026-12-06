/// <reference types="jest" />

import { ByteBudget } from './byte-budget';

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('ByteBudget', () => {
  it('grants what fits at once and makes the rest wait, in arrival order', async () => {
    const budget = new ByteBudget(100);
    const releaseA = await budget.acquire(60);
    const order: string[] = [];
    const b = budget.acquire(60).then((release) => {
      order.push('b');
      return release;
    });
    // C would fit beside A, but B came first: it waits behind B.
    const c = budget.acquire(30).then((release) => {
      order.push('c');
      return release;
    });
    await tick();
    expect(order).toEqual([]);
    expect(budget.waiting).toBe(2);
    releaseA();
    const releaseB = await b;
    await c;
    expect(order).toEqual(['b', 'c']);
    releaseB();
    expect(budget.inUse).toBe(30);
  });

  it('a request larger than the whole budget runs alone instead of waiting for ever', async () => {
    const budget = new ByteBudget(100);
    const release = await budget.acquire(10_000);
    expect(budget.inUse).toBe(100);
    release();
    expect(budget.inUse).toBe(0);
  });

  it('a release is idempotent', async () => {
    const budget = new ByteBudget(100);
    const release = await budget.acquire(40);
    release();
    release();
    expect(budget.inUse).toBe(0);
  });
});
