import { getPost, getPostsByIds, type PostEntity } from '$lib/posts/api';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { Log } from '$lib/utils/Log';

/**
 * ONE REQUEST FOR THE POSTS A SCREEN ASKS FOR TOGETHER (previews of shared posts and campus
 * trends). Reads asked in the same turn of the event loop - the cards that became near the viewport
 * in one observer callback - leave as a single `POST /api/posts/by-ids`, instead of one
 * `GET /api/posts/:id` each: the host's crawl protection counts every distinct address.
 *
 * Coalescing on a microtask is an optimisation, never a correctness mechanism: a read that misses
 * the window only costs one more request. A lone read keeps the single `GET`.
 *
 * Each caller gets exactly what the single read would have given it: the post, or the typed
 * refusal (`ApiRefusalError` with the server's status for that post).
 */

interface Waiter {
  resolve: (post: PostEntity) => void;
  reject: (error: unknown) => void;
}

const queue = new Map<string, Waiter[]>();
let flushScheduled = false;

/** Reads one post, joining the other reads of this turn into one request. */
export function readPostCoalesced(postId: string): Promise<PostEntity> {
  return new Promise<PostEntity>((resolve, reject) => {
    const waiters = queue.get(postId);
    if (waiters) waiters.push({ resolve, reject });
    else queue.set(postId, [{ resolve, reject }]);
    if (!flushScheduled) {
      flushScheduled = true;
      queueMicrotask(() => void flush());
    }
  });
}

function settle(waiters: Waiter[], work: Promise<PostEntity>): void {
  work.then(
    (post) => waiters.forEach((w) => w.resolve(post)),
    (error: unknown) => waiters.forEach((w) => w.reject(error))
  );
}

async function flush(): Promise<void> {
  flushScheduled = false;
  const batch = new Map(queue);
  queue.clear();
  const ids = [...batch.keys()];
  if (ids.length === 0) return;
  if (ids.length === 1) {
    settle(batch.get(ids[0]) ?? [], getPost(ids[0]));
    return;
  }
  Log.d('POSTS', `${ids.length} post reads of one turn leave as one request`);
  try {
    const answers = await getPostsByIds(ids);
    if (answers === null) {
      // A server older than the route: each reader keeps the single read it always had.
      for (const id of ids) settle(batch.get(id) ?? [], getPost(id));
      return;
    }
    for (const id of ids) {
      const waiters = batch.get(id) ?? [];
      const answer = answers[id];
      if (answer && 'post' in answer) {
        waiters.forEach((w) => w.resolve(answer.post));
      } else if (answer) {
        waiters.forEach((w) =>
          w.reject(new ApiRefusalError(answer.status, null, `post ${id.slice(0, 8)} refused`))
        );
      } else {
        console.error(`[POSTS] the batch read named no answer for post ${id.slice(0, 8)}`);
        waiters.forEach((w) => w.reject(new Error('posts by ids: no answer for this post')));
      }
    }
  } catch (error) {
    for (const waiters of batch.values()) waiters.forEach((w) => w.reject(error));
  }
}
