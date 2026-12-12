/**
 * An unnamed group is drawn by its members' first names on every surface that names a conversation
 * - the list and its search, the header, a notification, the share sheet - because all of them read
 * `resolveConversationListPresentation` (docs/wiki/frontend/modules/chat.md#one-new-discussion-panel).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

// The label asks each member's profile once; the names here are seeded, so nothing is fetched.
vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  resolveUserDisplayName: async () => null,
}));
import { m } from '$lib/paraglide/messages';
import { resolveConversationListPresentation } from './conversations';
import { bindGroupTreeReader, refreshGroupTreeMembers } from './groupTreeMembers';
import { seedUserDisplayName } from '$lib/utils/users/displayName';

const GROUP = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

/** Binds a session that holds every group, answering reads with `read`. */
function bindHeld(read: (groupId: string) => Promise<string[]>): void {
  bindGroupTreeReader({ holds: () => true, read });
}

afterEach(() => bindGroupTreeReader(null));

const present = (name: string) =>
  resolveConversationListPresentation(
    { id: GROUP, name, contactName: GROUP, conversationType: 'group', nameAt: null },
    'me'
  ).displayName;

describe('an unnamed group', () => {
  it('reads "Groupe" until its tree is read, then its members by first name', async () => {
    seedUserDisplayName('alice', 'Alice Martin', 'Alice');
    seedUserDisplayName('bob', 'Bob Durand', 'Bob');
    bindHeld(async () => ['me:d1', 'alice:d1', 'bob:d1']);

    expect(present('')).toBe(m.conversation_unnamed_group());
    await refreshGroupTreeMembers(GROUP, 'test');

    expect(present('')).toBe(m.group_default_name_two({ first: 'Alice', second: 'Bob' }));
    // A row that only knows its id, as a newcomer's placeholder does, is unnamed too.
    expect(present(GROUP)).toBe(m.group_default_name_two({ first: 'Alice', second: 'Bob' }));
  });

  it('flags the group unnamed BEFORE its tree is read, so a row built early still draws faces later', async () => {
    bindHeld(async () => ['me:d1', 'alice:d1']);
    const early = resolveConversationListPresentation(
      { id: GROUP, name: '', contactName: GROUP, conversationType: 'group', nameAt: null },
      'me'
    );
    expect(early.displayName).toBe(m.conversation_unnamed_group());
    expect(early.unnamedGroup).toBe(true);
  });

  it('never covers a name the group was given', async () => {
    bindHeld(async () => ['me:d1', 'alice:d1']);
    await refreshGroupTreeMembers(GROUP, 'test');
    expect(present('Projet Canari')).toBe('Projet Canari');
    const named = resolveConversationListPresentation(
      {
        id: GROUP,
        name: 'Projet Canari',
        contactName: GROUP,
        conversationType: 'group',
        nameAt: null,
      },
      'me'
    );
    expect(named.unnamedGroup).toBeUndefined();
  });

  it('keeps "Groupe" when the viewer is alone in it', async () => {
    bindHeld(async () => ['me:d1', 'me:d2']);
    await refreshGroupTreeMembers(GROUP, 'test');
    expect(present('')).toBe(m.conversation_unnamed_group());
  });
});

describe('a stale member name stored by an older build', () => {
  const presentRow = (name: string, nameAt: number | null = null, fallbackDisplayName?: string) =>
    resolveConversationListPresentation(
      {
        id: GROUP,
        name,
        contactName: GROUP,
        conversationType: 'group',
        nameAt,
        fallbackDisplayName,
      },
      'me'
    ).displayName;
  const expected = () => m.group_default_name_two({ first: 'Alice', second: 'Bob' });

  async function seedTree(): Promise<void> {
    seedUserDisplayName('alice', 'Alice Martin', 'Alice');
    seedUserDisplayName('bob', 'Bob Durand', 'Bob');
    bindHeld(async () => ['me:d1', 'alice:d1', 'bob:d1']);
    await refreshGroupTreeMembers(GROUP, 'test');
  }

  it('is replaced by the tree label when it is the inviter full name, id or first name', async () => {
    await seedTree();
    expect(presentRow('Alice Martin')).toBe(expected());
    expect(presentRow('alice')).toBe(expected());
    expect(presentRow('  ALICE  ')).toBe(expected());
  });

  it('is kept when a frame dated it, whatever it says', async () => {
    await seedTree();
    expect(presentRow('Alice Martin', 1700000000000)).toBe('Alice Martin');
  });

  it('never filters the resolved fallback label: it is no stored name', async () => {
    await seedTree();
    // A label this code resolved earlier is not a row's stored name, whatever it spells.
    expect(presentRow('', null, 'Alice')).toBe('Alice');
  });

  it("keeps an undated name that is no member's", async () => {
    await seedTree();
    expect(presentRow('Projet Canari')).toBe('Projet Canari');
  });
});
