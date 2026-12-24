import { describe, expect, it, vi } from 'vitest';
import { BaseMlsService } from './BaseMlsService';

/**
 * `renewAddLock` renews the acquisition THIS device holds - by its token - and says what the server
 * answered. It never takes a lock and never sends for one it does not hold.
 */
const G = 'g1234567-0000-4000-8000-000000000001';
const proto = BaseMlsService.prototype as unknown as {
  renewAddLock(this: unknown, g: string): Promise<string>;
};

function ctx(held: string | undefined, answer: boolean | undefined) {
  const addLocksHeld = new Map<string, string | undefined>();
  if (held !== undefined) addLocksHeld.set(G, held);
  return { addLocksHeld, delivery: { renewAddLock: vi.fn().mockResolvedValue(answer) } };
}

describe('BaseMlsService.renewAddLock', () => {
  it('renews the held acquisition by its token', async () => {
    const c = ctx('t1', true);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(proto.renewAddLock.call(c, G)).resolves.toBe('renewed');
    expect(c.delivery.renewAddLock).toHaveBeenCalledWith(G, 't1');
  });

  it('sends nothing when this device holds no lock', async () => {
    const c = ctx(undefined, true);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(proto.renewAddLock.call(c, G)).resolves.toBe('not-held');
    expect(c.delivery.renewAddLock).not.toHaveBeenCalled();
  });

  it('says lost when the server answers the acquisition is gone, and unanswered on silence', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(proto.renewAddLock.call(ctx('t1', false), G)).resolves.toBe('lost');
    await expect(proto.renewAddLock.call(ctx('t1', undefined), G)).resolves.toBe('unanswered');
  });
});
