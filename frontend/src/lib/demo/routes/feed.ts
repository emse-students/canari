import type { CommentPage, PostComment, PostEntity, PostNotification } from '$lib/posts/api';
import type { OwnBirthdayState } from '$lib/birthdays/api';
import { minutesAgo } from '../clock';
import { DEMO_POSTS } from '../fixtures/posts';
import { DEMO_PEOPLE } from '../fixtures/people';
import { any, get } from '../registry';

/** Two comments under the first post, enough to draw a thread. */
function commentsOf(postId: string): PostComment[] {
  if (postId !== DEMO_POSTS[0].id) return [];
  return [
    {
      id: 'd3000000-0000-4000-8000-000000000001',
      userId: DEMO_PEOPLE[2].id,
      displayName: DEMO_PEOPLE[2].displayName,
      firstName: DEMO_PEOPLE[2].firstName,
      lastName: DEMO_PEOPLE[2].lastName,
      text: "On y sera ! Quelqu'un pour le covoiturage ?",
      likes: [DEMO_PEOPLE[1].id],
      createdAt: minutesAgo(20),
    },
    {
      id: 'd3000000-0000-4000-8000-000000000002',
      userId: DEMO_PEOPLE[3].id,
      displayName: DEMO_PEOPLE[3].displayName,
      firstName: DEMO_PEOPLE[3].firstName,
      lastName: DEMO_PEOPLE[3].lastName,
      text: "Super, merci pour l'organisation.",
      likes: [],
      createdAt: minutesAgo(12),
    },
  ];
}

get<PostEntity[]>('/api/posts', () => DEMO_POSTS);
get<PostNotification[]>('/api/posts/notifications', () => []);
get<PostEntity[]>('/api/posts/scheduled-to-edit', () => []);
get<OwnBirthdayState>('/api/posts/me/birthday', () => ({ birthday: null, changeOpensOn: null }));
// "Seen up to": the demo account has no date yet; a write is echoed (the feed page asks at mount).
any<{ seenUpTo: number | null }>('/api/posts/me/seen-up-to', (req) =>
  req.method === 'PUT'
    ? { seenUpTo: (req.body as { seenUpTo: number }).seenUpTo }
    : { seenUpTo: null }
);
get<PostEntity | undefined>('/api/posts/:id', (_req, { id }) =>
  DEMO_POSTS.find((p) => p.id === id)
);
get<CommentPage>('/api/posts/:id/comments', (_req, { id }) => ({
  comments: commentsOf(id),
  nextCursor: null,
  hasMore: false,
}));
any('/api/posts/:id/reactions', () => ({ ok: true }));
