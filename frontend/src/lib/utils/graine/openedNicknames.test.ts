import {
  checkCarriedText,
  heldNicknameIdentity,
  noteNicknameIdentity,
  resetOpenedNicknames,
  resolveNickname,
  type OpenedNicknames,
} from './openedNicknames';

/** The rule that decides record or plaintext (sealed nicknames, N3), and the report comparison. */

const M1 = '11111111-1111-4111-8111-111111111111';
const opened = (nickname: string | null, basedOnPlainRev: number): OpenedNicknames =>
  new Map([[M1, { nickname, basedOnPlainRev }]]);
const entry = (over = {}) => ({ nickname: 'Plain', rev: 3, memberId: M1, ...over });

beforeEach(() => resetOpenedNicknames());

describe('resolveNickname', () => {
  it('the record wins at the revision and above, never below it', () => {
    expect(resolveNickname(entry(), opened('Sealed', 3))).toMatchObject({
      source: 'record',
      nickname: 'Sealed',
    });
    expect(resolveNickname(entry(), opened('Sealed', 9))).toMatchObject({ source: 'record' });
    expect(resolveNickname(entry(), opened('Sealed', 2))).toEqual({
      source: 'plaintext',
      nickname: 'Plain',
      why: 'record-behind',
    });
  });

  it('keeps the plaintext without a member id or revision, or without a record', () => {
    expect(resolveNickname(entry({ rev: undefined }), opened('S', 9))).toMatchObject({
      why: 'no-identity',
    });
    expect(resolveNickname(entry({ memberId: undefined }), opened('S', 9))).toMatchObject({
      why: 'no-identity',
    });
    expect(resolveNickname(entry(), new Map())).toMatchObject({ why: 'no-record' });
    expect(resolveNickname(entry(), undefined)).toMatchObject({ why: 'no-record' });
  });

  it('reads the member id in either case and flags a record unlike the plaintext of its own revision', () => {
    expect(resolveNickname(entry({ memberId: M1.toUpperCase() }), opened('Plain', 3))).toEqual({
      source: 'record',
      nickname: 'Plain',
      diverges: false,
    });
    expect(resolveNickname(entry(), opened(null, 3))).toEqual({
      source: 'record',
      nickname: null,
      diverges: true,
    });
  });
});

describe('checkCarriedText', () => {
  it('confirms an equal text, returns the device copy of an unequal one, and says why it cannot check', () => {
    expect(checkCarriedText('Sealed', entry(), opened('Sealed', 3))).toEqual({
      verdict: 'confirmed',
    });
    expect(checkCarriedText('Invented', entry(), opened('Sealed', 3))).toEqual({
      verdict: 'differs',
      recordNickname: 'Sealed',
    });
    expect(checkCarriedText('X', entry(), opened('Sealed', 1))).toEqual({
      verdict: 'unchecked',
      why: 'record-behind',
    });
    expect(checkCarriedText('X', entry(), undefined)).toEqual({
      verdict: 'unchecked',
      why: 'no-record',
    });
  });
});

describe('noteNicknameIdentity', () => {
  it('keeps the higher revision of a row, and replaces a different row', () => {
    noteNicknameIdentity('W', 'Bob', { memberId: M1, rev: 5 });
    noteNicknameIdentity('w', 'bob', { memberId: M1, rev: 4 });
    expect(heldNicknameIdentity('W', 'bob')).toEqual({ memberId: M1, rev: 5 });
    noteNicknameIdentity('w', 'bob', { memberId: 'other', rev: 1 });
    expect(heldNicknameIdentity('w', 'bob')).toEqual({ memberId: 'other', rev: 1 });
  });
});
