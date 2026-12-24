// @vitest-environment happy-dom
/**
 * THE REPLY STRIP FOLLOWS ITS PARENT'S CURRENT STATE: a message deleted for everyone while the reply
 * is being composed shows the same placeholder as a thread quote, never the stale snapshot.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ChatComposer from './ChatComposer.svelte';
import {
  markQuoteParentDeleted,
  resetDeletedQuoteParents,
  setDeletedParentLookup,
} from '$lib/utils/chat/deletedQuoteParents.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

vi.mock('$lib/mobile/glassChrome', () => ({ usesGlassChrome: () => true }));
vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  getUserDisplayNameSync: (_id: string, fallback?: string) => fallback ?? 'Someone',
  getUserFirstNameSync: (_id: string, fallback: string) => fallback,
  resolveUserDisplayName: async () => null,
}));
afterAll(adoptTransitionAnimations());

const mounted: (() => void)[] = [];
beforeEach(() => {
  resetDeletedQuoteParents();
  setDeletedParentLookup(null);
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function strip(lookup?: (c: string, ids: string[]) => Promise<string[] | null>) {
  if (lookup) setDeletedParentLookup(lookup);
  const target = document.body.appendChild(document.createElement('div'));
  const app = mount(ChatComposer, {
    target,
    props: {
      messageText: '',
      conversationId: 'c1',
      replyingTo: { id: 'p1', senderId: 'alice', content: 'secret old text' },
      onMessageChange: () => {},
      onSend: () => {},
      onFilesSelected: () => {},
    } as never,
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

it('shows the snapshot while the parent stands, the placeholder once it is deleted', () => {
  const t = strip();
  expect(t.textContent).toContain('secret old text');
  expect(t.querySelector('[data-testid="reply-strip-deleted"]')).toBeNull();

  markQuoteParentDeleted('c1', 'p1');
  flushSync();
  expect(t.textContent).not.toContain('secret old text');
  expect(t.querySelector('[data-testid="reply-strip-deleted"]')).not.toBeNull();
});

it('a parent already a tombstone at rest is shown deleted from the first look', async () => {
  const t = strip(async (_c, ids) => ids);
  await vi.waitFor(() =>
    expect(t.querySelector('[data-testid="reply-strip-deleted"]')).not.toBeNull()
  );
});
