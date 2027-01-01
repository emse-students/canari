import { describe, expect, it } from 'vitest';
import { buildConversationRow, restoredConversationRow, toConversationMeta } from './conversations';
import type { Conversation } from '$lib/types';
import type { ConversationMeta } from '$lib/db';

/**
 * A DATED PICTURE IS NOT A SITE'S TO REPLACE, as a dated name is not (`groupImage.ts`): a rebuild
 * from the server's list carries an undated id (null for an encrypted picture), and must keep the
 * id, the key material and the date TOGETHER from the row it replaces.
 */
const REF = { key: '3'.repeat(64), iv: '4'.repeat(24), mimeType: 'image/jpeg', size: 77 };
const identity = {
  conversationType: 'group' as const,
  contactName: 'g1',
  displayName: 'Groupe',
};
const held = {
  id: 'g1',
  contactName: 'g1',
  name: 'Groupe',
  messages: [],
  lifecycle: 'active',
  mlsStateHex: null,
  unreadCount: 0,
  conversationType: 'group',
  imageMediaId: 'sealed-1',
  imageRef: REF,
  imageAt: 1_700_000_000_000,
} as Conversation;

describe('buildConversationRow - the group picture', () => {
  it('a rebuild from the server list (null id, no date) keeps the dated picture whole', () => {
    const row = buildConversationRow({
      id: 'g1',
      lifecycle: 'active',
      identity,
      imageMediaId: null,
      existing: held,
    });
    expect(row).toMatchObject({ imageMediaId: 'sealed-1', imageRef: REF, imageAt: held.imageAt });
  });

  it('a spec that dates the picture replaces it, key material included', () => {
    const next = { ...REF, key: '5'.repeat(64) };
    const row = buildConversationRow({
      id: 'g1',
      lifecycle: 'active',
      identity,
      imageMediaId: 'sealed-2',
      imageRef: next,
      imageAt: 1_700_000_001_000,
      existing: held,
    });
    expect(row).toMatchObject({ imageMediaId: 'sealed-2', imageRef: next });
  });

  it('an UNDATED picture the list changes loses the key material of the one it replaced', () => {
    const undated = { ...held, imageAt: undefined, imageRef: undefined, imageMediaId: 'pub-1' };
    const row = buildConversationRow({
      id: 'g1',
      lifecycle: 'active',
      identity,
      imageMediaId: 'pub-2',
      existing: { ...undated, imageRef: REF },
    });
    expect(row.imageMediaId).toBe('pub-2');
    expect(row.imageRef).toBeUndefined();
  });
});

describe('the stored row and the live row carry the picture both ways', () => {
  it('toConversationMeta writes the key material and the date', () => {
    expect(toConversationMeta('g1', held, 'me')).toMatchObject({
      imageRef: REF,
      imageAt: held.imageAt,
    });
  });

  it('a restore reads them back, and the live row wins when it holds a picture', () => {
    const meta = {
      id: 'g1',
      name: 'Groupe',
      lifecycle: 'active',
      updatedAt: 1,
      imageMediaId: 'sealed-1',
      imageRef: REF,
      imageAt: 5,
    } as ConversationMeta;
    expect(restoredConversationRow(meta, 'me')).toMatchObject({
      imageMediaId: 'sealed-1',
      imageRef: REF,
      imageAt: 5,
    });
    const live = restoredConversationRow(meta, 'me', {
      name: 'Groupe',
      imageMediaId: 'sealed-9',
      imageRef: { ...REF, key: '6'.repeat(64) },
      imageAt: 9,
      conversationType: 'group',
      directPeerId: undefined,
    });
    expect(live).toMatchObject({ imageMediaId: 'sealed-9', imageAt: 9 });
  });
});
