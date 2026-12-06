/**
 * When a conversation BEGAN, and why the client cannot work it out for itself.
 *
 * The scrollback reaches BELOW this device's retention window by asking a member who kept more. A
 * group created INSIDE that window has nothing below it - but the messages alone can never say so,
 * because the oldest message a device holds is always strictly AFTER the group was created. So a
 * first contact and a device missing years of history are the same shape, and the first contact
 * asked, found nobody online to answer (the only other member being the person who had just
 * written), and told the reader no device could supply older messages.
 *
 * The group's creation instant is the fact that separates them. It comes from the server, it never
 * moves, and these tests pin the two things that make it usable: that an unusable value reads as
 * UNKNOWN rather than as zero, and that a row stored before this shipped is repaired rather than
 * left asking for ever.
 */
import type { Conversation } from '$lib/types';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import {
  ensureConversationForServerGroup,
  groupStartInstant,
  type ServerGroupRow,
} from './serverGroupConversation';

const GROUP_ID = 'e4c1f0aa-0000-4000-8000-000000000001';
const CREATED_ISO = '2026-09-21T00:00:00.000Z';
const CREATED_MS = Date.parse(CREATED_ISO);

/** A row already in the map for {@link GROUP_ID}, so the `existed` path is the one exercised. */
function held(over: Partial<Conversation> = {}): Map<string, Conversation> {
  return new Map([
    [
      GROUP_ID,
      {
        id: GROUP_ID,
        name: 'Amis',
        contactName: 'Amis',
        messages: [],
        lifecycle: 'active',
        mlsStateHex: null,
        conversationType: 'group',
        ...over,
      } as unknown as Conversation,
    ],
  ]);
}

function serverRow(over: Partial<ServerGroupRow> = {}): ServerGroupRow {
  return { groupId: GROUP_ID, name: 'Amis', isGroup: true, createdAt: CREATED_ISO, ...over };
}

async function sweep(conversations: Map<string, Conversation>, group: ServerGroupRow) {
  const saveConversation = vi.fn(async () => {});
  const outcome = await ensureConversationForServerGroup(group, {
    mlsService: {} as unknown as IMlsService,
    userId: 'u1',
    conversations,
    saveConversation,
    owedExits: new Set<string>(),
    log: vi.fn(),
  });
  return { outcome, saveConversation };
}

describe('groupStartInstant', () => {
  it('reads the instant the server sent', () => {
    expect(groupStartInstant({ createdAt: CREATED_ISO })).toBe(CREATED_MS);
  });

  it('answers UNDEFINED for anything unusable, which is what makes the caller ask', () => {
    // Undefined must not collapse onto 0. A zero would be below every window, so it would read as
    // "this group is older than anything you retain" - the exact opposite of "I do not know", and
    // it would suppress nothing while looking like a decision.
    //
    // NOT EVERY ABSURD STRING IS CAUGHT, AND IT DOES NOT HAVE TO BE: `Date.parse('0')` answers the
    // year 2000, which is below every window and therefore ASKS - the same thing `undefined` does.
    // What this guards is the direction, not the grammar of a date the server generates from a
    // timestamp column.
    for (const createdAt of [undefined, null, '', '   ', 'not-a-date']) {
      expect(groupStartInstant({ createdAt } as Pick<ServerGroupRow, 'createdAt'>)).toBeUndefined();
    }
  });
});

describe('the group start reaches a row that already exists', () => {
  it('writes it onto a row stored before this shipped, and persists it', async () => {
    // WITHOUT THIS THE FIX WOULD REACH ONLY NEW CONVERSATIONS. A device does not re-create rows it
    // already holds, so every conversation that existed before would ask for an impossible past for
    // ever. This sweep visits every active group on every connection, which makes it the one pass
    // that reaches them all.
    const conversations = held();
    const { outcome, saveConversation } = await sweep(conversations, serverRow());

    expect(outcome).toBe('existed');
    expect(conversations.get(GROUP_ID)?.startedAt).toBe(CREATED_MS);
    expect(saveConversation).toHaveBeenCalledWith(GROUP_ID);
  });

  it('leaves a row that already carries one alone, and writes nothing', async () => {
    // The value is a fixed fact about the group's row, so this is write-once. A save on every group
    // on every connection would be a write nobody needs and a line nobody reads.
    const conversations = held({ startedAt: CREATED_MS });
    const { saveConversation } = await sweep(conversations, serverRow());

    expect(conversations.get(GROUP_ID)?.startedAt).toBe(CREATED_MS);
    expect(saveConversation).not.toHaveBeenCalled();
  });

  it('leaves the row untouched when the server said nothing usable', async () => {
    const conversations = held();
    const { saveConversation } = await sweep(conversations, serverRow({ createdAt: null }));

    expect(conversations.get(GROUP_ID)?.startedAt).toBeUndefined();
    expect(saveConversation).not.toHaveBeenCalled();
  });

  it('writes it onto a placeholder row, which the list never relabels (sealed names, slice C)', async () => {
    // The list may still carry a name (an older server); it is not read for a group, so the row
    // keeps its id and only the start is written.
    const conversations = held({ name: GROUP_ID, contactName: GROUP_ID });
    await sweep(conversations, serverRow({ name: 'Nouveau nom' }));

    const row = conversations.get(GROUP_ID);
    expect(row?.name).toBe(GROUP_ID);
    expect(row?.startedAt).toBe(CREATED_MS);
  });
});

describe('an id placeholder stays one: the list names no group (sealed names, slice C)', () => {
  const log = vi.fn();
  const deps = (conversations: Map<string, Conversation>) => ({
    mlsService: { getLocalGroups: () => [GROUP_ID] } as unknown as IMlsService,
    userId: 'me',
    conversations,
    owedExits: new Set<string>(),
    log,
  });

  it.each([
    ['the row is its id', held({ name: GROUP_ID, contactName: GROUP_ID }), GROUP_ID],
    ['the row holds a readable name', held(), held().get(GROUP_ID)!.name],
    ['the row is unnamed (empty)', held({ name: '', contactName: '' }), ''],
  ])('keeps the row name and warns nothing when %s', async (_label, conversations, kept) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await ensureConversationForServerGroup(serverRow({ name: 'Equipe' }), deps(conversations));
    expect(warn).not.toHaveBeenCalled();
    expect(conversations.get(GROUP_ID)!.name).toBe(kept);
    warn.mockRestore();
  });
});

describe("the server's newest visible frame reaches every row on the sweep (2026-11-24)", () => {
  const LAST_ISO = '2026-11-19T18:21:03.348Z';
  const LAST_MS = Date.parse(LAST_ISO);

  it('writes it onto a row that exists, and persists it', async () => {
    const conversations = held({ startedAt: CREATED_MS });
    const { saveConversation } = await sweep(conversations, serverRow({ lastMessageAt: LAST_ISO }));
    expect(conversations.get(GROUP_ID)?.serverLastMessageAt).toBe(LAST_MS);
    expect(saveConversation).toHaveBeenCalledTimes(1);
  });

  it('says a failed save rather than swallowing it - the row stays right in memory', async () => {
    const conversations = held({ startedAt: CREATED_MS });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const saveConversation = vi.fn(async () => {
      throw new Error('disk full');
    });
    await ensureConversationForServerGroup(serverRow({ lastMessageAt: LAST_ISO }), {
      mlsService: {} as unknown as IMlsService,
      userId: 'u1',
      conversations,
      saveConversation,
      owedExits: new Set<string>(),
      log: vi.fn(),
    });
    expect(conversations.get(GROUP_ID)?.serverLastMessageAt).toBe(LAST_MS);
    expect(warn.mock.calls.map(([l]) => String(l))).toContainEqual(
      expect.stringContaining('[GROUP_START]')
    );
    warn.mockRestore();
  });

  it('moves it forward only: an older or absent value leaves the row and writes nothing', async () => {
    for (const lastMessageAt of ['2026-11-01T00:00:00.000Z', null, undefined, 'not-a-date']) {
      const conversations = held({ startedAt: CREATED_MS, serverLastMessageAt: LAST_MS });
      const { saveConversation } = await sweep(conversations, serverRow({ lastMessageAt }));
      expect(conversations.get(GROUP_ID)?.serverLastMessageAt).toBe(LAST_MS);
      expect(saveConversation).not.toHaveBeenCalled();
    }
  });
});
