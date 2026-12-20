import { describe, expect, it, vi } from 'vitest';
import { drainStoreWork, trackStoreWork } from './backgroundStoreWork';

describe('background store work', () => {
  it('drain resolves only after every tracked piece settled, rejections included', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const store = {};
    const order: string[] = [];
    let finish!: () => void;
    trackStoreWork(
      store,
      new Promise<void>((r) => (finish = r)).then(() => {
        order.push('work');
      })
    );
    trackStoreWork(
      store,
      Promise.reject(new Error('boom')).catch(() => order.push('failed'))
    );
    const drained = drainStoreWork(store).then(() => order.push('drained'));
    finish();
    await drained;
    expect(order.at(-1)).toBe('drained');
    expect(order).toContain('work');
  });

  it('is empty for a store nothing was tracked on', async () => {
    await expect(drainStoreWork({})).resolves.toBeUndefined();
  });
});
