// @vitest-environment happy-dom
/**
 * THE BUREAU'S QUEUE (`/live-reports`): a reader who holds `POST_AS_ASSO` and is no content
 * moderator. Pinned: an empty list (the server's answer to a non-holder) draws the empty state and
 * no line, every row draws its line with the hide, hiding goes
 * through the lives route and re-reads the queue, and a refused read says so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import type { BureauLiveChatReport, ReportedLiveChatLine } from '$lib/moderation/api';

const { fetchBureauLiveChatReports, hideLiveMessage, showToast } = vi.hoisted(() => ({
  fetchBureauLiveChatReports: vi.fn(),
  hideLiveMessage: vi.fn(),
  showToast: vi.fn(),
}));
vi.mock('$lib/moderation/api', () => ({ fetchBureauLiveChatReports }));
vi.mock('$lib/live/api', () => ({ hideLiveMessage }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast }));
vi.mock('$lib/utils/copyId', () => ({ copyId: vi.fn() }));

import BureauLiveChatReports from './BureauLiveChatReports.svelte';

const LINE: ReportedLiveChatLine = {
  liveId: '0b6f3a2e-9c1d-4e5f-8a7b-1c2d3e4f5a6b',
  messageId: '7c1d2e3f-0000-4000-8000-000000000001',
  seq: 4,
  authorId: '11111111-2222-4333-8444-555555555555',
  authorName: 'Alice',
  text: 'hello',
  messageCreatedAt: '2026-10-30T10:00:00.000Z',
  keptAt: '2026-10-30T10:01:00.000Z',
  keptUntil: '2027-01-28T10:01:00.000Z',
  integrity: { content: 'verified', author: 'verified', reporter: 'verified' },
};

const report = (id = 'r1'): BureauLiveChatReport => ({
  id,
  reason: 'harassment',
  associationId: 'a1',
  liveChat: LINE,
});

const mounted: (() => void)[] = [];

async function render(): Promise<HTMLElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(BureauLiveChatReports, { target });
  mounted.push(() => {
    unmount(component);
    target.remove();
  });
  await vi.waitFor(() => {
    flushSync();
    expect(target.querySelector('[role="status"]')).toBeNull();
  });
  return target;
}

beforeEach(() => {
  fetchBureauLiveChatReports.mockReset();
  hideLiveMessage.mockReset();
  showToast.mockReset();
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
});

describe('BureauLiveChatReports', () => {
  it('draws the empty state, and no line, when the server answers an empty list', async () => {
    fetchBureauLiveChatReports.mockResolvedValue([]);
    const el = await render();
    expect(el.querySelector('[data-bureau-live-reports-empty]')?.textContent).toContain(
      m.bureau_live_reports_empty_body()
    );
    expect(el.querySelector('[data-moderation-chat-line]')).toBeNull();
  });

  it('draws each line with the hide, and no reporter', async () => {
    fetchBureauLiveChatReports.mockResolvedValue([report(), report('r2')]);
    const el = await render();
    expect(el.querySelectorAll('[data-moderation-chat-line]').length).toBe(2);
    expect(el.querySelectorAll('[data-moderation-chat-line-hide]').length).toBe(2);
    expect(el.textContent).not.toContain(m.moderation_signale_par());
  });

  it('hides through the lives route, says so, then re-reads the queue: the line has left it', async () => {
    fetchBureauLiveChatReports.mockResolvedValueOnce([report()]).mockResolvedValueOnce([]);
    hideLiveMessage.mockResolvedValue({ closedReports: 0 });
    const el = await render();
    el.querySelector<HTMLButtonElement>('[data-moderation-chat-line-hide]')!.click();
    await vi.waitFor(() => expect(fetchBureauLiveChatReports).toHaveBeenCalledTimes(2));
    expect(hideLiveMessage).toHaveBeenCalledWith(LINE.liveId, LINE.messageId);
    expect(showToast).toHaveBeenCalledWith(m.moderation_chat_line_hidden(), 'info');
    await vi.waitFor(() => {
      flushSync();
      expect(el.querySelector('[data-moderation-chat-line]')).toBeNull();
      expect(el.querySelector('[data-bureau-live-reports-empty]')).not.toBeNull();
    });
  });

  it('says a refused hide failed instead of staying silent', async () => {
    fetchBureauLiveChatReports.mockResolvedValue([report()]);
    hideLiveMessage.mockRejectedValue(new Error('403'));
    const el = await render();
    el.querySelector<HTMLButtonElement>('[data-moderation-chat-line-hide]')!.click();
    await vi.waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(m.moderation_chat_line_hide_failed(), 'error')
    );
  });

  it('says the read failed when the server refuses it', async () => {
    fetchBureauLiveChatReports.mockRejectedValue(new Error('500'));
    const el = await render();
    expect(el.querySelector('[data-bureau-live-reports-error]')).not.toBeNull();
  });
});
