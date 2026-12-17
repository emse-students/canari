// @vitest-environment happy-dom
import {
  forgetStateSeedNotes,
  noteOpenedStateSession,
  notedStateSessionIds,
} from './stateSeedNotes';
import { stateChannelIdOf } from './stateScope';

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const REC = stateChannelIdOf({ kind: 'community', workspaceId: WS });
const REC2 = stateChannelIdOf({ kind: 'roles', workspaceId: WS });

beforeEach(() => localStorage.clear());

describe('the note of which state session a record is read from', () => {
  it('keeps one session per record: a newer counter replaces the older, which is then ordinary', () => {
    expect(noteOpenedStateSession('alice', WS, REC, { counter: 1, sessionId: 's1' })).toBeNull();
    expect(noteOpenedStateSession('alice', WS, REC, { counter: 2, sessionId: 's2' })).toBe('s1');
    expect([...notedStateSessionIds('alice')]).toEqual(['s2']);
  });

  it('never goes backwards', () => {
    noteOpenedStateSession('alice', WS, REC, { counter: 5, sessionId: 's5' });
    expect(noteOpenedStateSession('alice', WS, REC, { counter: 4, sessionId: 's4' })).toBeNull();
    expect([...notedStateSessionIds('alice')]).toEqual(['s5']);
  });

  it('is per record and per account, and forgotten with the community', () => {
    noteOpenedStateSession('alice', WS, REC, { counter: 1, sessionId: 'a' });
    noteOpenedStateSession('alice', WS, REC2, { counter: 1, sessionId: 'b' });
    noteOpenedStateSession('bob', WS, REC, { counter: 1, sessionId: 'c' });
    expect([...notedStateSessionIds('alice')].sort()).toEqual(['a', 'b']);
    forgetStateSeedNotes('alice', WS);
    expect([...notedStateSessionIds('alice')]).toEqual([]);
    expect([...notedStateSessionIds('bob')]).toEqual(['c']);
  });

  it('refuses a text that is not a state record', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(
      noteOpenedStateSession('alice', WS, 'chan-1', { counter: 1, sessionId: 'x' })
    ).toBeNull();
    expect(notedStateSessionIds('alice').size).toBe(0);
    warn.mockRestore();
  });
});
