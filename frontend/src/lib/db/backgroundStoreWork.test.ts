import { describe, expect, it, vi } from 'vitest';
import {
  drainStoreWork,
  markStoreClosing,
  markStoreOpen,
  trackStoreWork,
} from './backgroundStoreWork';

describe('background store work', () => {
  it('drain resolves only after every tracked piece settled, rejections included', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const store = {};
    const order: string[] = [];
    let finish!: () => void;
    trackStoreWork(store, () =>
      new Promise<void>((r) => (finish = r)).then(() => {
        order.push('work');
      })
    );
    trackStoreWork(store, () =>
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

describe('a store that began closing', () => {
  it('skips work asked during the drain, once at info, with no error', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = {};
    let finish!: () => void;
    trackStoreWork(store, () => new Promise<void>((r) => (finish = r)));
    markStoreClosing(store);
    const drained = drainStoreWork(store);
    const late = vi.fn(async () => 1);
    expect(trackStoreWork(store, late)).toBeUndefined();
    finish();
    await drained;
    expect(late).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith('[STORE] settle skipped: store closing');
    expect(error).not.toHaveBeenCalled();
    markStoreOpen(store);
    expect(await trackStoreWork(store, late)).toBe(1);
  });
});
