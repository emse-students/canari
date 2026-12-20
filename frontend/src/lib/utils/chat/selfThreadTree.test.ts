// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { selfTreeIsMine } from './selfThreadTree';

const mls = (read: () => Promise<string[]>) => ({ getGroupMemberIdentities: vi.fn(read) });

describe("selfTreeIsMine - a self conversation is decided from the MLS group's own members", () => {
  it("confirms a group whose every leaf is this account's", async () => {
    expect(
      await selfTreeIsMine(
        mls(async () => ['me:a', 'me:b']),
        'g-1',
        'me'
      )
    ).toBe(true);
  });

  it('refuses a group holding any other member, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      await selfTreeIsMine(
        mls(async () => ['me:a', 'other:x']),
        'g-1',
        'me'
      )
    ).toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not confirm a group it cannot read, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = mls(async () => {
      throw new Error('not held here');
    });
    expect(await selfTreeIsMine(failing, 'g-1', 'me')).toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
