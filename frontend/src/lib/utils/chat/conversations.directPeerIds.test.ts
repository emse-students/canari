/**
 * The restore asks for every person the list names in ONE request (`primeIdentities`). This is the
 * list it asks with: the peers of the direct rows and the reader (Notes), never a group or a salon.
 */
import { describe, it, expect } from 'vitest';
import type { Conversation } from '$lib/types';
// Drawing a presentation may start a name lookup; this test is about the ids, not the answers.
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async () => new Response('{}', { status: 500 })),
}));

import { directPeerIdsOf } from './conversations';

const ME = '00000000-0000-4000-8000-00000000000a';
const ALICE = '00000000-0000-4000-8000-0000000000b1';

function row(partial: Partial<Conversation> & { id: string }): Conversation {
  return { name: partial.id, contactName: '', messages: [], ...partial } as Conversation;
}

describe('directPeerIdsOf', () => {
  it('names the peer of a direct row once, the reader for Notes, and nobody for a group or a salon', () => {
    const ids = directPeerIdsOf(
      [
        row({ id: 'g1', conversationType: 'direct', directPeerId: ALICE.toUpperCase() }),
        row({ id: 'g2', conversationType: 'direct', directPeerId: ALICE }),
        row({ id: 'g3', conversationType: 'self' }),
        row({ id: 'g4', conversationType: 'group', name: 'Les potes' }),
        row({ id: 'channel_00000000-0000-4000-8000-0000000000c1' }),
      ],
      ME
    );

    expect(ids.sort()).toEqual([ALICE, ME].sort());
  });
});
