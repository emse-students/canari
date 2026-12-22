// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { selfTreeIsMine, selfTreeState } from './selfThreadTree';

const mls = (read: () => Promise<string[]>, held = ['g-1']) => ({
  getGroupMemberIdentities: vi.fn(read),
  getLocalGroups: () => held,
});

describe("selfTreeState - a self conversation is decided from the MLS group's own members", () => {
  it("confirms a group whose every leaf is this account's", async () => {
    expect(
      await selfTreeState(
        mls(async () => ['me:a', 'me:b']),
        'g-1',
        'me'
      )
    ).toBe('mine');
    expect(
      await selfTreeIsMine(
        mls(async () => ['me:a']),
        'g-1',
        'me'
      )
    ).toBe(true);
  });

  it('refuses a group holding any other member, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      await selfTreeState(
        mls(async () => ['me:a', 'other:x']),
        'g-1',
        'me'
      )
    ).toBe('foreign');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not confirm a group it cannot read, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = mls(async () => {
      throw new Error('boom');
    });
    expect(await selfTreeState(failing, 'g-1', 'me')).toBe('unreadable');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('says nothing for a group not installed here yet (its Welcome is on its way)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const m = mls(async () => ['me:a'], []);
    expect(await selfTreeState(m, 'g-1', 'me')).toBe('not_held');
    expect(m.getGroupMemberIdentities).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
