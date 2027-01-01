// @vitest-environment happy-dom
import {
  endStateIntent,
  pendingStateIntents,
  saveStateIntent,
  type StateWriteIntent,
} from './stateIntentJournal';
import { stateChannelIdOf } from './stateScope';

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const REC = stateChannelIdOf({ kind: 'community', workspaceId: WS });

const intent = (sessionId: string): StateWriteIntent => ({
  kind: 'community',
  counter: 1,
  sessionId,
  basedOnPlainRev: 0,
  originHint: 'authored',
  nonce: 'n',
  ciphertext: 'c',
  signature: 's',
  phase: 'sealed',
});

beforeEach(() => localStorage.clear());

describe('the intent journal is compare-and-set on the session', () => {
  it('ends only the intent of the session the caller holds', () => {
    saveStateIntent('alice', WS, REC, intent('s2'));
    endStateIntent('alice', WS, REC, 's1');
    expect(pendingStateIntents('alice')).toHaveLength(1);
    endStateIntent('alice', WS, REC, 's2');
    expect(pendingStateIntents('alice')).toEqual([]);
  });

  it('never overwrites the intent of another session, and advances its own', () => {
    expect(saveStateIntent('alice', WS, REC, intent('s1'))).toBe(true);
    expect(saveStateIntent('alice', WS, REC, intent('s2'))).toBe(false);
    expect(saveStateIntent('alice', WS, REC, { ...intent('s1'), phase: 'put' })).toBe(true);
    expect(pendingStateIntents('alice')[0].intent).toMatchObject({ sessionId: 's1', phase: 'put' });
  });

  it('keeps a nickname intent with its isReset column, and drops one with a malformed isReset', () => {
    const MEMBER = '7c1d2e3f-0a1b-4c5d-8e9f-0123456789ab';
    const NICK = stateChannelIdOf({ kind: 'nickname', workspaceId: WS, memberId: MEMBER });
    expect(
      saveStateIntent('alice', WS, NICK, { ...intent('s1'), kind: 'nickname', isReset: true })
    ).toBe(true);
    expect(pendingStateIntents('alice')[0].intent).toMatchObject({
      kind: 'nickname',
      isReset: true,
    });
    saveStateIntent('alice', WS, NICK, {
      ...intent('s1'),
      kind: 'nickname',
      isReset: 'yes' as never,
    });
    expect(pendingStateIntents('alice')).toEqual([]);
    // A nickname intent with NO isReset is malformed too: the PUT must never default it to false.
    saveStateIntent('alice', WS, NICK, { ...intent('s1'), kind: 'nickname' });
    expect(pendingStateIntents('alice')).toEqual([]);
  });
});
