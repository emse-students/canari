import type { OpenedNicknames } from './openedNicknames';
import { authorizeOpenedNicknames, readCommunityRoster } from './nicknameAuthority';
import { heldCommunityRoster, resetCommunityRoster, type CommunityRoster } from './communityRoster';

vi.mock('$lib/services/ChannelService', () => ({
  channelService: { getWorkspaceDetailById: vi.fn() },
}));

/**
 * Who may have written a sealed nickname record (N4 preparation), judged by the ENDORSED sender:
 * the member resetting, a current moderator, or a sender who is no longer a member (it stands); a
 * current member with no grant is accused; an unknown roster applies nothing, at warn.
 */

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const M_BOB = '11111111-1111-4111-8111-111111111111';
const ids = [{ userId: 'bob', memberId: M_BOB }];
const record = (minterUserId: string, isReset: boolean) =>
  new Map([
    [M_BOB, { nickname: isReset ? null : 'Cap', basedOnPlainRev: 1, minterUserId, isReset }],
  ]) as OpenedNicknames;
const roster = (mods: string[], members: string[]): CommunityRoster => ({
  moderators: new Set(mods),
  members: new Set(members),
});
const ROSTER = roster(['mod'], ['mod', 'bob', 'demoted', 'eve']);
const rosterOf = (r: CommunityRoster | null) => async () => r;

beforeEach(() => {
  resetCommunityRoster();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

describe('authorizeOpenedNicknames', () => {
  it('keeps a reset the member wrote about themselves, without asking for the roster', async () => {
    const getRoster = vi.fn();
    const kept = await authorizeOpenedNicknames(WS, record('bob', true), ids, getRoster);
    expect(kept.size).toBe(1);
    expect(getRoster).not.toHaveBeenCalled();
  });

  it('refuses a member naming THEMSELVES (a self-write is a reset only)', async () => {
    // MUTATION: dropping the isReset test from the self rule keeps this record and fails here.
    const kept = await authorizeOpenedNicknames(WS, record('bob', false), ids, rosterOf(ROSTER));
    expect(kept.size).toBe(0);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('demoted or never granted'));
    expect(console.error).not.toHaveBeenCalled();
  });

  it('keeps a current moderator, whatever they wrote', async () => {
    for (const reset of [false, true]) {
      const kept = await authorizeOpenedNicknames(WS, record('mod', reset), ids, rosterOf(ROSTER));
      expect(kept.size).toBe(1);
    }
  });

  it('refuses, at WARN and not ERROR, a CURRENT member with no grant who is not that member resetting', async () => {
    // MUTATION: accepting any sender fails here (a demoted writer's record would name people).
    for (const sender of ['demoted', 'eve']) {
      const kept = await authorizeOpenedNicknames(WS, record(sender, false), ids, rosterOf(ROSTER));
      expect(kept.size).toBe(0);
    }
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('demoted or never granted'));
    expect(console.error).not.toHaveBeenCalled();
  });

  it('against a HELD roster a no-grant verdict is not final: nothing is said as wrong and the member is reported stale', async () => {
    // MUTATION: deciding against a held roster refuses a writer promoted since it was read.
    const stale: string[] = [];
    const kept = await authorizeOpenedNicknames(WS, record('eve', false), ids, rosterOf(ROSTER), {
      held: true,
      onStale: (m) => stale.push(m),
    });
    expect(kept.size).toBe(0);
    expect(stale).toEqual([M_BOB]);
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('against a HELD roster an unknown roster and an unlisted writer are not judged either, merged as nothing', async () => {
    // MUTATION: judging them here erases (or lets stand) a record a fresh roster would decide.
    const stale: string[] = [];
    const options = { held: true, onStale: (m: string) => stale.push(m) };
    expect(
      (await authorizeOpenedNicknames(WS, record('mod', false), ids, rosterOf(null), options)).size
    ).toBe(0);
    expect(
      (await authorizeOpenedNicknames(WS, record('gone', false), ids, rosterOf(ROSTER), options))
        .size
    ).toBe(0);
    expect(stale).toEqual([M_BOB, M_BOB]);
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
    // A moderator the held roster knows is applied without a fresh read.
    expect(
      (await authorizeOpenedNicknames(WS, record('mod', false), ids, rosterOf(ROSTER), options))
        .size
    ).toBe(1);
  });

  it('lets a record STAND when its writer is no longer a member (a departed moderator), at info', async () => {
    // MUTATION: refusing a non-member sender drops an honest record of a moderator who has left.
    const kept = await authorizeOpenedNicknames(WS, record('gone', false), ids, rosterOf(ROSTER));
    expect(kept.size).toBe(1);
    expect(console.error).not.toHaveBeenCalled();
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining('no longer a member'));
  });

  it('judges the ENDORSED sender, so an erased minter skips nothing (the erased path)', async () => {
    // The reader hands the endorsed account, never the [deleted] marker: a still-member sender with
    // no grant is refused even though the row says the minter was erased...
    expect(
      (await authorizeOpenedNicknames(WS, record('eve', false), ids, rosterOf(ROSTER))).size
    ).toBe(0);
    // ... and an erased account, gone from the roster, stands.
    expect(
      (await authorizeOpenedNicknames(WS, record('erased-acct', false), ids, rosterOf(ROSTER))).size
    ).toBe(1);
    // An empty endorsed sender is never vouched for.
    expect(
      (await authorizeOpenedNicknames(WS, record('', false), ids, rosterOf(ROSTER))).size
    ).toBe(0);
  });

  it('an unknown roster applies nothing this read, warned at warn and never at error', async () => {
    for (const getRoster of [
      rosterOf(null),
      async () => undefined,
      async () => {
        throw new Error('down');
      },
    ]) {
      const kept = await authorizeOpenedNicknames(WS, record('mod', false), ids, getRoster);
      expect(kept.size).toBe(0);
    }
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('roster'));
    expect(console.error).not.toHaveBeenCalled();
    // The next read retries: the same record is applied once the roster is known.
    expect(
      (await authorizeOpenedNicknames(WS, record('mod', false), ids, rosterOf(ROSTER))).size
    ).toBe(1);
  });

  it('drops a record of a member the list does not name, and asks for the roster once at most', async () => {
    const two = new Map([
      ...record('mod', false),
      [
        '22222222-2222-4222-8222-222222222222',
        { nickname: 'X', basedOnPlainRev: 1, minterUserId: 'mod', isReset: false },
      ],
    ]) as OpenedNicknames;
    const getRoster = vi.fn(rosterOf(ROSTER));
    const kept = await authorizeOpenedNicknames(WS, two, ids, getRoster);
    expect([...kept.keys()]).toEqual([M_BOB]);
    expect(getRoster).toHaveBeenCalledTimes(1);
  });
});

describe('readCommunityRoster', () => {
  it('holds the members and the holders of channel.moderate, channel.manage or workspace.manage', async () => {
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
    const got = await readCommunityRoster(WS);
    expect([...(got?.moderators ?? [])].sort()).toEqual(['adm', 'mod']);
    expect([...(got?.members ?? [])].sort()).toEqual(['adm', 'bob', 'mod', 'none']);
    // Reading does not hold: the list read that asked holds it once it is still current.
    expect(heldCommunityRoster(WS)).toBeUndefined();
  });

  it('answers null, holds nothing and warns when the read fails', async () => {
    const { channelService } = await import('$lib/services/ChannelService');
    vi.mocked(channelService.getWorkspaceDetailById).mockRejectedValue(new Error('down'));
    expect(await readCommunityRoster(WS)).toBeNull();
    expect(heldCommunityRoster(WS)).toBeUndefined();
    expect(console.warn).toHaveBeenCalled();
  });
});
