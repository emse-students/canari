/**
 * `clearStaleConversationName` checks its guard (undated, same text) and writes in ONE atomic step.
 * A read followed by `saveConversation` reverts whatever landed between the two (a dated rename, a
 * new last message): these tests run the REAL IndexedDB store with a write racing the clear.
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { IndexedDbStorage } from './indexeddb';
import type { ConversationMeta } from './types';

const meta = (overrides: Partial<ConversationMeta> = {}): ConversationMeta =>
  ({
    id: 'g1',
    name: 'Alice',
    lifecycle: 'active',
    updatedAt: 1,
    ...overrides,
  }) as ConversationMeta;

async function open() {
  const storage = new IndexedDbStorage(`clr-${Math.random().toString(36).slice(2)}`);
  await storage.init();
  return storage;
}

describe('IndexedDbStorage.clearStaleConversationName', () => {
  it('empties an undated name that matches and keeps every other field', async () => {
    const storage = await open();
    await storage.saveConversation(meta({ updatedAt: 42 }));

    expect(await storage.clearStaleConversationName('g1', ' Alice ')).toBe(true);

    const row = await storage.getConversation('g1');
    expect(row?.name).toBe('');
    expect(row?.updatedAt).toBe(42);
    await storage.close();
  });

  it('refuses a dated name, another name and a missing row', async () => {
    const storage = await open();
    await storage.saveConversation(meta({ id: 'dated', nameAt: 5 }));
    await storage.saveConversation(meta({ id: 'other', name: 'Les ROOTz' }));

    expect(await storage.clearStaleConversationName('dated', 'Alice')).toBe(false);
    expect(await storage.clearStaleConversationName('other', 'Alice')).toBe(false);
    expect(await storage.clearStaleConversationName('none', 'Alice')).toBe(false);
    expect((await storage.getConversation('dated'))?.name).toBe('Alice');
    expect((await storage.getConversation('other'))?.name).toBe('Les ROOTz');
    await storage.close();
  });

  it('never reverts a dated rename that lands while the clear is in flight', async () => {
    const storage = await open();
    await storage.saveConversation(meta());

    // Both calls are issued before either settles: the clear's guard is evaluated inside its own
    // transaction, so whichever order the store serialises them in, the rename is never lost.
    const [first, second] = await Promise.all([
      storage.saveConversation(meta({ name: 'Les ROOTz', nameAt: 1_700_000_000_000 })),
      storage.clearStaleConversationName('g1', 'Alice'),
    ]);

    expect(first).toBeUndefined();
    const row = await storage.getConversation('g1');
    // Either the clear ran first and the rename then overwrote it, or the rename ran first and the
    // guard refused: in both the real name survives.
    expect(row?.name).toBe('Les ROOTz');
    expect(row?.nameAt).toBe(1_700_000_000_000);
    expect(typeof second).toBe('boolean');
    await storage.close();
  });
});
