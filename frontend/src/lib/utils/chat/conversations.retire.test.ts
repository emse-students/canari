// @vitest-environment happy-dom
/**
 * `retireConversation` is the ONLY writer of `lifecycle: 'removed'`, and this file defends both
 * halves of that claim.
 *
 * The first fix for WP-HISTGHOST-1 wired the awaiting-history cleanup into
 * `markConversationDeletedRemotely` and shipped. It was verified against production and FAILED:
 * the deletion had reached the peer (the row was `removed`) while the marker survived with its
 * original timestamp, because the path that actually ran was the `groupDeleted` system-message
 * handler - one of FIVE places that wrote the state inline. Enumerating the callers of a helper is
 * not enumerating the writers of a state, so the last test here reads the source and refuses a
 * sixth writer.
 */
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { sourceFiles } from '../../../test/sourceTree';

import { withoutAnyComments } from '$lib/styles/markupSources';
import { SvelteMap } from 'svelte/reactivity';
import type { Conversation } from '$lib/types';
import {
  retireConversation,
  purgeConversation,
  isGroupRowRemoved,
  markConversationDeletedRemotely,
} from './conversations';
import { forgetGroupReconciliation } from './historyReconcile';
import { onConversationRetired } from './conversationRetiredEvents';
import { currentEndingFacts, settleEndingFacts } from './endedConversations';

vi.mock('./historyReconcile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./historyReconcile')>();
  return { ...actual, forgetGroupReconciliation: vi.fn(actual.forgetGroupReconciliation) };
});

const USER = 'user-a';
const GROUP = 'group-1';

/** Whether the conversation's reconciliation state was forgotten during this case. */
const forgotten = () => vi.mocked(forgetGroupReconciliation).mock.calls.some(([g]) => g === GROUP);

const makeConvo = (over: Partial<Conversation> = {}): Conversation =>
  ({ id: GROUP, name: 'G', messages: [], ...over }) as unknown as Conversation;

describe('retireConversation - which endings take banners down', () => {
  const confirmedNow = () => [...currentEndingFacts().confirmed];
  beforeEach(() => settleEndingFacts(false, new Map()));

  it('a confirmed retire hands its id to the watcher; a miss does not', async () => {
    const miss = new SvelteMap<string, Conversation>([['k', makeConvo()]]);
    await retireConversation({ conversations: miss, key: 'k', groupId: GROUP });
    expect(confirmedNow()).toEqual([]);

    const sure = new SvelteMap<string, Conversation>([['k', makeConvo()]]);
    await retireConversation({ conversations: sure, key: 'k', groupId: GROUP, confirmed: true });
    expect(confirmedNow()).toEqual([GROUP]);
  });

  it('a confirmation arriving for an already removed row still counts (no race on who wins)', async () => {
    const conversations = new SvelteMap<string, Conversation>([['k', makeConvo()]]);
    await retireConversation({ conversations, key: 'k', groupId: GROUP });
    expect(confirmedNow()).toEqual([]);
    expect(
      await retireConversation({ conversations, key: 'k', groupId: GROUP, confirmed: true })
    ).toBe(false);
    expect(confirmedNow()).toEqual([GROUP]);
  });

  it('a patched id is confirmed too', async () => {
    const conversations = new SvelteMap<string, Conversation>([['k', makeConvo({ id: 'old' })]]);
    await retireConversation({
      conversations,
      key: 'k',
      groupId: GROUP,
      patch: { id: GROUP },
      confirmed: true,
    });
    expect(confirmedNow().sort()).toEqual(['old', GROUP].sort());
  });

  it('a server-reported deletion is confirmed, also when the row is already removed', async () => {
    const conversations = new SvelteMap<string, Conversation>([
      ['k', makeConvo({ lifecycle: 'removed' })],
    ]);
    expect(markConversationDeletedRemotely(conversations, GROUP, USER)).toBe(false);
    expect(confirmedNow()).toEqual([GROUP]);
  });
});

describe('retireConversation', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(forgetGroupReconciliation).mockClear();
  });

  it('marks the row removed and forgets the conversation reconciliation state', async () => {
    const conversations = new SvelteMap<string, Conversation>([['k', makeConvo()]]);

    const changed = await retireConversation({ conversations, key: 'k', groupId: GROUP });

    expect(changed).toBe(true);
    expect(conversations.get('k')?.lifecycle).toBe('removed');
    expect(forgotten()).toBe(true);
  });

  it('forgets the marker even when persisting the row rejects', async () => {
    // The forget must not be downstream of the save: a rejected write would otherwise leave the
    // conversation retired in memory and the marker soliciting for ever.
    const conversations = new SvelteMap<string, Conversation>([['k', makeConvo()]]);

    await retireConversation({
      conversations,
      key: 'k',
      groupId: GROUP,
      saveConversation: () => Promise.reject(new Error('quota')),
    });

    expect(forgotten()).toBe(true);
  });

  it('announces the retirement once, after the row says removed, and not for a no-op', async () => {
    const heard: Array<[string, string | undefined]> = [];
    const conversations = new SvelteMap<string, Conversation>([['k', makeConvo()]]);
    const off = onConversationRetired((g) => heard.push([g, conversations.get('k')?.lifecycle]));
    try {
      await retireConversation({ conversations, key: 'k', groupId: GROUP });
      await retireConversation({ conversations, key: 'k', groupId: GROUP });
      await retireConversation({ conversations, key: 'absent', groupId: GROUP });
    } finally {
      off();
    }
    expect(heard).toEqual([[GROUP, 'removed']]);
  });

  it('is a no-op on a row that is already retired', async () => {
    const conversations = new SvelteMap<string, Conversation>([
      ['k', makeConvo({ lifecycle: 'removed' })],
    ]);

    expect(await retireConversation({ conversations, key: 'k', groupId: GROUP })).toBe(false);
    // An early return has no side effects: another path may still be working on this conversation.
    expect(forgotten()).toBe(false);
  });

  it('is a no-op when the row does not exist', async () => {
    const conversations = new SvelteMap<string, Conversation>();
    expect(await retireConversation({ conversations, key: 'k', groupId: GROUP })).toBe(false);
  });

  it('merges a patch while still retiring the row', async () => {
    const conversations = new SvelteMap<string, Conversation>([['k', makeConvo({ id: 'stale' })]]);
    await retireConversation({
      conversations,
      key: 'k',
      groupId: GROUP,
      patch: { id: GROUP },
    });
    expect(conversations.get('k')?.id).toBe(GROUP);
    expect(conversations.get('k')?.lifecycle).toBe('removed');
  });

  it('markConversationDeletedRemotely finds the row by group id and retires it', async () => {
    const conversations = new SvelteMap<string, Conversation>([['k', makeConvo()]]);

    expect(markConversationDeletedRemotely(conversations, GROUP, USER)).toBe(true);
    expect(conversations.get('k')?.lifecycle).toBe('removed');
    expect(forgotten()).toBe(true);
  });
});

describe('purgeConversation', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(forgetGroupReconciliation).mockClear();
  });

  it('removes the row and forgets the conversation reconciliation state', async () => {
    const conversations = new SvelteMap<string, Conversation>([['k', makeConvo()]]);

    expect(await purgeConversation({ conversations, key: 'k', groupId: GROUP })).toBe(true);
    expect(conversations.has('k')).toBe(false);
    expect(forgotten()).toBe(true);
  });

  it("falls back to the row's own group id when the caller does not pass one", async () => {
    // The two exits reach this with different information: the system-message handler holds the
    // group id, the UI handler holds only the map key.
    const conversations = new SvelteMap<string, Conversation>([['k', makeConvo()]]);

    await purgeConversation({ conversations, key: 'k' });

    expect(forgotten()).toBe(true);
  });

  it('forgets the marker even when deleting the stored row rejects', async () => {
    // Same ordering rule as retiring: a failed write must not be able to strand the marker.
    const conversations = new SvelteMap<string, Conversation>([['k', makeConvo()]]);

    await purgeConversation({
      conversations,
      key: 'k',
      groupId: GROUP,
      deleteStored: () => Promise.reject(new Error('quota')),
    });

    expect(conversations.has('k')).toBe(false);
    expect(forgotten()).toBe(true);
  });

  it('reports false when there was no row to remove', async () => {
    const conversations = new SvelteMap<string, Conversation>();
    expect(await purgeConversation({ conversations, key: 'k', groupId: GROUP })).toBe(false);
  });
});

describe('the single-writer invariant', () => {
  it('only conversations.ts writes lifecycle: removed', () => {
    // A grep, deliberately: no unit test can observe a path that has not been wired up yet, and
    // the defect this guards against is precisely a NEW path written inline by someone who never
    // saw `retireConversation`. Test files are exempt - they build fixtures in that state.
    const offenders: string[] = [];
    // Test files are exempt (`tests: 'exclude'`): they build fixtures in that state.
    for (const { path: file, text: source } of sourceFiles({
      under: 'src',
      extensions: ['ts', 'svelte'],
      tests: 'exclude',
    })) {
      if (file.endsWith('utils/chat/conversations.ts')) continue;
      // The SHARED stripper, because the check has to read CODE: docblocks quote `lifecycle:
      // 'removed'` to say why per-conversation state outlived its conversation, and a guard
      // that punishes the documentation of the rule it enforces is a guard people delete.
      const text = withoutAnyComments(source);
      if (/lifecycle:\s*'removed'|lifecycle\s*=\s*'removed'/.test(text)) {
        offenders.push(file);
      }
    }
    expect(
      offenders,
      'these files retire a conversation inline - call retireConversation instead'
    ).toEqual([]);
  });
});

describe('isGroupRowRemoved - what a live call reads to know it was removed', () => {
  it('is true only for a row retired as removed, found by key or by id; a missing row is not a yes', () => {
    const conversations = new SvelteMap<string, Conversation>([
      ['k', makeConvo({ lifecycle: 'removed' } as Partial<Conversation>)],
      ['live', makeConvo({ id: 'live' })],
    ]);
    expect(isGroupRowRemoved(conversations, GROUP)).toBe(true);
    expect(isGroupRowRemoved(conversations, 'live')).toBe(false);
    expect(isGroupRowRemoved(conversations, 'no-such-group')).toBe(false);
  });

  it("the session wires it into the call's chat notifier (deleting the wiring would pass every other test)", () => {
    const wiring = sourceFiles({
      under: 'src',
      extensions: ['ts'],
      tests: 'exclude',
    }).find(({ path }) => path.endsWith('composables/session/sessionAuth.ts'));
    expect(wiring, 'sessionAuth.ts is read').toBeDefined();
    expect(withoutAnyComments(wiring!.text)).toMatch(
      /isConversationRemoved:\s*\(groupId: string\)\s*=>\s*isGroupRowRemoved\(cb\.conversations, groupId\)/
    );
  });
});
