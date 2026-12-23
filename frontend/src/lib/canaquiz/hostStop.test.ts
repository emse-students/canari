import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

import { endThenLeave } from './hostStop';

describe('endThenLeave', () => {
  it('leaves once the server accepted the end', async () => {
    const leave = vi.fn().mockResolvedValue(undefined);
    expect(await endThenLeave(async () => true, leave)).toBe(true);
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('stays on the game when the end was refused', async () => {
    const leave = vi.fn().mockResolvedValue(undefined);
    expect(await endThenLeave(async () => false, leave)).toBe(false);
    expect(leave).not.toHaveBeenCalled();
  });
});
