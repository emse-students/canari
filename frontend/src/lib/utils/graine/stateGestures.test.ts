import {
  sealRoleLabelsState,
  sealSalonState,
  sealCommunityState,
  sealNicknameState,
  resealNicknameAfterEnd,
} from './stateGestures';
import { resetWantedNicknames } from './wantedNicknames';

const write = vi.fn(async () => 'confirmed');
vi.mock('./stateWriter', () => ({
  writeStateRecord: (...a: unknown[]) => write(...(a as [])),
  setNicknameIntentEndedListener: vi.fn(),
}));

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';

describe('the state gestures', () => {
  beforeEach(() => {
    write.mockClear();
    resetWantedNicknames();
  });

  it('seals the labels and the revision the label write answered with', () => {
    sealRoleLabelsState(WS, { r1: 'Bureau' }, 7);
    expect(write).toHaveBeenCalledWith({
      workspaceId: WS,
      scope: { kind: 'roles', workspaceId: WS },
      content: { kind: 'roles', labels: { r1: 'Bureau' } },
      basedOnPlainRev: 7,
    });
  });

  it('seals a salon name under the salon scope at the revision given (0 for a creation)', () => {
    sealSalonState(WS, 'c1', 'general', 3);
    expect(write).toHaveBeenCalledWith({
      workspaceId: WS,
      scope: { kind: 'salon', channelId: 'c1' },
      content: { kind: 'salon', name: 'general' },
      basedOnPlainRev: 3,
    });
  });

  it('seals a community creation at revision 0', () => {
    sealCommunityState(WS, 'BDE', 'bde');
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ basedOnPlainRev: 0 }));
  });

  it('seals a nickname at the revision and member the plaintext write answered with', () => {
    const MEMBER = '7c1d2e3f-0a1b-4c5d-8e9f-0123456789ab';
    sealNicknameState(WS, MEMBER.toUpperCase(), 'Cap', 5);
    sealNicknameState(WS, MEMBER, null, 6);
    expect(write).toHaveBeenNthCalledWith(1, {
      workspaceId: WS,
      scope: { kind: 'nickname', workspaceId: WS, memberId: MEMBER },
      content: { kind: 'nickname', nickname: 'Cap' },
      basedOnPlainRev: 5,
    });
    expect(write).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ content: { kind: 'nickname', nickname: null } })
    );
  });

  it('seals nothing from an answer that names no member or no revision (never a guessed 0)', () => {
    sealNicknameState(WS, undefined, 'Cap', 5);
    sealNicknameState(WS, '7c1d2e3f-0a1b-4c5d-8e9f-0123456789ab', 'Cap', undefined);
    expect(write).not.toHaveBeenCalled();
  });
});

describe('a newer nickname edit that met an unended earlier write (N4 preparation)', () => {
  const MEMBER = '7c1d2e3f-0a1b-4c5d-8e9f-0123456789ab';
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  beforeEach(() => {
    write.mockReset();
    write.mockResolvedValue('confirmed' as never);
    resetWantedNicknames();
  });

  it('is sealed from the LATEST answer once the earlier write ends, and only once', async () => {
    write
      .mockResolvedValueOnce('earlier-unended' as never)
      .mockResolvedValueOnce('earlier-unended' as never);
    sealNicknameState(WS, MEMBER, 'First', 5);
    sealNicknameState(WS, MEMBER, 'Second', 6);
    await settle();
    expect(write).toHaveBeenCalledTimes(2);
    write.mockResolvedValueOnce('confirmed' as never);
    await resealNicknameAfterEnd('u1', WS, MEMBER);
    // MUTATION: keeping the FIRST answer (not replacing the wanted one) seals 'First' here.
    expect(write).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: { kind: 'nickname', nickname: 'Second' },
        basedOnPlainRev: 6,
      })
    );
    write.mockClear();
    await resealNicknameAfterEnd('u1', WS, MEMBER);
    expect(write).not.toHaveBeenCalled();
  });

  it("does NOT seal again when the ending intent is the wanted write's OWN (retry-later)", async () => {
    // The writer kept this write's own intent: the resume owns it, a second write would double it.
    // MUTATION: keeping the entry on retry-later makes the end below write a second time.
    write.mockResolvedValueOnce('retry-later' as never);
    sealNicknameState(WS, MEMBER, 'Cap', 5);
    await settle();
    write.mockClear();
    await resealNicknameAfterEnd('u1', WS, MEMBER);
    expect(write).not.toHaveBeenCalled();
  });

  it('is forgotten after any outcome but earlier-unended (a win, a loss, a refusal)', async () => {
    for (const outcome of ['confirmed', 'lost', 'refused']) {
      write.mockResolvedValueOnce(outcome as never);
      sealNicknameState(WS, MEMBER, 'Cap', 5);
      await settle();
      write.mockClear();
      await resealNicknameAfterEnd('u1', WS, MEMBER);
      expect(write).not.toHaveBeenCalled();
    }
  });

  it('an end heard WHILE the wanted write is in flight is acted on once, when it answers earlier-unended (queue ordering)', async () => {
    let answer: (v: string) => void = () => {};
    write.mockReturnValueOnce(new Promise((r) => (answer = r as never)) as never);
    sealNicknameState(WS, MEMBER, 'Cap', 5);
    await settle();
    // The earlier write ends between the writer's check and its answer: no second write may start
    // beside the one in flight, and the end must not be lost either.
    await resealNicknameAfterEnd('u1', WS, MEMBER);
    await resealNicknameAfterEnd('u1', WS, MEMBER);
    expect(write).toHaveBeenCalledTimes(1);
    write.mockResolvedValueOnce('confirmed' as never);
    answer('earlier-unended');
    await settle();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('a write that ends with no wanted nickname waiting seals nothing', async () => {
    await resealNicknameAfterEnd('u1', WS, MEMBER);
    expect(write).not.toHaveBeenCalled();
  });
});
