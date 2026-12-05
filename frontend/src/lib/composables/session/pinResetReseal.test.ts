/**
 * THE RE-SEAL AFTER A PIN RESET ELSEWHERE MOVES NOTHING BEFORE THE SERVER ACCEPTED THE NEW PIN
 * (owner, 2026-12-02, principle 2). Each refusal is an answer that leaves every store where it was;
 * only `ok` moves them, from the key held in memory to the one the new PIN derives from the new salt.
 */
import { describe, it, expect, vi } from 'vitest';
import { resealAfterResetElsewhere, type ResealSteps } from './pinResetReseal';
import type { PinCheckAnswer } from './pinUnlock';

function steps(
  over: Partial<ResealSteps> = {}
): ResealSteps & { reseal: ReturnType<typeof vi.fn>; recordSalt: ReturnType<typeof vi.fn> } {
  return {
    pinRegistered: vi.fn(async () => true),
    fetchSalt: vi.fn(async () => 'new-salt'),
    computeVerifier: vi.fn(async (salt: string) => `verifier-under-${salt}`),
    checkPin: vi.fn(async (): Promise<PinCheckAnswer['status']> => 'ok'),
    deriveNewKey: vi.fn(async (salt: string) => `key-under-${salt}`),
    currentKey: () => 'old-key-in-memory',
    reseal: vi.fn(async () => {}),
    recordSalt: vi.fn(async () => {}),
    log: () => {},
    ...over,
  } as ResealSteps & { reseal: ReturnType<typeof vi.fn>; recordSalt: ReturnType<typeof vi.fn> };
}

describe('resealAfterResetElsewhere', () => {
  it('moves every store from the in-memory key to the new one, then records the new salt', async () => {
    const s = steps();
    expect(await resealAfterResetElsewhere(s)).toBe('resealed');
    expect(s.checkPin).toHaveBeenCalledWith('verifier-under-new-salt', 'new-salt');
    expect(s.reseal).toHaveBeenCalledWith('old-key-in-memory', 'key-under-new-salt');
    expect(s.recordSalt).toHaveBeenCalledWith('new-salt');
  });

  it('asks for no salt while no PIN is chosen - reading it would MINT one', async () => {
    const s = steps({ pinRegistered: vi.fn(async () => false) });
    expect(await resealAfterResetElsewhere(s)).toBe('pin_not_chosen');
    expect(s.fetchSalt).not.toHaveBeenCalled();
    expect(s.reseal).not.toHaveBeenCalled();
  });

  it.each([
    ['not-set', 'pin_not_chosen'],
    ['stale-salt', 'salt_moved'],
    ['mismatch', 'pin_mismatch'],
  ] as const)('a server answer of %s moves nothing (%s)', async (status, outcome) => {
    const s = steps({ checkPin: vi.fn(async () => status as PinCheckAnswer['status']) });
    expect(await resealAfterResetElsewhere(s)).toBe(outcome);
    expect(s.reseal).not.toHaveBeenCalled();
    expect(s.recordSalt).not.toHaveBeenCalled();
  });

  it('records no salt when the move itself throws - the stores are not under it', async () => {
    const s = steps({ reseal: vi.fn(async () => Promise.reject(new Error('interrupted'))) });
    await expect(resealAfterResetElsewhere(s)).rejects.toThrow('interrupted');
    expect(s.recordSalt).not.toHaveBeenCalled();
  });

  it('moves nothing when the new PIN derives the key the state is already under', async () => {
    const s = steps({ currentKey: () => 'key-under-new-salt' });
    expect(await resealAfterResetElsewhere(s)).toBe('not_needed');
    expect(s.reseal).not.toHaveBeenCalled();
    expect(s.recordSalt).toHaveBeenCalledWith('new-salt');
  });

  it('a failed salt record after a finished move is accused, never thrown', async () => {
    const log = vi.fn();
    const s = steps({ recordSalt: vi.fn(async () => Promise.reject(new Error('quota'))), log });
    expect(await resealAfterResetElsewhere(s)).toBe('resealed');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ERROR'));
  });
});
