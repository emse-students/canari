// @vitest-environment happy-dom
/**
 * A COMMUNITY'S OWN MODERATION JOURNAL - the screen. What it may SHOW is decided by the server (current
 * moderators only); this file checks the screen words each act, names people from this client's own
 * state, offers older pages, and says so when the server refuses (a moderator who lost the role).
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: async () => ({ kind: 'none' as const }),
  releaseUserAvatarDisplay: () => {},
}));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  fetchUserProfile: async (id: string) => ({
    id,
    displayName: ({ mod: 'Mo Derator', ann: 'Ann Durand' } as Record<string, string>)[id] ?? null,
  }),
}));
const listCommunityJournal = vi.fn(async (_w: string, _o?: number) => [] as unknown[]);
vi.mock('$lib/services/ChannelService', async (orig) => ({
  ...(await orig<typeof import('$lib/services/ChannelService')>()),
  channelService: { listCommunityJournal: (w: string, o?: number) => listCommunityJournal(w, o) },
}));

import CommunityModerationJournal from './CommunityModerationJournal.svelte';
import { m } from '$lib/paraglide/messages';
import { COMMUNITY_JOURNAL_PAGE } from '$lib/services/ChannelService';
import { seedUserDisplayName } from '$lib/utils/users/displayName';

const mounted: (() => void)[] = [];

const line = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  act: 'nickname_cleared',
  actorId: 'mod',
  targetKind: 'user',
  targetId: 'ann',
  parentId: null,
  createdAt: '2026-12-20T10:00:00.000Z',
  ...over,
});

beforeEach(() => {
  listCommunityJournal.mockReset();
  seedUserDisplayName('mod', 'Mo Derator');
  seedUserDisplayName('ann', 'Ann Durand');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await tick();
  flushSync();
}

async function render(open = true) {
  const c = mount(CommunityModerationJournal, {
    target: document.body,
    props: { open, workspaceId: 'ws-1', onClose: () => {} } as never,
  });
  mounted.push(() => void unmount(c));
  await settle();
}

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-community-journal-row]')];

describe('CommunityModerationJournal', () => {
  it('words a nickname clear and a message removal, naming people from the client', async () => {
    listCommunityJournal.mockResolvedValue([
      line(),
      line({ id: 'r2', act: 'community_message_removed', targetKind: 'community_message' }),
    ]);
    await render();
    expect(listCommunityJournal).toHaveBeenCalledWith('ws-1', 0);
    const [clear, removal] = rows();
    expect(clear.textContent).toContain('Mo Derator');
    expect(clear.textContent).toContain(m.community_journal_act_nickname_cleared());
    expect(clear.textContent).toContain('Ann Durand');
    expect(removal.textContent).toContain(m.community_journal_act_message_removed());
    expect(removal.textContent).not.toContain('Ann Durand');
  });

  it('says when nothing happened, and reads nothing while closed', async () => {
    listCommunityJournal.mockResolvedValue([]);
    await render(false);
    expect(listCommunityJournal).not.toHaveBeenCalled();
    await render(true);
    expect(document.querySelector('[data-community-journal-empty]')).not.toBeNull();
  });

  it('a refusal (a moderator who lost the role) shows an error and no line', async () => {
    listCommunityJournal.mockRejectedValue(new Error('403'));
    await render();
    expect(document.querySelector('[data-community-journal-error]')?.textContent).toContain(
      m.community_journal_load_failed()
    );
    expect(rows()).toEqual([]);
    expect(document.querySelector('[data-community-journal-empty]')).toBeNull();
  });

  it('a full page offers the next one, asked from the rows already held', async () => {
    const full = Array.from({ length: COMMUNITY_JOURNAL_PAGE }, (_, i) => line({ id: `r${i}` }));
    listCommunityJournal.mockResolvedValueOnce(full).mockResolvedValueOnce([line({ id: 'old' })]);
    await render();
    expect(rows()).toHaveLength(COMMUNITY_JOURNAL_PAGE);
    const more = [...document.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes(m.moderation_journal_more())
    ) as HTMLButtonElement;
    more.click();
    await settle();
    expect(listCommunityJournal).toHaveBeenLastCalledWith('ws-1', COMMUNITY_JOURNAL_PAGE);
    expect(rows()).toHaveLength(COMMUNITY_JOURNAL_PAGE + 1);
  });
});
