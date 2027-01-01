import type { OpenedNicknames } from './openedNicknames';
import { authorizeOpenedNicknames, readCommunityModerators } from './nicknameAuthority';

vi.mock('$lib/services/ChannelService', () => ({
  channelService: { getWorkspaceDetailById: vi.fn() },
}));

/**
 * Who may have written a sealed nickname record (N4 preparation): the member resetting, a current
 * moderator, or the erased marker; everything else is refused, and an unreadable moderator list fails
 * closed.
 */

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const M_BOB = '11111111-1111-4111-8111-111111111111';
const ids = [{ userId: 'bob', memberId: M_BOB }];
const record = (minterUserId: string, isReset: boolean) =>
  new Map([
    [M_BOB, { nickname: isReset ? null : 'Cap', basedOnPlainRev: 1, minterUserId, isReset }],
  ]) as OpenedNicknames;
const mods =
  (...u: string[]) =>
  async () =>
    new Set(u);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

describe('authorizeOpenedNicknames', () => {
  it('keeps a reset the member wrote about themselves, without asking who moderates', async () => {
    const getModerators = vi.fn();
    const kept = await authorizeOpenedNicknames(WS, record('bob', true), ids, getModerators);
    expect(kept.size).toBe(1);
    expect(getModerators).not.toHaveBeenCalled();
  });

  it('refuses a member naming THEMSELVES (a self-write is a reset only)', async () => {
    // MUTATION: dropping the isReset test from the self rule keeps this record and fails here.
    const kept = await authorizeOpenedNicknames(WS, record('bob', false), ids, mods());
    expect(kept.size).toBe(0);
  });

  it('keeps a current moderator, whatever they wrote', async () => {
    expect((await authorizeOpenedNicknames(WS, record('mod', false), ids, mods('mod'))).size).toBe(
      1
    );
    expect((await authorizeOpenedNicknames(WS, record('mod', true), ids, mods('mod'))).size).toBe(
      1
    );
  });

  it('refuses a minter who is no longer (or never was) a moderator, and accuses it', async () => {
    // MUTATION: accepting any minter fails here (the demoted writer's record would name people).
    const kept = await authorizeOpenedNicknames(WS, record('demoted', false), ids, mods('mod'));
    expect(kept.size).toBe(0);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('ACCUSATION'));
  });

  it('refuses a third member resetting someone else', async () => {
    expect((await authorizeOpenedNicknames(WS, record('eve', true), ids, mods('mod'))).size).toBe(
      0
    );
  });

  it('fails closed when the moderators cannot be read', async () => {
    expect(
      (await authorizeOpenedNicknames(WS, record('mod', false), ids, async () => null)).size
    ).toBe(0);
    const throwing = async () => {
      throw new Error('down');
    };
    expect((await authorizeOpenedNicknames(WS, record('mod', false), ids, throwing)).size).toBe(0);
  });

  it('vouches for an erased minter by the endorsement alone', async () => {
    expect((await authorizeOpenedNicknames(WS, record('[deleted]', false), ids, mods())).size).toBe(
      1
    );
  });

  it('drops a record of a member the list does not name, and reads moderators once at most', async () => {
    const two = new Map([
      ...record('mod', false),
      [
        '22222222-2222-4222-8222-222222222222',
        { nickname: 'X', basedOnPlainRev: 1, minterUserId: 'mod', isReset: false },
      ],
    ]) as OpenedNicknames;
    const getModerators = vi.fn(mods('mod'));
    const kept = await authorizeOpenedNicknames(WS, two, ids, getModerators);
    expect([...kept.keys()]).toEqual([M_BOB]);
    expect(getModerators).toHaveBeenCalledTimes(1);
  });
});

describe('readCommunityModerators', () => {
  it('counts a role holding channel.moderate, channel.manage or workspace.manage, and nobody else', async () => {
    const { channelService } = await import('$lib/services/ChannelService');
    vi.mocked(channelService.getWorkspaceDetailById).mockResolvedValue({
      members: [
        { userId: 'Mod', roleIds: ['r1'] },
        { userId: 'adm', roleIds: ['r2'] },
        { userId: 'bob', roleIds: ['r3'] },
        { userId: 'none' },
      ],
      roles: [
        { id: 'r1', name: 'a', permissions: ['channel.moderate'] },
        { id: 'r2', name: 'b', permissions: ['workspace.manage'] },
        { id: 'r3', name: 'c', permissions: ['channel.send'] },
      ],
    } as never);
    expect([...((await readCommunityModerators(WS)) ?? [])].sort()).toEqual(['adm', 'mod']);
  });

  it('answers null, with a warning, when the read fails', async () => {
    const { channelService } = await import('$lib/services/ChannelService');
    vi.mocked(channelService.getWorkspaceDetailById).mockRejectedValue(new Error('down'));
    expect(await readCommunityModerators(WS)).toBeNull();
    expect(console.warn).toHaveBeenCalled();
  });
});
