import { describe, expect, it, vi } from 'vitest';
import { BaseMlsService } from './BaseMlsService';

/** The method reads two fields only, so a bare receiver is the whole service it needs. */
function receiver(pull: Promise<void> | null, waitUntilIdle: () => Promise<void>) {
  return { pendingPullInFlight: pull, messageScheduler: { waitUntilIdle } };
}

describe('BaseMlsService.whenWritesSettled', () => {
  it('waits for the pull in flight, then for the scheduler, in that order', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const order: string[] = [];
    let landPull!: () => void;
    const pull = new Promise<void>((resolve) => (landPull = resolve));
    let finishDrain!: () => void;
    const waitUntilIdle = () =>
      new Promise<void>((resolve) => {
        order.push('scheduler asked');
        finishDrain = resolve;
      });
    const done = BaseMlsService.prototype.whenWritesSettled
      .call(receiver(pull, waitUntilIdle) as never)
      .then(() => order.push('settled'));
    await Promise.resolve();
    expect(order).toEqual([]);
    landPull();
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['scheduler asked']);
    finishDrain();
    await done;
    expect(order).toEqual(['scheduler asked', 'settled']);
  });

  it('survives a pull that failed and still waits for the scheduler', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const waitUntilIdle = vi.fn().mockResolvedValue(undefined);
    await BaseMlsService.prototype.whenWritesSettled.call(
      receiver(Promise.reject(new Error('pull failed')), waitUntilIdle) as never
    );
    expect(waitUntilIdle).toHaveBeenCalledTimes(1);
  });
});
