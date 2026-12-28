import { describe, expect, it } from 'vitest';
import {
  applyConversationKind,
  type ConversationKindReading,
  directKind,
  isKindRewriteError,
  kindToParts,
  readingFromParts,
} from './conversationKind';
import { directTreeShape } from './leafIdentity';

const shapeOf = (leaves: string[]) => directTreeShape(leaves, 'me');

describe('the conversation-kind boundary form', () => {
  it('sorts and canonicalises a direct kind exactly as Rust does', () => {
    expect(kindToParts(directKind('Bob', 'ME'))).toEqual(['direct', 'bob', 'me']);
    expect(kindToParts({ kind: 'group' })).toEqual(['group']);
  });

  it('reads every shape Rust writes, and claims nothing from any other', () => {
    expect(readingFromParts([])).toEqual({ state: 'absent' });
    expect(readingFromParts(['group'])).toEqual({ state: 'group' });
    expect(readingFromParts(['direct', 'a', 'b'])).toEqual({ state: 'direct', users: ['a', 'b'] });
    expect(readingFromParts(['unreadable'])).toEqual({ state: 'unreadable' });
    expect(readingFromParts(['direct', 'a'])).toEqual({ state: 'unreadable' });
  });
});

describe('applyConversationKind: the tree read next to the signed marker', () => {
  const twoPeople = shapeOf(['me:d1', 'bob:d1']);

  it('no marker is a LEGACY group: the tree alone decides, absence never means group', () => {
    expect(applyConversationKind(twoPeople, { state: 'absent' }, 'me')).toEqual({
      state: 'confirmed',
      peer: 'bob',
    });
    expect(applyConversationKind(twoPeople, { state: 'unreadable' }, 'me')).toEqual({
      state: 'confirmed',
      peer: 'bob',
    });
    expect(applyConversationKind(shapeOf(['me:d1']), { state: 'absent' }, 'me')).toEqual({
      state: 'incomplete',
    });
  });

  it('a signed group is a group whatever the tree holds: the two-person group flagged isGroup false', () => {
    for (const leaves of [['me:d1', 'bob:d1'], ['me:d1'], ['bob:d1'], []]) {
      expect(applyConversationKind(shapeOf(leaves), { state: 'group' }, 'me')).toEqual({
        state: 'third-party',
      });
    }
  });

  it('a signed direct naming this account and the tree peer is confirmed', () => {
    expect(
      applyConversationKind(twoPeople, { state: 'direct', users: ['bob', 'me'] }, 'ME')
    ).toEqual({ state: 'confirmed', peer: 'bob' });
  });

  it('a direct marker the tree contradicts, or that does not name this account, is a group', () => {
    const marker: ConversationKindReading = { state: 'direct', users: ['bob', 'me'] };
    expect(applyConversationKind(shapeOf(['me:d1', 'carol:d1']), marker, 'me')).toEqual({
      state: 'third-party',
    });
    expect(applyConversationKind(shapeOf(['me:d1', 'bob:d1', 'carol:d1']), marker, 'me')).toEqual({
      state: 'third-party',
    });
    expect(
      applyConversationKind(twoPeople, { state: 'direct', users: ['bob', 'carol'] }, 'me')
    ).toEqual({ state: 'third-party' });
  });

  it('a direct marker over a tree missing a side stays incomplete, unless it names someone else', () => {
    const marker: ConversationKindReading = { state: 'direct', users: ['bob', 'me'] };
    expect(applyConversationKind(shapeOf(['me:d1']), marker, 'me')).toEqual({
      state: 'incomplete',
    });
    expect(applyConversationKind(shapeOf(['bob:d1']), marker, 'me')).toEqual({
      state: 'incomplete',
      lone: 'bob',
    });
    expect(applyConversationKind(shapeOf(['carol:d1']), marker, 'me')).toEqual({
      state: 'third-party',
    });
  });
});

describe('isKindRewriteError', () => {
  it('recognises the engine token in an Error or a string, and nothing else', () => {
    expect(isKindRewriteError(new Error('CONVERSATION_KIND_REWRITE: same-epoch refusal g1'))).toBe(
      true
    );
    expect(isKindRewriteError('x CONVERSATION_KIND_REWRITE: y')).toBe(true);
    expect(isKindRewriteError(new Error('GROUP_ALREADY_HELD: g1'))).toBe(false);
    expect(isKindRewriteError(undefined)).toBe(false);
  });
});
