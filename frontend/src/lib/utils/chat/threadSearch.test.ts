import { describe, expect, it } from 'vitest';
import { channelSearchMatches, isSearchHit } from './threadSearch';
import type { ChatMessage } from '$lib/types';

function row(id: string, content: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id, senderId: 'a', content, timestamp: new Date(1000), isOwn: false, ...extra };
}

describe('channelSearchMatches', () => {
  const same = (c: string) => c;

  it('matches a real message by its folded text', () => {
    expect(channelSearchMatches([row('1', 'Salut Jolan')], 'jolan', same)).toEqual([
      { id: '1', ts: 1000 },
    ]);
  });

  it('never returns a system line, whatever the query (owner, 2026-12-10)', () => {
    const device = row('d', 'Jolan a ajouté un appareil', { senderId: 'system', isSystem: true });
    const real = row('r', 'jolan est là');
    expect(channelSearchMatches([device, real], 'jolan', same).map((m) => m.id)).toEqual(['r']);
  });

  it('falls back to the raw content when the preview cannot read it', () => {
    const boom = () => {
      throw new Error('not an envelope');
    };
    expect(channelSearchMatches([row('1', 'plain jolan')], 'jolan', boom)).toHaveLength(1);
  });
});

describe('isSearchHit - a group conversation (stored rows, not channel pages)', () => {
  // A stored row has no `isSystem` flag: the system SENDER is the durable form of a notice.
  const preview = (c: string) => c;
  const stored = [
    { id: 'm1', senderId: 'system', content: 'Jolan a ajouté Léa' },
    { id: 'm2', senderId: 'system', content: 'Jolan a retiré Léa' },
    { id: 'm3', senderId: 'jolan', content: 'je l’ai ajouté au drive' },
    { id: 'm4', senderId: 'jolan', content: 'ajouté puis supprimé', isDeleted: true },
  ];

  it('only the real message matches a word the membership lines also hold', () => {
    const hits = stored.filter((m) => isSearchHit(m, 'ajoute', preview)).map((m) => m.id);
    expect(hits).toEqual(['m3']);
  });

  it('a removal line is not a hit either', () => {
    expect(stored.filter((m) => isSearchHit(m, 'retire', preview))).toEqual([]);
  });
});
