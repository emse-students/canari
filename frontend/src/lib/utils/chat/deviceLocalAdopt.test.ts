import { adoptSharedDeviceLocalRows } from './deviceLocalAdopt';
import { readHistoryEntries } from './groupActions';
import { buildHistoryDigest, diffHistoryDigest } from './historyManifest';
import { mergeStoredMessage } from '$lib/db/messagePayload';
import type { IStorage, StoredMessage } from '$lib/db';

/**
 * Two devices, one holding a row FLAGGED device-local (never described), the other the same id
 * unflagged (an old build, or a copy from before the property). Without the adoption the flagged
 * side asks for the row at every exchange for ever: it never describes it, the peer always does.
 */
const GROUP = 'g1';
const row = (id: string, deviceLocal?: boolean): StoredMessage => ({
  id,
  conversationId: GROUP,
  senderId: 'system',
  content: '{}',
  timestamp: 1_000,
  ...(deviceLocal ? { deviceLocal } : {}),
});

function store(initial: StoredMessage[]) {
  const rows = new Map(initial.map((r) => [r.id, r]));
  const storage = {
    getMessages: async () => [...rows.values()],
    getMessagesSince: async () => [...rows.values()],
    mergeMessages: async (
      _c: string,
      ids: readonly string[],
      merge: (r: StoredMessage) => StoredMessage | null
    ) => {
      const changed = new Set<string>();
      for (const id of ids) {
        const cur = rows.get(id);
        const next = cur ? merge(cur) : null;
        if (next) {
          rows.set(id, next);
          changed.add(id);
        }
      }
      return changed;
    },
  } as unknown as IStorage;
  return { rows, deps: { storage, deviceKeyB64: 'k', log: () => {} } as never };
}

describe('a held device-local row relayed by a peer becomes shared', () => {
  it('converges in one exchange: the diff is empty afterwards, and was not before', async () => {
    const flagged = store([row('a'), row('x', true)]);
    const peer = store([row('a'), row('x')]);
    const peerDigest = await buildHistoryDigest((await readHistoryEntries(GROUP, peer.deps))!);
    const mine = async () => (await readHistoryEntries(GROUP, flagged.deps))!;

    // Before: this side lacks 'x' in its description, so the peer sends it again and again.
    const before = await diffHistoryDigest(await mine(), peerDigest);
    expect(before.missingLocally).toEqual(['x']);

    // The peer's answer carries 'x': the held copy is adopted.
    const ids = await adoptSharedDeviceLocalRows(flagged.deps.storage, GROUP, ['x'], 'k', () => {});
    expect(ids).toEqual(['x']);
    const after = await diffHistoryDigest(await mine(), peerDigest);
    expect(after.missingLocally).toEqual([]);
    expect(after.missingOnPeer).toEqual([]);
  });

  it('leaves an unflagged row alone and logs a store that cannot write', async () => {
    const s = store([row('a')]);
    expect(await adoptSharedDeviceLocalRows(s.deps.storage, GROUP, ['a'], 'k', () => {})).toEqual(
      []
    );
    const log = vi.fn();
    const broken = {
      mergeMessages: async () => Promise.reject(new Error('boom')),
    } as unknown as IStorage;
    expect(await adoptSharedDeviceLocalRows(broken, GROUP, ['a'], 'k', log)).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('could not clear'));
    expect(mergeStoredMessage(row('x', true), { deviceLocal: false }).deviceLocal).toBe(false);
  });
});
