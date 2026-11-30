// @vitest-environment happy-dom
/**
 * THE MUTE BUTTONS ARE DRAWN FROM THE SERVER'S ANSWER ALONE (2026-11-02): a BDE moderator mutes the
 * people of its own spaces only, and each report says so in `canMuteReporter` /
 * `canMuteReportedUser`. Only `true` draws the control - `false` draws none, as an absent field
 * would - so the queue never offers a mute the server would refuse.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import type { ContentReport } from '$lib/moderation/api';

vi.mock('$app/state', () => ({
  page: { url: new URL('https://canari.test/admin/moderation'), params: {}, state: {} },
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
// Nothing here talks to a server: the token every API module asks for is a constant.
vi.mock('$lib/stores/auth', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/auth')>()),
  getToken: () => Promise.resolve('token'),
}));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  isGlobalAdmin: () => true,
}));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => id,
  resolveUserDisplayName: (id: string) => Promise.resolve(id),
}));
const moderationApi = vi.hoisted(() => ({
  listReports: vi.fn(),
  eraseUserBio: vi.fn(),
  reviewReport: vi.fn(),
}));
vi.mock('$lib/stores/confirm.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/confirm.svelte')>()),
  showConfirm: vi.fn(async () => true),
}));
vi.mock('$lib/moderation/api', async (orig) => ({
  ...(await orig<typeof import('$lib/moderation/api')>()),
  ...moderationApi,
}));

// The page reads the withdrawn list at mount (the tab's badge); nothing here is about it.
vi.mock('$lib/live/api', async (orig) => ({
  ...(await orig<typeof import('$lib/live/api')>()),
  fetchWithdrawnBroadcasters: vi.fn(async () => []),
}));

import Page from './+page.svelte';

function report(canMuteReporter: boolean, canMuteReportedUser: boolean): ContentReport {
  return {
    id: 'r1',
    reporterId: 'reporter',
    contentType: 'user',
    contentId: 'author',
    reason: 'spam',
    details: null,
    status: 'pending',
    reviewedBy: null,
    reportedUserId: 'author',
    createdAt: '2026-11-02T10:00:00.000Z',
    contentPreview: 'Reported preview',
    postId: null,
    canMuteReporter,
    canMuteReportedUser,
  };
}

const mounted: (() => void)[] = [];
beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function openWith(r: ContentReport) {
  moderationApi.listReports.mockResolvedValueOnce([r]);
  const app = mount(Page, { target: document.body });
  mounted.push(() => unmount(app));
  await vi.waitFor(() => expect(moderationApi.listReports).toHaveBeenCalled());
  for (let i = 0; i < 8; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

const buttonLabelled = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);

describe('the moderation queue mute buttons', () => {
  it('draws both when the server allows both', async () => {
    await openWith(report(true, true));
    await vi.waitFor(() => expect(buttonLabelled(m.moderation_muter_signaleur())).toBeDefined());
    expect(buttonLabelled(m.moderation_muter_auteur())).toBeDefined();
  });

  it('draws neither when the server refuses both', async () => {
    await openWith(report(false, false));
    // The report itself is drawn - only its mute controls are not.
    await vi.waitFor(() => expect(document.body.textContent).toContain('Reported preview'));
    expect(buttonLabelled(m.moderation_muter_signaleur())).toBeUndefined();
    expect(buttonLabelled(m.moderation_muter_auteur())).toBeUndefined();
  });

  it('draws each one from its own flag', async () => {
    await openWith(report(false, true));
    await vi.waitFor(() => expect(buttonLabelled(m.moderation_muter_auteur())).toBeDefined());
    expect(buttonLabelled(m.moderation_muter_signaleur())).toBeUndefined();
  });
});

describe('the moderation queue bio erasure (owner, 2026-11-15, decision 16)', () => {
  it('draws it for a report about a person the caller moderates, and for nothing else', async () => {
    await openWith(report(false, true));
    await vi.waitFor(() => expect(buttonLabelled(m.moderation_effacer_bio())).toBeDefined());
  });

  it('draws none when the server refuses the person, whatever the report', async () => {
    await openWith(report(true, false));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Reported preview'));
    expect(buttonLabelled(m.moderation_effacer_bio())).toBeUndefined();
  });

  it('draws none on a report about a post, though its author may be muted', async () => {
    await openWith({ ...report(true, true), contentType: 'post', contentId: 'p1' });
    await vi.waitFor(() => expect(buttonLabelled(m.moderation_muter_auteur())).toBeDefined());
    expect(buttonLabelled(m.moderation_effacer_bio())).toBeUndefined();
  });

  it('erases the bio of the reported person, then reviews the report', async () => {
    moderationApi.eraseUserBio.mockResolvedValue(undefined);
    moderationApi.reviewReport.mockResolvedValue({ ...report(false, true), status: 'reviewed' });
    await openWith(report(false, true));
    await vi.waitFor(() => expect(buttonLabelled(m.moderation_effacer_bio())).toBeDefined());
    buttonLabelled(m.moderation_effacer_bio())!.click();
    await vi.waitFor(() => expect(moderationApi.eraseUserBio).toHaveBeenCalledWith('author'));
    await vi.waitFor(() =>
      expect(moderationApi.reviewReport).toHaveBeenCalledWith('r1', 'reviewed')
    );
  });

  it('keeps the report pending and names the refusal when the erasure is refused', async () => {
    const { ApiRefusalError } = await import('$lib/utils/apiRefusalError');
    moderationApi.reviewReport.mockClear();
    moderationApi.eraseUserBio.mockRejectedValue(
      new ApiRefusalError(403, 'MODERATION_OUT_OF_SCOPE', 'x')
    );
    await openWith(report(false, true));
    await vi.waitFor(() => expect(buttonLabelled(m.moderation_effacer_bio())).toBeDefined());
    buttonLabelled(m.moderation_effacer_bio())!.click();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(m.moderation_refusal_out_of_scope())
    );
    expect(moderationApi.reviewReport).not.toHaveBeenCalled();
  });
});
