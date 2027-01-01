// @vitest-environment happy-dom
/**
 * "MODIFIER LES PSEUDOS" - the screen. What it OFFERS is decided by `mayNameMember`, where a change
 * goes by `place`; this file checks the screen draws those decisions and hands a change on.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: async () => ({ kind: 'none' as const }),
  releaseUserAvatarDisplay: () => {},
}));
/** The name columns the order is read from; the seeded display names only label the rows. */
const families: Record<string, { firstName: string; lastName: string }> = {
  me: { firstName: 'Moi', lastName: 'Meme' },
  bob: { firstName: 'Bob', lastName: 'Martin' },
  ann: { firstName: 'Ann', lastName: 'Durand' },
};
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  fetchUserProfile: async (id: string) => ({ id, displayName: null, ...families[id] }),
}));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(() => Promise.resolve(new Response('[]', { status: 200 }))),
}));
vi.mock('$lib/stores/userState.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/userState.svelte')>()),
  currentUserId: () => 'me',
}));
const isBlockedWith = vi.fn(async (_id: string) => false);
vi.mock('$lib/users/blocks', () => ({
  USER_BLOCKED_CODE: 'USER_BLOCKED',
  isBlockedWith: (id: string) => isBlockedWith(id),
}));
const listCommunityNicknames = vi.fn(async () => [] as unknown[]);
const setCommunityNickname = vi.fn();
const listReportedNicknames = vi.fn(async (_workspaceId: string) => [] as unknown[]);
const dismissReportedNickname = vi.fn(async (_w: string, _r: string) => {});
vi.mock('$lib/services/ChannelService', () => ({
  channelService: {
    listCommunityNicknames: (...a: unknown[]) => listCommunityNicknames(...(a as [])),
    setCommunityNickname: (...a: unknown[]) => setCommunityNickname(...a),
    listReportedNicknames: (w: string) => listReportedNicknames(w),
    dismissReportedNickname: (w: string, r: string) => dismissReportedNickname(w, r),
  },
}));
const createReport = vi.fn(async () => ({}));
vi.mock('$lib/moderation/api', async (orig) => ({
  ...(await orig<typeof import('$lib/moderation/api')>()),
  createReport: (...a: unknown[]) => createReport(...(a as [])),
}));

vi.mock('$lib/components/moderation/ReportReasonDialog.svelte', async () => ({
  default: (await import('./ReportReasonDialogStub.test-helper.svelte')).default,
}));

import NicknamesPanel from './NicknamesPanel.svelte';
import { m } from '$lib/paraglide/messages';
import {
  applyNickname,
  communityNicknameScope,
  mergeBundleNicknames,
  nicknameEntry,
  resetConversationNicknamesForTests,
} from '$lib/utils/users/conversationNicknames.svelte';
import { seedUserDisplayName } from '$lib/utils/users/displayName';

const mounted: (() => void)[] = [];

beforeEach(() => {
  localStorage.clear();
  resetConversationNicknamesForTests();
  seedUserDisplayName('me', 'Moi Meme');
  seedUserDisplayName('bob', 'Bob Martin');
  seedUserDisplayName('ann', 'Ann Durand');
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function render(props: Record<string, unknown>) {
  const c = mount(NicknamesPanel, {
    target: document.body,
    props: {
      open: true,
      members: ['me', 'bob'],
      viewerId: 'me',
      onClose: () => {},
      ...props,
    } as never,
  });
  mounted.push(() => void unmount(c));
  // A row is drawn once its profile lookup has settled (`membersByFamilyName`).
  await settle();
}

const row = (id: string) => document.querySelector(`[data-nickname-row="${id}"]`) as HTMLElement;

async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await tick();
  flushSync();
}

describe('NicknamesPanel in a group', () => {
  it('lists the members by family name, whatever the nickname or the order given', async () => {
    applyNickname('g1', 'me', { nickname: 'Aaa', setBy: 'me', at: 1 });
    await render({
      members: ['me', 'bob', 'ann'],
      place: { kind: 'group', scope: 'g1', send: async () => true },
    });
    const order = [...document.querySelectorAll<HTMLElement>('[data-nickname-row]')].map(
      (el) => el.dataset.nicknameRow
    );
    expect(order).toEqual(['ann', 'bob', 'me']);
  });

  it('shows the nickname, the profile name and who set it', async () => {
    applyNickname('g1', 'bob', { nickname: 'Capitaine', setBy: 'ann', at: 1 });
    await render({ place: { kind: 'group', scope: 'g1', send: async () => true } });
    const text = row('bob').textContent ?? '';
    expect(text).toContain('Capitaine');
    expect(text).toContain('Bob Martin');
    expect(text).toContain(m.chat_nicknames_set_by({ name: 'Ann Durand' }));
  });

  it('sends a new nickname through the place, then shows it', async () => {
    const send = vi.fn(async () => true);
    await render({ place: { kind: 'group', scope: 'g1', send } });
    (row('bob').querySelector('[data-nickname-edit]') as HTMLButtonElement).click();
    flushSync();
    const input = row('bob').querySelector('[data-nickname-input]') as HTMLInputElement;
    input.value = 'Capitaine';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(send).toHaveBeenCalledWith('bob', 'Capitaine', expect.any(Number));
    expect(nicknameEntry('g1', 'bob')?.nickname).toBe('Capitaine');
    expect(row('bob').textContent).toContain('Capitaine');
  });

  it('names no setter for a nickname a join push restated - it says when, not who', async () => {
    mergeBundleNicknames('g1', [{ userId: 'bob', nickname: 'Capitaine', setBy: 'ann', at: 1 }], {
      members: new Set(['me', 'bob', 'ann']),
      serverAt: 1_000,
    });
    await render({ place: { kind: 'group', scope: 'g1', send: async () => true } });
    const text = row('bob').textContent ?? '';
    expect(text).toContain('Capitaine');
    expect(text).toContain(m.chat_nicknames_set_before_you());
    expect(text).not.toContain(m.chat_nicknames_set_by({ name: 'Ann Durand' }));
  });

  it('offers no report outside a community - nothing of it reaches a server', async () => {
    applyNickname('g1', 'bob', { nickname: 'Capitaine', setBy: 'ann', at: 1 });
    await render({ place: { kind: 'group', scope: 'g1', send: async () => true } });
    expect(document.querySelector('[data-nickname-report]')).toBeNull();
  });

  it('tells the target a nickname they cannot see is set once the block is KNOWN, and offers its reset', async () => {
    let answer: (blocked: boolean) => void = () => {};
    isBlockedWith.mockImplementation(() => new Promise<boolean>((r) => (answer = r)));
    vi.spyOn(console, 'info').mockImplementation(() => {});
    applyNickname('g1', 'me', { nickname: 'Insult', setBy: 'bob', at: 1 });
    await render({ place: { kind: 'group', scope: 'g1', send: async () => true } });
    await settle();
    // Pending: the plain name, neither the nickname nor a notice that may turn out wrong.
    expect(row('me').textContent).not.toContain('Insult');
    expect(row('me').querySelector('[data-nickname-hidden]')).toBeNull();
    answer(true);
    await settle();
    expect(row('me').textContent).not.toContain('Insult');
    expect(row('me').querySelector('[data-nickname-hidden]')?.textContent).toContain(
      m.chat_nicknames_hidden_for_you()
    );
    expect(row('me').querySelector('[data-nickname-reset]')).not.toBeNull();
    isBlockedWith.mockImplementation(async () => false);
  });

  it('shows the nickname, and never the notice, once the answer is clear', async () => {
    let answer: (blocked: boolean) => void = () => {};
    isBlockedWith.mockImplementation(() => new Promise<boolean>((r) => (answer = r)));
    applyNickname('g1', 'me', { nickname: 'Chef', setBy: 'bob', at: 1 });
    await render({ place: { kind: 'group', scope: 'g1', send: async () => true } });
    await settle();
    expect(row('me').querySelector('[data-nickname-hidden]')).toBeNull();
    answer(false);
    await settle();
    expect(row('me').textContent).toContain('Chef');
    expect(row('me').querySelector('[data-nickname-hidden]')).toBeNull();
    isBlockedWith.mockImplementation(async () => false);
  });
});

describe('NicknamesPanel in a community', () => {
  const scope = communityNicknameScope('w1');

  it('offers a member no pencil, but the reset of their own nickname and the report of it', async () => {
    const held = {
      nickname: 'Chef',
      setBy: 'ann',
      at: 1,
      reportSubject: '00000000-0000-0000-0000-000000000001@1',
    };
    applyNickname(scope, 'me', held);
    // The server's list names it too: a held entry the list does not name is dropped.
    listCommunityNicknames.mockResolvedValueOnce([{ userId: 'me', ...held }]);
    await render({ place: { kind: 'community', workspaceId: 'w1', canModerate: false } });
    await settle();
    expect(document.querySelector('[data-nickname-edit]')).toBeNull();
    expect(row('me').querySelector('[data-nickname-reset]')).not.toBeNull();
    expect(row('bob').querySelector('[data-nickname-reset]')).toBeNull();
    expect(row('me').querySelector('[data-nickname-report]')).not.toBeNull();
    expect(listCommunityNicknames).toHaveBeenCalledWith('w1');
  });

  it('files the report of a nickname WITH the text this device shows (the reporter word)', async () => {
    const held = {
      nickname: 'Chef',
      setBy: 'ann',
      at: 1,
      reportSubject: '00000000-0000-0000-0000-000000000001@1',
    };
    applyNickname(scope, 'me', held);
    listCommunityNicknames.mockResolvedValueOnce([{ userId: 'me', ...held }]);
    await render({ place: { kind: 'community', workspaceId: 'w1', canModerate: false } });
    await settle();
    createReport.mockClear();
    (row('me').querySelector('[data-nickname-report]') as HTMLButtonElement).click();
    flushSync();
    expect(document.querySelector('[data-stub-report-preview]')?.textContent).toBe('Chef');
    (document.querySelector('[data-stub-report-submit]') as HTMLButtonElement).click();
    flushSync();
    await settle();
    // MUTATION: dropping the fifth argument leaves the moderator with nothing to read at E4.
    expect(createReport).toHaveBeenCalledWith(
      'nickname',
      held.reportSubject,
      'harassment',
      undefined,
      'Chef'
    );
  });

  it('offers a moderator a pencil on every row', async () => {
    await render({ place: { kind: 'community', workspaceId: 'w1', canModerate: true } });
    expect(document.querySelectorAll('[data-nickname-edit]')).toHaveLength(2);
  });

  it("shows a refusal as the screen's sentence", async () => {
    const { ApiRefusalError } = await import('$lib/utils/apiRefusalError');
    setCommunityNickname.mockRejectedValueOnce(new ApiRefusalError(403, 'USER_BLOCKED', 'blocked'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await render({ place: { kind: 'community', workspaceId: 'w1', canModerate: true } });
    (row('bob').querySelector('[data-nickname-edit]') as HTMLButtonElement).click();
    flushSync();
    const input = row('bob').querySelector('[data-nickname-input]') as HTMLInputElement;
    input.value = 'X';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      m.chat_nicknames_error_blocked()
    );
  });
});

describe('the reported nicknames of a community (decision 6)', () => {
  const reported = (over: Record<string, unknown> = {}) => ({
    reportId: 'r1',
    userId: 'bob',
    nickname: 'Insulte',
    setBy: 'ann',
    reason: 'harassment',
    details: null,
    createdAt: '2026-11-30T10:00:00.000Z',
    ...over,
  });

  it('is read for a moderator only, and draws each report with a clear and a dismiss control', async () => {
    listReportedNicknames.mockResolvedValueOnce([reported()]);
    await render({ place: { kind: 'community', workspaceId: 'w1', canModerate: true } });
    await settle();
    expect(listReportedNicknames).toHaveBeenCalledWith('w1');
    const rowEl = document.querySelector('[data-nickname-reported-row="r1"]') as HTMLElement;
    expect(rowEl.textContent).toContain('Insulte');
    expect(rowEl.querySelector('[data-nickname-reported-clear]')).not.toBeNull();
    expect(rowEl.querySelector('[data-nickname-reported-dismiss]')).not.toBeNull();
  });

  it('says a text the reporter carried is unchecked when this device holds no record to compare it with', async () => {
    listReportedNicknames.mockResolvedValueOnce([reported({ textSource: 'reporter' })]);
    await render({ place: { kind: 'community', workspaceId: 'w1', canModerate: true } });
    await settle();
    const rowEl = document.querySelector('[data-nickname-reported-row="r1"]') as HTMLElement;
    expect(rowEl.querySelector('[data-nickname-carried="unchecked"]')).not.toBeNull();
    expect(rowEl.textContent).toContain('Insulte');
  });

  it('a text the server holds carries no comparison line', async () => {
    listReportedNicknames.mockResolvedValueOnce([reported({ textSource: 'server' })]);
    await render({ place: { kind: 'community', workspaceId: 'w1', canModerate: true } });
    await settle();
    expect(document.querySelector('[data-nickname-carried]')).toBeNull();
  });

  it('is never asked of a member who does not moderate', async () => {
    listReportedNicknames.mockClear();
    await render({ place: { kind: 'community', workspaceId: 'w1', canModerate: false } });
    await settle();
    expect(listReportedNicknames).not.toHaveBeenCalled();
    expect(document.querySelector('[data-nickname-reported]')).toBeNull();
  });

  it('clears the reported nickname through the ordinary write, then reads the list again', async () => {
    listReportedNicknames.mockResolvedValueOnce([reported()]).mockResolvedValueOnce([]);
    setCommunityNickname.mockResolvedValueOnce({
      userId: 'bob',
      nickname: null,
      setBy: 'me',
      at: 5,
      reportSubject: 'row@5',
    });
    await render({ place: { kind: 'community', workspaceId: 'w1', canModerate: true } });
    await settle();
    (document.querySelector('[data-nickname-reported-clear="r1"]') as HTMLButtonElement).click();
    await settle();
    expect(setCommunityNickname).toHaveBeenLastCalledWith('w1', 'bob', null);
    expect(listReportedNicknames).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-nickname-reported]')).toBeNull();
  });

  it('dismisses a report, then reads the list again; a cleared version offers no clear', async () => {
    listReportedNicknames
      .mockResolvedValueOnce([reported({ nickname: null })])
      .mockResolvedValueOnce([]);
    await render({ place: { kind: 'community', workspaceId: 'w1', canModerate: true } });
    await settle();
    expect(document.querySelector('[data-nickname-reported-clear]')).toBeNull();
    (document.querySelector('[data-nickname-reported-dismiss="r1"]') as HTMLButtonElement).click();
    await settle();
    expect(dismissReportedNickname).toHaveBeenCalledWith('w1', 'r1');
    expect(document.querySelector('[data-nickname-reported]')).toBeNull();
  });
});
