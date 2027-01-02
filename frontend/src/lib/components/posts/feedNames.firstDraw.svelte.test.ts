// @vitest-environment happy-dom
/**
 * A NAME NOT LOADED YET IS NOT AN UNKNOWN USER (iPhone, 1.12.6 pre-release, 2027-01-02): on a cold
 * start the feed drew an association post's writer as "Unknown user" and a commenter's avatar as
 * "UU" for about a second, though the comment row named them. The profile lookup here never answers,
 * which is that first second held still.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/stores/user', () => ({
  currentUserId: vi.fn(() => 'u-me'),
  getSavedDisplayName: vi.fn(() => null),
  fetchUserProfile: vi.fn(() => new Promise(() => {})),
  isAbsentUserError: (e: unknown) => e === 'gone',
  isDeletedAccountError: (e: unknown) => e === 'gone',
  MalformedUserIdError: class MalformedUserIdError extends Error {},
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: vi.fn(() => Promise.resolve({ kind: 'none' })),
  releaseUserAvatarDisplay: vi.fn(),
}));

import CommentAuthorAvatar from './CommentAuthorAvatar.svelte';
import PostAuthorAvatar from './PostAuthorAvatar.svelte';
import RevealedAuthorLine from './RevealedAuthorLine.svelte';
import UserName from '$lib/components/shared/UserName.svelte';
import { commentAuthorName } from '$lib/posts/commentAuthor';
import { revealedPostAuthor } from '$lib/posts/postAuthorName';
import type { PostComment } from '$lib/posts/api';
import { resolveUserDisplayName } from '$lib/utils/users/displayName';
import * as userStore from '$lib/stores/user';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { flushMacrotask } from '../../../test/flush';
import { m } from '$lib/paraglide/messages';

const apps: Record<string, unknown>[] = [];

function draw(component: unknown, props: Record<string, unknown>): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  apps.push(mount(component as never, { target, props }) as Record<string, unknown>);
  flushSync();
  return target;
}

afterEach(() => {
  while (apps.length) unmount(apps.pop()!);
  document.body.innerHTML = '';
});

const comment = (over: Partial<PostComment>) =>
  ({ id: 'c1', userId: 'u-beta', createdAt: '2027-01-02T00:00:00Z', ...over }) as PostComment;

describe('the first draw of the feed', () => {
  it("draws a commenter's initials from the comment row's names", () => {
    const target = draw(CommentAuthorAvatar, {
      comment: comment({ userId: 'u-row-c', firstName: 'Canari', lastName: 'Beta' }),
    });
    expect(target.textContent?.trim()).toBe('CB');
  });

  it("draws a post author's initials from the post row's names", () => {
    const target = draw(PostAuthorAvatar, {
      post: { authorId: 'u-row-p', authorFirstName: 'Nadia', authorLastName: 'Roux' },
    });
    expect(target.textContent?.trim()).toBe('NR');
  });

  it('draws no letters and claims nothing for a person nothing names yet', () => {
    const target = draw(CommentAuthorAvatar, { comment: comment({ userId: 'u-nobody-a' }) });
    expect(target.textContent?.trim()).toBe('');
    expect(target.innerHTML).not.toContain(m.user_unknown_label());
  });

  it("names an association post's writer as pending, never unknown", () => {
    // The server puts no name columns on an association post, even for the reader told its writer.
    const revealed = revealedPostAuthor({
      association: { name: 'Club' } as never,
      authorId: 'u-writer',
    })!;
    expect(revealed.name).toBe(m.user_name_pending());
    const target = draw(RevealedAuthorLine, { userId: revealed.userId, fallback: revealed.name });
    expect(target.textContent).toContain(m.user_name_pending());
    expect(target.textContent).not.toContain(m.user_unknown_label());
  });

  it('says pending for a bare id, in a name and in a comment line', () => {
    const target = draw(UserName, { userId: 'u-nobody-b', link: false });
    expect(target.textContent?.trim()).toBe(m.user_name_pending());
    expect(commentAuthorName(comment({ userId: 'u-nobody-c' }))).toBe(m.user_name_pending());
  });

  /** A text row as a `$derived` draws it: it reads, and never asks by itself. */
  function watchLine(userId: string): { text: string; stop: () => void } {
    const line = { text: '', stop: () => {} };
    line.stop = $effect.root(() => {
      $effect(() => {
        line.text = commentAuthorName(comment({ userId }));
      });
    });
    flushSync();
    return line;
  }

  it('redraws a pending line when the answer is that the account is gone', async () => {
    const line = watchLine('u-gone');
    expect(line.text).toBe(m.user_name_pending());
    vi.mocked(userStore.fetchUserProfile).mockRejectedValueOnce('gone');
    await resolveUserDisplayName('u-gone');
    flushSync();
    expect(line.text).toBe(m.user_deleted_label());
    line.stop();
  });

  it('asks again for a blank name when the link comes back', async () => {
    vi.mocked(userStore.fetchUserProfile).mockRejectedValueOnce(
      new TransportFailureError('offline')
    );
    const target = draw(UserName, { userId: 'u-offline', link: false });
    await flushMacrotask();
    vi.mocked(userStore.fetchUserProfile).mockResolvedValueOnce({
      id: 'u-offline',
      firstName: 'Back',
      lastName: 'Online',
    } as never);
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    flushSync();
    await flushMacrotask();
    flushSync();
    expect(target.textContent?.trim()).toBe('Back Online');
  });
});
