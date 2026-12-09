// @vitest-environment happy-dom
/**
 * The dashboard place carries the admin queues' pending sum (owner, 2026-11-18): the bottom bar's
 * way to the Administration row. Not on the place the reader is on, not signed out, and never for a
 * member, whose counts are empty.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushSync } from 'svelte';

const session = vi.hoisted(() => ({ isLoggedIn: true }));
const admin = vi.hoisted(() => ({ total: 0, news: 0 }));
const convs = vi.hoisted(() => ({
  conversations: new Map<string, { id: string; unreadCount: number }>(),
  unreadCountsPublished: true,
}));
const posts = vi.hoisted(() => ({ unread: 0 }));
const mailState = vi.hoisted(() => ({ unread: 0 }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: session,
  globalConvs: convs,
}));
vi.mock('$lib/stores/postNotifStore.svelte', () => ({ postNotifStore: posts }));
vi.mock('$lib/admin/adminQueueCounts.svelte', () => ({ adminQueueCounts: admin }));
vi.mock('$lib/utils/chat/channelCrypto', () => ({
  isChannelConversationId: (id: string) => id.startsWith('ch'),
}));
vi.mock('$lib/mail/mailClient.svelte', () => ({
  mailInboxUnread: () => mailState.unread,
  mailInboxKnown: () => true,
}));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'u1' }));

import { placeBadge, placeBadgeLabel, watchPlaceSeen } from './placeBadge.svelte';
import { observePlace, resetPlaceSeenForTests } from './placeSeen.svelte';

describe('placeBadge: the dashboard', () => {
  beforeEach(() => {
    session.isLoggedIn = true;
    admin.total = 0;
    admin.news = 0;
  });

  it('carries what is NEW in the admin queues, never the whole queue (owner, 2026-12-01)', () => {
    admin.total = 3;
    admin.news = 1;
    expect(placeBadge('dashboard', false)).toEqual({ kind: 'new', count: 1 });
    // Everything pending has been seen: the dot is out although the queue is not empty.
    admin.news = 0;
    expect(placeBadge('dashboard', false).kind).toBe('none');
  });

  it('carries nothing on the dashboard itself, signed out, or when nothing waits', () => {
    admin.total = 3;
    admin.news = 3;
    expect(placeBadge('dashboard', true).kind).toBe('none');
    session.isLoggedIn = false;
    expect(placeBadge('dashboard', false).kind).toBe('none');
    session.isLoggedIn = true;
    admin.total = 0;
    admin.news = 0;
    expect(placeBadge('dashboard', false).kind).toBe('none');
  });
});

describe('placeBadge: the seen dot (owner, 2026-12-08)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlaceSeenForTests();
    session.isLoggedIn = true;
    convs.conversations = new Map([['c1', { id: 'c1', unreadCount: 3 }]]);
    mailState.unread = 0;
  });

  it('is red with the total before any visit', () => {
    expect(placeBadge('chat', false)).toEqual({ kind: 'new', count: 3 });
  });

  it('turns yellow after a visit, red with only the new count after an arrival, and persists', () => {
    observePlace('u1', 'chat', 3, true, true);
    expect(placeBadge('chat', false)).toEqual({ kind: 'seen', count: 3 });
    convs.conversations = new Map([['c1', { id: 'c1', unreadCount: 5 }]]);
    expect(placeBadge('chat', false)).toEqual({ kind: 'new', count: 2 });
    // The baseline is durable device state, not memory.
    resetPlaceSeenForTests();
    expect(placeBadge('chat', false)).toEqual({ kind: 'new', count: 2 });
    observePlace('u1', 'chat', 5, true, true);
    expect(placeBadge('chat', false).kind).toBe('seen');
  });

  it('works for the mail tab too', () => {
    mailState.unread = 4;
    observePlace('u1', 'mail', 4, true, true);
    expect(placeBadge('mail', false)).toEqual({ kind: 'seen', count: 4 });
    mailState.unread = 6;
    expect(placeBadge('mail', false)).toEqual({ kind: 'new', count: 2 });
  });

  it('does not touch the other tabs: notifications stay a plain count', () => {
    posts.unread = 2;
    expect(placeBadge('notifications', false)).toEqual({ kind: 'new', count: 2 });
  });
});

describe('watchPlaceSeen: a cold start never reads "not counted yet" as "all read"', () => {
  const key = 'canari_place_seen:v1:u1';
  let tick = $state(0);
  let stop = () => {};

  /** One run of the watcher's effect after a store change (the mocked stores are not reactive). */
  function rerun(): void {
    tick += 1;
    flushSync();
  }

  beforeEach(() => {
    stop();
    localStorage.clear();
    resetPlaceSeenForTests();
    session.isLoggedIn = true;
    mailState.unread = 0;
    // A reader who left 5 unread items, and looked at the tab before leaving.
    localStorage.setItem(key, JSON.stringify({ chat: 5 }));
    convs.unreadCountsPublished = false;
    // The restore has built the rows, every one at 0: its counts have not landed.
    convs.conversations = new Map([['c1', { id: 'c1', unreadCount: 0 }]]);
    stop = $effect.root(() => {
      watchPlaceSeen(() => {
        void tick;
        return 'dashboard';
      });
    });
    flushSync();
  });

  it('keeps the baseline while the rows still hold their starting 0, then shows yellow, never red', () => {
    rerun();
    expect(JSON.parse(localStorage.getItem(key) ?? '{}').chat).toBe(5);
    // The counts land: the restore (stored page and replay) ran to its end.
    convs.conversations = new Map([['c1', { id: 'c1', unreadCount: 5 }]]);
    convs.unreadCountsPublished = true;
    rerun();
    expect(JSON.parse(localStorage.getItem(key) ?? '{}').chat).toBe(5);
    expect(placeBadge('chat', false)).toEqual({ kind: 'seen', count: 5 });
  });

  it('reads what the replay adds on top of the stored page as new, not as seen', () => {
    // The stored page's count first, the replay not finished.
    convs.conversations = new Map([['c1', { id: 'c1', unreadCount: 5 }]]);
    rerun();
    convs.conversations = new Map([['c1', { id: 'c1', unreadCount: 7 }]]);
    convs.unreadCountsPublished = true;
    rerun();
    expect(JSON.parse(localStorage.getItem(key) ?? '{}').chat).toBe(5);
    expect(placeBadge('chat', false)).toEqual({ kind: 'new', count: 2 });
  });

  it('lowers the baseline once the counts are the real ones and fewer remain unread', () => {
    convs.conversations = new Map([['c1', { id: 'c1', unreadCount: 2 }]]);
    convs.unreadCountsPublished = true;
    rerun();
    expect(JSON.parse(localStorage.getItem(key) ?? '{}').chat).toBe(2);
    expect(placeBadge('chat', false)).toEqual({ kind: 'seen', count: 2 });
  });
});

describe('placeBadgeLabel', () => {
  it('words a seen dot as already seen and a new one as its count', () => {
    expect(placeBadgeLabel('chat', { kind: 'seen', count: 3 })).toContain('déjà vus');
    expect(placeBadgeLabel('chat', { kind: 'new', count: 3 })).toContain('3');
  });
});
