// @vitest-environment happy-dom
/**
 * WITHDRAWING AN UNSENT MESSAGE RETIRES THE QUEUED FRAMES THAT NAME IT (offline audit, review of
 * #3368). An edit queued behind an unsent file was held only while the file was unsent: once "Annuler"
 * withdrew it the hold lifted and the edit went out naming a message nobody received, which every peer
 * kept as a parked mutation with no end. The edit is now withdrawn with its message; an unrelated
 * frame stays.
 */
import 'fake-indexeddb/auto';
import { SvelteMap } from 'svelte/reactivity';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/mls-client/tabLeader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mls-client/tabLeader')>()),
  getIsTabLeader: () => true,
  getTabLeadership: () => 'leader',
  whenTabLeadershipDecided: () => Promise.resolve('leader'),
}));
vi.mock('$lib/mls-client/tabMessageSync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mls-client/tabMessageSync')>()),
  requestLeaderOutboxFlush: vi.fn(),
  publishOutboxEntrySent: vi.fn(),
  publishOutboxEntryCancelled: vi.fn(),
  publishOutboxEntryFailed: vi.fn(),
  publishOutboxEntryRetired: vi.fn(),
  subscribeTabOutboxEvents: vi.fn(() => () => {}),
}));

import { createOutbox, type OutboxController, type OutboxDeps } from './outbox';
import { IndexedDbStorage } from '$lib/db/indexeddb';
import type { OutboxEntry } from '$lib/db';
import type { Conversation } from '$lib/types';

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
let n = 0;
const live: OutboxController[] = [];
afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
});

const text = (id: string, sentAt: number): OutboxEntry => ({
  id,
  conversationId: 'g1',
  sentAt,
  kind: 'text',
  text: 'hello',
  status: 'pending',
  attempts: 0,
  createdAt: sentAt,
});

/** A control frame whose proto carries `names` as UTF-8, as a real edit's does. */
const control = (id: string, names: string, sentAt: number): OutboxEntry => ({
  id,
  conversationId: 'g1',
  sentAt,
  kind: 'control',
  controlProto: new TextEncoder().encode(`edit:${names}`),
  status: 'pending',
  attempts: 0,
  createdAt: sentAt,
});

async function setup() {
  const storage = new IndexedDbStorage(`retire-dependents-${Date.now()}-${n++}`);
  await storage.init();
  const outbox = createOutbox({
    userId: 'u',
    deviceKey: () => KEY,
    conversations: new SvelteMap<string, Conversation>(),
    log: () => {},
    requestReAdd: vi.fn().mockResolvedValue(undefined),
    recoverRosterDisagreement: vi.fn().mockResolvedValue(undefined),
    isGroupHealthy: () => true,
    markDeletedRemotely: vi.fn(),
    mlsService: {} as never,
    storage,
  } as unknown as OutboxDeps);
  live.push(outbox);
  return { outbox, storage };
}

describe('withdrawing an unsent message', () => {
  it('retires the queued edit that names it and keeps an unrelated frame', async () => {
    const { outbox, storage } = await setup();
    const MSG = '11111111-1111-4111-8111-111111111111';
    const OTHER = '22222222-2222-4222-8222-222222222222';
    await storage.saveOutboxEntry(text(MSG, 100), KEY);
    await storage.saveOutboxEntry(control('edit-of-msg', MSG, 110), KEY);
    await storage.saveOutboxEntry(control('edit-of-other', OTHER, 120), KEY);

    expect(await outbox.cancelPending(MSG)).toBe(true);

    const left = (await storage.getOutboxQueue(KEY)).map((e) => e.id);
    expect(left).toEqual(['edit-of-other']);
    storage.close();
  });

  it('keeps an unsent reply that quotes the withdrawn message: its text is not lost', async () => {
    const { outbox, storage } = await setup();
    const MSG = '11111111-1111-4111-8111-111111111111';
    await storage.saveOutboxEntry(text(MSG, 100), KEY);
    await storage.saveOutboxEntry(
      {
        ...text('reply-to-msg', 110),
        kind: 'reply',
        text: 'my answer',
        replyTo: { id: MSG, senderId: 'u', preview: 'hello' },
      },
      KEY
    );

    expect(await outbox.cancelPending(MSG)).toBe(true);

    const left = (await storage.getOutboxQueue(KEY)).map((e) => e.id);
    expect(left).toEqual(['reply-to-msg']);
    storage.close();
  });
});
