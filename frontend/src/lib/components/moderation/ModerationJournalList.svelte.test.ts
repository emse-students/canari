// @vitest-environment happy-dom
/**
 * THE MODERATION JOURNAL'S LIST (decision 13): one row per act, worded from its act and capacity,
 * the place named when it has one, the person named only when they were the act's target, and an
 * erased actor shown without a name. "Show more" is offered only while the last page was full.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import type { ModerationJournalRow } from '$lib/moderation/api';

vi.mock('$lib/components/shared/Avatar.svelte', async () => ({
  default: (await import('$lib/components/ui/Button.svelte')).default,
}));

import ModerationJournalList from './ModerationJournalList.svelte';

const row = (id: string, over: Partial<ModerationJournalRow> = {}): ModerationJournalRow => ({
  id,
  act: 'post_hidden',
  actedAs: 'moderator',
  targetKind: 'post',
  targetId: `post-${id}`,
  parentId: null,
  placeAssociationId: 'asso-1',
  placeName: 'Le BDE',
  actorId: 'mod-1',
  actorName: 'Alice',
  targetUserId: null,
  targetUserName: null,
  reason: null,
  reasonParts: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  ...over,
});

let mounted: ReturnType<typeof mount> | null = null;

function render(props: {
  rows: ModerationJournalRow[];
  loading?: boolean;
  hasMore?: boolean;
  onMore?: () => void;
}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted = mount(ModerationJournalList, {
    target,
    props: {
      loading: false,
      hasMore: false,
      formatDate: (iso: string) => `date(${iso})`,
      onMore: () => {},
      ...props,
    },
  });
  flushSync();
  return target;
}

afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = null;
  document.body.innerHTML = '';
});

describe('ModerationJournalList', () => {
  it('words an act from its actor, its act, its place and its capacity', () => {
    const el = render({ rows: [row('a')] });
    const text = el.querySelector('[data-moderation-journal-row="a"]')?.textContent ?? '';
    expect(text).toContain('Alice');
    expect(text).toContain(m.moderation_journal_act_post_hidden());
    expect(text).toContain(m.moderation_journal_place({ place: 'Le BDE' }));
    expect(text).toContain(m.moderation_journal_as_moderator());
    expect(text).toContain('date(2026-12-01T10:00:00.000Z)');
    // The post's author is never named: only a person who was the act's target.
    expect(el.querySelector('[data-moderation-journal-target]')).toBeNull();
  });

  it('names the person acted on, the reason, and an erased actor without a name', () => {
    const el = render({
      rows: [
        row('b', {
          act: 'user_muted',
          targetKind: 'user',
          targetUserId: 'u-2',
          targetUserName: 'Bob',
          reason: 'spam',
          reasonParts: { code: 'spam', note: null },
          actorId: '[deleted]:b',
          actorName: null,
          placeName: null,
          actedAs: 'platform',
        }),
      ],
    });
    const text = el.textContent ?? '';
    expect(text).toContain(m.moderation_journal_someone());
    expect(text).toContain(m.moderation_journal_act_user_muted());
    expect(el.querySelector('[data-moderation-journal-target]')?.textContent).toContain('Bob');
    expect(el.querySelector('[data-moderation-journal-reason]')?.textContent).toContain(
      m.moderation_reason_spam()
    );
  });

  it.each([
    ['a code alone', { code: 'harassment', note: null }, [m.moderation_reason_harassment()], []],
    ['words alone', { code: null, note: 'doublon' }, ['doublon'], [': doublon']],
    [
      'a code and words',
      { code: 'spam', note: 'said more' },
      [m.moderation_reason_spam(), 'said more'],
      ['spam:', 'spam said'],
    ],
  ])('draws the reason of %s through the labels, never raw', (_name, reason, has, hasNot) => {
    const el = render({ rows: [row('r', { reasonParts: reason })] });
    const text = el.querySelector('[data-moderation-journal-reason]')?.textContent ?? '';
    for (const part of has) expect(text).toContain(part);
    for (const part of hasNot) expect(text).not.toContain(part);
    expect(text).not.toContain('harassment:');
  });

  it('says so when there is nothing to show', () => {
    const el = render({ rows: [] });
    expect(el.querySelector('[data-moderation-journal-empty]')).not.toBeNull();
  });

  it('offers the next page only while the last one was full', () => {
    const onMore = vi.fn();
    let el = render({ rows: [row('c')], hasMore: false, onMore });
    expect(el.textContent).not.toContain(m.moderation_journal_more());
    unmount(mounted!);
    mounted = null;
    el = render({ rows: [row('c')], hasMore: true, onMore });
    const more = [...el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(m.moderation_journal_more())
    );
    more?.click();
    expect(onMore).toHaveBeenCalledTimes(1);
  });
});
